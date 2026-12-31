package com.kinoshitari.nai5artistroller;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * Ordered, bounded buffer for native HTTP stream events while the Android Activity
 * is in the background. Adjacent data chunks are coalesced to avoid flooding the
 * WebView bridge on resume while preserving exact byte order.
 */
final class StreamEventQueue {
    static final int MAX_COALESCED_CHUNK = 64 * 1024;
    static final int MAX_BUFFERED_BYTES = 16 * 1024 * 1024;

    enum Kind { OPEN, CHUNK, END, ERROR }

    static final class Event {
        final Kind kind;
        final int status;
        final Map<String, String> headers;
        final byte[] data;
        final String message;
        final String detail;

        private Event(Kind kind, int status, Map<String, String> headers, byte[] data, String message, String detail) {
            this.kind = kind;
            this.status = status;
            this.headers = headers;
            this.data = data;
            this.message = message;
            this.detail = detail;
        }

        static Event open(int status, Map<String, String> headers) {
            return new Event(Kind.OPEN, status, headers, null, null, null);
        }

        static Event chunk(byte[] copy) {
            return new Event(Kind.CHUNK, 0, null, copy, null, null);
        }

        static Event end() {
            return new Event(Kind.END, 0, null, null, null, null);
        }

        static Event error(String message) {
            return new Event(Kind.ERROR, 0, null, null, message, null);
        }

        static Event error(String message, String detail) {
            return new Event(Kind.ERROR, 0, null, null, message, detail);
        }
    }

    private final ArrayDeque<Event> queue = new ArrayDeque<>();
    private int bufferedBytes = 0;
    private boolean overflowed = false;

    synchronized boolean isEmpty() {
        return queue.isEmpty();
    }

    synchronized int bufferedBytes() {
        return bufferedBytes;
    }

    synchronized void enqueueOpen(int status, Map<String, String> headers) {
        if (overflowed) return;
        queue.addLast(Event.open(status, headers));
    }

    synchronized boolean enqueueChunk(byte[] source, int offset, int length) {
        if (overflowed || length <= 0) return !overflowed;
        if (bufferedBytes + length > MAX_BUFFERED_BYTES) {
            overflowed = true;
            queue.clear();
            bufferedBytes = 0;
            queue.addLast(Event.error("RESPONSE"));
            return false;
        }
        Event last = queue.peekLast();
        if (last != null && last.kind == Kind.CHUNK && last.data.length + length <= MAX_COALESCED_CHUNK) {
            byte[] merged = Arrays.copyOf(last.data, last.data.length + length);
            System.arraycopy(source, offset, merged, last.data.length, length);
            queue.removeLast();
            queue.addLast(Event.chunk(merged));
        } else {
            byte[] copy = Arrays.copyOfRange(source, offset, offset + length);
            queue.addLast(Event.chunk(copy));
        }
        bufferedBytes += length;
        return true;
    }

    synchronized void enqueueEnd() {
        if (overflowed) return;
        queue.addLast(Event.end());
    }

    synchronized void enqueueError(String message) {
        enqueueError(message, null);
    }

    synchronized void enqueueError(String message, String detail) {
        if (overflowed) return;
        queue.addLast(Event.error(message, detail));
    }

    synchronized List<Event> drain() {
        List<Event> out = new ArrayList<>(queue.size());
        while (!queue.isEmpty()) out.add(queue.removeFirst());
        bufferedBytes = 0;
        return out;
    }

    synchronized void clear() {
        queue.clear();
        bufferedBytes = 0;
        overflowed = false;
    }
}
