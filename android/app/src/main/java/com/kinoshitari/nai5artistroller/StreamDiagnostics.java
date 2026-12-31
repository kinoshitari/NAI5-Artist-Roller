package com.kinoshitari.nai5artistroller;

import java.io.EOFException;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Locale;
import javax.net.ssl.SSLException;

/**
 * Pure, secret-free error classification and diagnostics for native Android streams.
 * Never includes URLs, hostnames, IP addresses, headers, or credentials.
 */
final class StreamDiagnostics {
    private StreamDiagnostics() {}

    static String classifyCode(Throwable error) {
        if (error instanceof SocketTimeoutException) return "TIMEOUT";
        if (error instanceof SSLException) return "TLS";
        if (error instanceof UnknownHostException) return "DNS";
        if (error instanceof ConnectException) return "CONNECT";
        return "NETWORK";
    }

    static String extractSocketTag(Throwable error) {
        if (error == null) return "UNKNOWN";
        Throwable cursor = error;
        int depth = 0;
        while (cursor != null && depth < 6) {
            if (cursor instanceof EOFException) return "EOF";
            String msg = cursor.getMessage();
            if (msg != null) {
                String lower = msg.toLowerCase(Locale.ROOT);
                if (lower.contains("software caused connection abort") || lower.contains("econnaborted")) {
                    return "ECONNABORTED";
                }
                if (lower.contains("connection reset") || lower.contains("econnreset")) {
                    return "ECONNRESET";
                }
                if (lower.contains("broken pipe") || lower.contains("epipe")) {
                    return "EPIPE";
                }
                if (lower.contains("unexpected end of stream") || lower.contains("eof")) {
                    return "EOF";
                }
                if (lower.contains("socket closed") || lower.contains("stream closed")) {
                    return "SOCKET_CLOSED";
                }
                if (lower.contains("network is unreachable") || lower.contains("enetunreach")) {
                    return "ENETUNREACH";
                }
                if (lower.contains("timed out") || lower.contains("timeout")) {
                    return "TIMEOUT";
                }
            }
            cursor = cursor.getCause();
            depth++;
        }
        String simple = error.getClass().getSimpleName();
        return sanitizeTag(simple.isEmpty() ? "IOException" : simple);
    }

    static String sanitizeTag(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < raw.length() && out.length() < 40; i++) {
            char c = raw.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                || (c >= '0' && c <= '9') || c == '_' || c == '-') {
                out.append(c);
            }
        }
        return out.toString();
    }

    static String buildDiagnostic(
        Throwable error,
        boolean wasBackgrounded,
        boolean fgsRunning,
        String fgsError,
        boolean notifGranted,
        boolean batteryIgnored,
        long elapsedMs,
        long bytesReceived
    ) {
        String tag = extractSocketTag(error);
        String safeFgsErr = sanitizeTag(fgsError);
        String hint = "";
        if (wasBackgrounded) {
            if (!fgsRunning) {
                hint = safeFgsErr.isEmpty()
                    ? "后台保活服务未生效，请在设置中确认通知与后台权限；"
                    : "后台保活服务启动受限(" + safeFgsErr + ")；";
            } else if (!notifGranted) {
                hint = "未授予通知权限，系统可能在切后台后切断网络；";
            } else if (!batteryIgnored) {
                hint = "电池优化可能限制了后台网络，建议在设置中设为无限制；";
            } else {
                hint = "切到后台后连接被系统或网络中断；";
            }
        }
        long sec = Math.max(0L, elapsedMs / 1000L);
        StringBuilder meta = new StringBuilder();
        meta.append(tag)
            .append(" · bg=").append(wasBackgrounded ? "1" : "0")
            .append(" · fgs=").append(fgsRunning ? "on" : "off")
            .append(" · notif=").append(notifGranted ? "on" : "off")
            .append(" · bat=").append(batteryIgnored ? "ok" : "opt")
            .append(" · ").append(sec).append("s")
            .append(" · ").append(Math.max(0L, bytesReceived)).append("B");
        if (!safeFgsErr.isEmpty()) {
            meta.append(" · fgsErr=").append(safeFgsErr);
        }
        return hint + meta;
    }
}
