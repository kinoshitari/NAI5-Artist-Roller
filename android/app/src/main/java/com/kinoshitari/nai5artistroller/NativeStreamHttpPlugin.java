package com.kinoshitari.nai5artistroller;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.net.URL;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.RejectedExecutionException;

@CapacitorPlugin(name = "NativeStreamHttp")
public class NativeStreamHttpPlugin extends Plugin implements NativeStreamManager.EventSink {
    static final String PREFS_NAME = "nai5_keepalive_prefs";
    static final String KEY_ASKED_NOTIF = "asked_post_notifications_v1";
    static final int REQ_POST_NOTIFICATIONS = 41732;

    @Override
    public void load() {
        super.load();
        NativeStreamManager.get().attach(getContext(), this);
    }

    @Override
    public void dispatchEvent(String id, StreamEventQueue.Event item) {
        switch (item.kind) {
            case OPEN -> {
                JSObject headers = new JSObject();
                if (item.headers != null) {
                    for (Map.Entry<String, String> entry : item.headers.entrySet()) {
                        headers.put(entry.getKey(), entry.getValue());
                    }
                }
                notifyListeners("streamOpen", event(id).put("status", item.status).put("headers", headers));
            }
            case CHUNK -> notifyListeners("streamChunk",
                event(id).put("data", Base64.encodeToString(item.data, Base64.NO_WRAP)));
            case END -> notifyListeners("streamEnd", event(id));
            case ERROR -> {
                JSObject payload = event(id).put("message", item.message);
                if (item.detail != null && !item.detail.isEmpty()) {
                    payload.put("detail", item.detail);
                }
                notifyListeners("streamError", payload);
            }
        }
    }

    @PluginMethod
    public void setKeepAlive(PluginCall call) {
        String token = call.getString("token");
        Boolean on = call.getBoolean("active", false);
        String label = call.getString("label");
        if (token == null || token.isEmpty()) {
            call.reject("Invalid keepAlive token");
            return;
        }
        if (Boolean.TRUE.equals(on)) {
            NativeStreamManager.get().acquireKeepAlive(getContext(), "js:" + token, label);
        } else {
            NativeStreamManager.get().releaseKeepAlive(getContext(), "js:" + token);
        }
        call.resolve();
    }

    @PluginMethod
    public void getKeepAliveStatus(PluginCall call) {
        call.resolve(buildKeepAliveStatus(getContext()));
    }

    @PluginMethod
    public void requestKeepAlivePermissions(PluginCall call) {
        Activity activity = getActivity();
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context unavailable");
            return;
        }
        boolean prompted = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF, false);
            if (activity != null && (!askedBefore || ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS))) {
                prefs.edit().putBoolean(KEY_ASKED_NOTIF, true).apply();
                ActivityCompat.requestPermissions(
                    activity,
                    new String[] { Manifest.permission.POST_NOTIFICATIONS },
                    REQ_POST_NOTIFICATIONS
                );
                prompted = true;
            } else {
                openNotificationSettingsIntent(activity, ctx);
                prompted = true;
            }
        } else if (!StreamKeepAliveService.areNotificationsGranted(ctx)) {
            openNotificationSettingsIntent(activity, ctx);
            prompted = true;
        }
        JSObject status = buildKeepAliveStatus(ctx);
        status.put("prompted", prompted);
        call.resolve(status);
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Activity activity = getActivity();
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context unavailable");
            return;
        }
        boolean opened = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !StreamKeepAliveService.isIgnoringBatteryOptimizations(ctx)) {
            opened = startSettingsIntent(activity, ctx, new Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + ctx.getPackageName())
            ));
        }
        if (!opened && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            opened = startSettingsIntent(activity, ctx, new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
        if (!opened) {
            opened = startSettingsIntent(activity, ctx, new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + ctx.getPackageName())
            ));
        }
        call.resolve(new JSObject().put("opened", opened));
    }

    private static JSObject buildKeepAliveStatus(Context ctx) {
        JSObject status = new JSObject();
        status.put("notificationsGranted", StreamKeepAliveService.areNotificationsGranted(ctx));
        status.put("ignoringBatteryOptimizations", StreamKeepAliveService.isIgnoringBatteryOptimizations(ctx));
        status.put("serviceRunning", StreamKeepAliveService.isRunningInForeground());
        String err = StreamKeepAliveService.getLastError();
        status.put("lastServiceError", err == null ? "" : err);
        status.put("androidSdk", Build.VERSION.SDK_INT);
        return status;
    }

    private static void openNotificationSettingsIntent(Activity activity, Context ctx) {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
        } else {
            intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + ctx.getPackageName())
            );
        }
        if (!startSettingsIntent(activity, ctx, intent)) {
            startSettingsIntent(activity, ctx, new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + ctx.getPackageName())
            ));
        }
    }

    private static boolean startSettingsIntent(Activity activity, Context ctx, Intent intent) {
        try {
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    @PluginMethod
    public synchronized void start(PluginCall call) {
        String id = call.getString("requestId");
        String method = call.getString("method");
        JSObject headers = call.getObject("headers");
        String body = call.getString("body");
        URL url;
        try {
            URI uri = new URI(call.getString("url"));
            if (!("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))
                || uri.getHost() == null || uri.getRawUserInfo() != null) throw new IllegalArgumentException();
            url = uri.toURL();
        } catch (Exception invalid) {
            call.reject("Invalid HTTP address");
            return;
        }
        if (id == null || id.isEmpty() || !("GET".equals(method) || "POST".equals(method))
            || headers == null || (call.getData().has("body") && body == null)) {
            call.reject("Invalid stream request");
            return;
        }
        Map<String, String> headerMap = new LinkedHashMap<>();
        for (Iterator<String> it = headers.keys(); it.hasNext();) {
            String key = it.next();
            Object value = headers.opt(key);
            if (!(value instanceof String)) {
                call.reject("Invalid request headers");
                return;
            }
            headerMap.put(key, (String) value);
        }
        try {
            if (!NativeStreamManager.get().startStream(getContext(), id, url, method, headerMap, body)) {
                call.reject("Stream already exists");
                return;
            }
            call.resolve();
        } catch (RejectedExecutionException stopped) {
            call.reject("Stream transport closed");
        }
    }

    private static JSObject event(String id) { return new JSObject().put("requestId", id); }

    @PluginMethod
    public void abort(PluginCall call) {
        String id = call.getString("requestId");
        NativeStreamManager.get().abortStream(getContext(), id);
        call.resolve();
    }

    @Override
    protected void handleOnPause() {
        NativeStreamManager.get().onPause();
        super.handleOnPause();
    }

    @Override
    protected void handleOnStop() {
        NativeStreamManager.get().onStop();
        super.handleOnStop();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        NativeStreamManager.get().onResume(getContext(), this);
    }

    @Override
    protected synchronized void handleOnDestroy() {
        // Never abort active streams or stop the foreground keep-alive service here:
        // background Activity reclamation must not kill in-flight requests.
        NativeStreamManager.get().detach(this);
        super.handleOnDestroy();
    }
}
