package com.kinoshitari.nai5artistroller;

import android.content.Context;
import android.os.SystemClock;
import android.text.TextUtils;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Process-level stream execution and keep-alive coordinator, decoupled from
 * MainActivity / Capacitor plugin instances so backgrounding or Activity
 * destruction never tears down an active streaming HTTP connection.
 */
final class NativeStreamManager {
    interface EventSink {
        void dispatchEvent(String requestId, StreamEventQueue.Event item);
    }

    private static final long STALE_FINISHED_TTL_MS = 5L * 60L * 1000L;
    private static final AtomicInteger THREAD_SEQ = new AtomicInteger(1);
    private static final NativeStreamManager INSTANCE = new NativeStreamManager();

    static NativeStreamManager get() {
        return INSTANCE;
    }

    private final ExecutorService workers = Executors.newCachedThreadPool(runnable -> {
        Thread t = new Thread(runnable, "nai5-stream-" + THREAD_SEQ.getAndIncrement());
        t.setDaemon(true);
        return t;
    });
    private final ConcurrentHashMap<String, ActiveStream> active = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> keepAliveTokens = new ConcurrentHashMap<>();
    private volatile Context appContext;
    private volatile EventSink sink;
    private volatile boolean foreground = true;

    private static final class ActiveStream {
        final long startedAtMs = SystemClock.elapsedRealtime();
        final Object dispatchLock = new Object();
        final StreamEventQueue queue = new StreamEventQueue();
        volatile boolean aborted;
        volatile boolean finished;
        volatile long finishedAtMs;
        volatile boolean wasBackgrounded;
        volatile long bytesReceived;
        volatile HttpURLConnection connection;
        volatile InputStream input;

        void abort() {
            aborted = true;
            queue.clear();
            HttpURLConnection conn = connection;
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
            InputStream stream = input;
            if (stream != null) {
                try { stream.close(); } catch (IOException ignored) {}
            }
        }
    }

    private NativeStreamManager() {}

    boolean hasKeepAliveTokens() {
        return !keepAliveTokens.isEmpty();
    }

    void attach(Context context, EventSink activeSink) {
        if (context != null) appContext = context.getApplicationContext();
        sink = activeSink;
        foreground = true;
        pruneStaleStreams();
        flushAll();
    }

    void onResume(Context context, EventSink activeSink) {
        attach(context, activeSink);
    }

    void onPause() {
        foreground = false;
        markActiveStreamsBackgrounded();
    }

    void onStop() {
        foreground = false;
        markActiveStreamsBackgrounded();
    }

    void detach(EventSink oldSink) {
        if (sink == oldSink) {
            sink = null;
            foreground = false;
            markActiveStreamsBackgrounded();
        }
    }

    void acquireKeepAlive(Context context, String token, String label) {
        if (context != null) appContext = context.getApplicationContext();
        keepAliveTokens.put(token, (label == null || label.isEmpty()) ? "正在后台保持生成连接" : label);
        syncKeepAlive();
    }

    void releaseKeepAlive(Context context, String token) {
        if (context != null) appContext = context.getApplicationContext();
        if (keepAliveTokens.remove(token) != null) syncKeepAlive();
    }

    private void syncKeepAlive() {
        Context ctx = appContext;
        if (ctx == null) return;
        if (keepAliveTokens.isEmpty()) {
            StreamKeepAliveService.update(ctx, false, null);
        } else {
            String label = keepAliveTokens.values().iterator().next();
            StreamKeepAliveService.update(ctx, true, label);
        }
    }

    private void markActiveStreamsBackgrounded() {
        for (ActiveStream stream : active.values()) {
            if (!stream.finished && !stream.aborted) {
                stream.wasBackgrounded = true;
            }
        }
    }

