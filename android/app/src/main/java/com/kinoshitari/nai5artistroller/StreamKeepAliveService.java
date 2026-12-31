package com.kinoshitari.nai5artistroller;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Short-lived foreground service active only while a streaming AI reply or
 * image generation request is in progress, preventing Android from freezing
 * the network socket when the user switches to another app.
 */
public class StreamKeepAliveService extends Service {
    private static final String LEGACY_CHANNEL_ID = "nai5_stream_keepalive";
    private static final String CHANNEL_ID = "nai5_stream_keepalive_v2";
    private static final int NOTIFICATION_ID = 41731;
    private static final String EXTRA_LABEL = "label";
    private static final String DEFAULT_LABEL = "正在后台保持生成连接";
    private static final long WAKE_LOCK_TIMEOUT_MS = 15L * 60L * 1000L;
    private static final long STOP_GRACE_MS = 5_000L;

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final Object STATE_LOCK = new Object();
    private static volatile StreamKeepAliveService activeInstance;
    private static volatile boolean runningInForeground;
    private static volatile boolean startRequested;
    private static volatile String lastError;
    private static volatile String currentLabel = DEFAULT_LABEL;
    private static Runnable pendingStop;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    public static boolean isRunningInForeground() {
        return runningInForeground;
    }

    public static String getLastError() {
        return lastError;
    }

    public static boolean areNotificationsGranted(Context context) {
        if (context == null) return false;
        Context app = context.getApplicationContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }
        try {
            return NotificationManagerCompat.from(app).areNotificationsEnabled();
        } catch (Exception ignored) {
            return true;
        }
    }

    public static boolean isIgnoringBatteryOptimizations(Context context) {
        if (context == null) return true;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            PowerManager pm = (PowerManager) context.getApplicationContext().getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
        } catch (Exception ignored) {
            return false;
        }
    }

    public static void update(Context context, boolean active, String label) {
        if (context == null) return;
        Context app = context.getApplicationContext();
        if (!active) {
            scheduleDelayedStop(app);
            return;
        }
        String resolvedLabel = (label == null || label.isEmpty()) ? DEFAULT_LABEL : label;
        StreamKeepAliveService running = null;
        boolean shouldStartService = false;
        synchronized (STATE_LOCK) {
            cancelPendingStopLocked();
            currentLabel = resolvedLabel;
            if (activeInstance != null && runningInForeground) {
                running = activeInstance;
            } else if (!startRequested) {
                startRequested = true;
                lastError = null;
                shouldStartService = true;
            }
        }
        if (running != null) {
            running.refreshActiveNotification(resolvedLabel);
            return;
        }
        if (!shouldStartService) return;

        Intent intent = new Intent(app, StreamKeepAliveService.class);
        intent.putExtra(EXTRA_LABEL, resolvedLabel);
        try {
            ContextCompat.startForegroundService(app, intent);
        } catch (Exception e) {
            synchronized (STATE_LOCK) {
                startRequested = false;
                runningInForeground = false;
                lastError = StreamDiagnostics.sanitizeTag(e.getClass().getSimpleName());
            }
        }
    }

    private static void scheduleDelayedStop(Context app) {
        synchronized (STATE_LOCK) {
            cancelPendingStopLocked();
            pendingStop = () -> {
                if (NativeStreamManager.get().hasKeepAliveTokens()) return;
                synchronized (STATE_LOCK) {
                    pendingStop = null;
                    startRequested = false;
                }
                StreamKeepAliveService current = activeInstance;
                if (current != null) {
                    current.stopCleanly();
                } else {
                    try {
                        app.stopService(new Intent(app, StreamKeepAliveService.class));
                    } catch (Exception ignored) {}
                }
            };
            MAIN_HANDLER.postDelayed(pendingStop, STOP_GRACE_MS);
        }
    }

    private static void cancelPendingStopLocked() {
        if (pendingStop != null) {
            MAIN_HANDLER.removeCallbacks(pendingStop);
            pendingStop = null;
        }
    }

    private void refreshActiveNotification(String label) {
        acquireLocks();
        try {
            ensureChannel();
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.notify(NOTIFICATION_ID, buildNotification(label));
            }
        } catch (Exception ignored) {}
    }

    private void stopCleanly() {
        releaseLocks();
        synchronized (STATE_LOCK) {
            runningInForeground = false;
            startRequested = false;
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {}
        try {
            stopSelf();
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String label = intent != null ? intent.getStringExtra(EXTRA_LABEL) : null;
        if (label == null || label.isEmpty()) label = currentLabel;
        if (label == null || label.isEmpty()) label = DEFAULT_LABEL;
        ensureChannel();
        Notification notification = buildNotification(label);
        try {
            int serviceType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType);
        } catch (Exception e) {
            synchronized (STATE_LOCK) {
                runningInForeground = false;
                startRequested = false;
                lastError = StreamDiagnostics.sanitizeTag(e.getClass().getSimpleName());
            }
            stopSelf();
            return START_NOT_STICKY;
        }
        synchronized (STATE_LOCK) {
            activeInstance = this;
            runningInForeground = true;
            startRequested = false;
            lastError = null;
            currentLabel = label;
        }
        acquireLocks();
        if (!NativeStreamManager.get().hasKeepAliveTokens()) {
            scheduleDelayedStop(getApplicationContext());
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        synchronized (STATE_LOCK) {
            lastError = "FGS_TIMEOUT";
            runningInForeground = false;
            startRequested = false;
        }
        stopCleanly();
    }

    @Override
    public void onDestroy() {
        synchronized (STATE_LOCK) {
            if (activeInstance == this) activeInstance = null;
            runningInForeground = false;
            startRequested = false;
        }
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        try {
            if (manager.getNotificationChannel(LEGACY_CHANNEL_ID) != null) {
                manager.deleteNotificationChannel(LEGACY_CHANNEL_ID);
            }
        } catch (Exception ignored) {}
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "后台生成保活",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        channel.setDescription("在切到后台时保持 AI 对话与生图连接不断流");
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.enableLights(false);
        channel.setShowBadge(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification(String label) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT
            | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launch, pendingFlags);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_stream)
            .setContentTitle("NAI5 画师串")
            .setContentText(label)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setProgress(0, 0, true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(contentIntent)
            .build();
    }

    private synchronized void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                if (wakeLock == null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nai5:stream-keepalive");
                    wakeLock.setReferenceCounted(false);
                }
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) {}
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                if (wifiLock == null) {
                    int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(mode, "nai5:stream-wifi");
                    wifiLock.setReferenceCounted(false);
                }
                if (!wifiLock.isHeld()) wifiLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private synchronized void releaseLocks() {
        if (wakeLock != null) {
            try { if (wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
            wakeLock = null;
        }
        if (wifiLock != null) {
            try { if (wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) {}
            wifiLock = null;
        }
    }
}
