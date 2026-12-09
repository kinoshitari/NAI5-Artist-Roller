package com.kinoshitari.nai5artistroller;

import android.text.TextUtils;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import javax.net.ssl.SSLException;

@CapacitorPlugin(name = "NativeStreamHttp")
public class NativeStreamHttpPlugin extends Plugin {
    private final ExecutorService workers = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, ActiveStream> active = new ConcurrentHashMap<>();

    private static final class ActiveStream {
        volatile boolean aborted;
        volatile HttpURLConnection connection;
        volatile InputStream input;

        void abort() {
            aborted = true;
            HttpURLConnection conn = connection;
            if (conn != null) conn.disconnect();
            InputStream stream = input;
            if (stream != null) {
                try { stream.close(); } catch (IOException ignored) {}
            }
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
        for (Iterator<String> it = headers.keys(); it.hasNext();) {
            if (!(headers.opt(it.next()) instanceof String)) {
                call.reject("Invalid request headers");
                return;
            }
        }
        ActiveStream stream = new ActiveStream();
        if (active.putIfAbsent(id, stream) != null) {
            call.reject("Stream already exists");
            return;
        }
        try {
            workers.execute(() -> run(id, stream, url, method, headers, body));
            call.resolve();
        } catch (RejectedExecutionException stopped) {
            active.remove(id, stream);
            call.reject("Stream transport closed");
        }
    }

    private void run(String id, ActiveStream stream, URL url, String method, JSObject headers, String body) {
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
            for (Iterator<String> it = headers.keys(); it.hasNext();) {
                String key = it.next();
                if ("Accept-Encoding".equalsIgnoreCase(key)) hasEncoding = true;
                conn.setRequestProperty(key, headers.getString(key));
            }
            if (!hasEncoding) conn.setRequestProperty("Accept-Encoding", "identity");
            if ("POST".equals(method) && body != null) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = conn.getOutputStream()) { output.write(bytes); }
            }
            if (stream.aborted) return;
            int status = conn.getResponseCode();
            JSObject responseHeaders = new JSObject();
            for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                if (entry.getKey() != null) responseHeaders.put(entry.getKey(), TextUtils.join(", ", entry.getValue()));
            }
            if (stream.aborted) return;
            notifyListeners("streamOpen", event(id).put("status", status).put("headers", responseHeaders));
            if (status >= 400 || (status >= 200 && status < 300)) {
                try (InputStream input = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                    stream.input = input;
                    byte[] buffer = new byte[8192];
                    int remaining = 64 * 1024;
                    while (!stream.aborted && input != null && (status < 400 || remaining > 0)) {
                        int n = input.read(buffer, 0, status < 400 ? buffer.length : Math.min(buffer.length, remaining));
                        if (n < 0 || stream.aborted) break;
                        if (status >= 400) remaining -= n;
                        notifyListeners("streamChunk", event(id).put("data", Base64.encodeToString(buffer, 0, n, Base64.NO_WRAP)));
                    }
                }
            }
            if (!stream.aborted) notifyListeners("streamEnd", event(id));
        } catch (Exception e) {
            if (!stream.aborted) {
                String reason = e instanceof SocketTimeoutException ? "TIMEOUT"
                    : e instanceof SSLException ? "TLS"
                    : e instanceof UnknownHostException ? "DNS"
                    : e instanceof ConnectException ? "CONNECT" : "NETWORK";
                notifyListeners("streamError", event(id).put("message", reason));
            }
        } finally {
            if (conn != null) conn.disconnect();
            active.remove(id, stream);
        }
    }

    private static JSObject event(String id) { return new JSObject().put("requestId", id); }

    @PluginMethod
    public void abort(PluginCall call) {
        String id = call.getString("requestId");
        ActiveStream stream = id == null ? null : active.remove(id);
        if (stream != null) stream.abort();
        call.resolve();
    }

    @Override
    protected synchronized void handleOnDestroy() {
        for (ActiveStream stream : active.values()) stream.abort();
        active.clear();
        workers.shutdownNow();
        super.handleOnDestroy();
    }
}