    private void pruneStaleStreams() {
        long now = SystemClock.elapsedRealtime();
        for (Map.Entry<String, ActiveStream> entry : active.entrySet()) {
            ActiveStream stream = entry.getValue();
            if (stream.finished && stream.finishedAtMs > 0 && now - stream.finishedAtMs > STALE_FINISHED_TTL_MS) {
                active.remove(entry.getKey(), stream);
            }
        }
    }

    void flushAll() {
        for (Map.Entry<String, ActiveStream> entry : active.entrySet()) {
            flushStream(entry.getKey(), entry.getValue());
        }
    }

    boolean startStream(
        Context context,
        String id,
        URL url,
        String method,
        Map<String, String> headers,
        String body
    ) {
        if (context != null) appContext = context.getApplicationContext();
        pruneStaleStreams();
        ActiveStream stream = new ActiveStream();
        if (!foreground) stream.wasBackgrounded = true;
        if (active.putIfAbsent(id, stream) != null) return false;
        acquireKeepAlive(appContext, "stream:" + id, "正在后台接收流式回复");
        try {
            workers.execute(() -> run(id, stream, url, method, headers, body));
            return true;
        } catch (RejectedExecutionException stopped) {
            active.remove(id, stream);
            releaseKeepAlive(appContext, "stream:" + id);
            throw stopped;
        }
    }

    void abortStream(Context context, String id) {
        if (context != null) appContext = context.getApplicationContext();
        if (id == null) return;
        ActiveStream stream = active.remove(id);
        if (stream != null) stream.abort();
        releaseKeepAlive(appContext, "stream:" + id);
    }

    private boolean canDispatchLive() {
        return foreground && sink != null;
    }

    private void flushStream(String id, ActiveStream stream) {
        synchronized (stream.dispatchLock) {
            if (stream.aborted || !canDispatchLive()) return;
            EventSink target = sink;
            if (target == null) return;
            List<StreamEventQueue.Event> pending = stream.queue.drain();
            for (StreamEventQueue.Event item : pending) {
                if (stream.aborted) return;
                target.dispatchEvent(id, item);
            }
            if (stream.finished && stream.queue.isEmpty()) {
                active.remove(id, stream);
            }
        }
    }

    private void emitOpen(String id, ActiveStream stream, int status, Map<String, String> headers) {
        synchronized (stream.dispatchLock) {
            if (stream.aborted) return;
            if (!canDispatchLive() || !stream.queue.isEmpty()) {
                stream.queue.enqueueOpen(status, headers);
                if (!canDispatchLive()) return;
            } else {
                EventSink target = sink;
                if (target != null) {
                    target.dispatchEvent(id, StreamEventQueue.Event.open(status, headers));
                    return;
                }
                stream.queue.enqueueOpen(status, headers);
                return;
            }
        }
        flushStream(id, stream);
    }

    private boolean emitChunk(String id, ActiveStream stream, byte[] buffer, int length) {
        synchronized (stream.dispatchLock) {
            if (stream.aborted) return false;
            if (!canDispatchLive() || !stream.queue.isEmpty()) {
                boolean ok = stream.queue.enqueueChunk(buffer, 0, length);
                if (!canDispatchLive()) return ok;
            } else {
                EventSink target = sink;
                if (target != null) {
                    byte[] copy = new byte[length];
                    System.arraycopy(buffer, 0, copy, 0, length);
                    target.dispatchEvent(id, StreamEventQueue.Event.chunk(copy));
                    return true;
                }
                return stream.queue.enqueueChunk(buffer, 0, length);
            }
        }
        flushStream(id, stream);
        return true;
    }

    private void emitEnd(String id, ActiveStream stream) {
        synchronized (stream.dispatchLock) {
            if (stream.aborted) return;
            if (!canDispatchLive() || !stream.queue.isEmpty()) {
                stream.queue.enqueueEnd();
                if (!canDispatchLive()) return;
            } else {
                EventSink target = sink;
                if (target != null) {
                    target.dispatchEvent(id, StreamEventQueue.Event.end());
                    return;
                }
                stream.queue.enqueueEnd();
                return;
            }
        }
        flushStream(id, stream);
    }

    private void emitError(String id, ActiveStream stream, String code, String detail) {
        synchronized (stream.dispatchLock) {
            if (stream.aborted) return;
            if (!canDispatchLive() || !stream.queue.isEmpty()) {
                stream.queue.enqueueError(code, detail);
                if (!canDispatchLive()) return;
            } else {
                EventSink target = sink;
                if (target != null) {
                    target.dispatchEvent(id, StreamEventQueue.Event.error(code, detail));
                    return;
                }
                stream.queue.enqueueError(code, detail);
                return;
            }
        }
        flushStream(id, stream);
    }

    private void run(
        String id,
        ActiveStream stream,
        URL url,
        String method,
        Map<String, String> headers,
        String body
    ) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) url.openConnection();
            stream.connection = conn;
            if (stream.aborted) return;
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(0);
            conn.setUseCaches(false);
            conn.setRequestMethod(method);
            boolean hasEncoding = false;
            boolean hasConnection = false;
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                String key = entry.getKey();
                if ("Accept-Encoding".equalsIgnoreCase(key)) hasEncoding = true;
                if ("Connection".equalsIgnoreCase(key)) hasConnection = true;
                conn.setRequestProperty(key, entry.getValue());
            }
            if (!hasEncoding) conn.setRequestProperty("Accept-Encoding", "identity");
            if (!hasConnection) conn.setRequestProperty("Connection", "close");
            if ("POST".equals(method) && body != null) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = conn.getOutputStream()) {
                    output.write(bytes);
                }
            }
            if (stream.aborted) return;
            if (!foreground) stream.wasBackgrounded = true;
            int status = conn.getResponseCode();
            Map<String, String> responseHeaders = new LinkedHashMap<>();
            for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                if (entry.getKey() != null) {
                    responseHeaders.put(entry.getKey(), TextUtils.join(", ", entry.getValue()));
                }
            }
            if (stream.aborted) return;
            emitOpen(id, stream, status, responseHeaders);
            if (status >= 400 || (status >= 200 && status < 300)) {
                try (InputStream input = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                    stream.input = input;
                    byte[] buffer = new byte[8192];
                    int remaining = 64 * 1024;
                    while (!stream.aborted && input != null && (status < 400 || remaining > 0)) {
                        int n = input.read(buffer, 0, status < 400 ? buffer.length : Math.min(buffer.length, remaining));
                        if (n < 0 || stream.aborted) break;
                        if (!foreground) stream.wasBackgrounded = true;
                        stream.bytesReceived += n;
                        if (status >= 400) remaining -= n;
                        if (!emitChunk(id, stream, buffer, n)) return;
                    }
                }
            }
            if (!stream.aborted) emitEnd(id, stream);
        } catch (Exception e) {
            if (!stream.aborted) {
                if (!foreground) stream.wasBackgrounded = true;
                String code = StreamDiagnostics.classifyCode(e);
                long elapsed = SystemClock.elapsedRealtime() - stream.startedAtMs;
                Context ctx = appContext;
                String detail = StreamDiagnostics.buildDiagnostic(
                    e,
                    stream.wasBackgrounded,
                    StreamKeepAliveService.isRunningInForeground(),
                    StreamKeepAliveService.getLastError(),
                    StreamKeepAliveService.areNotificationsGranted(ctx),
                    StreamKeepAliveService.isIgnoringBatteryOptimizations(ctx),
                    elapsed,
                    stream.bytesReceived
                );
                emitError(id, stream, code, detail);
            }
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
            stream.finished = true;
            stream.finishedAtMs = SystemClock.elapsedRealtime();
            releaseKeepAlive(appContext, "stream:" + id);
            if (stream.aborted || (canDispatchLive() && stream.queue.isEmpty())) {
                active.remove(id, stream);
            }
        }
    }
}
