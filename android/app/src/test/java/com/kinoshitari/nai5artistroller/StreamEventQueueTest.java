package com.kinoshitari.nai5artistroller;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

public class StreamEventQueueTest {
    @Test
    public void preservesOrderAndCoalescesSmallChunksWhileBackgrounded() {
        StreamEventQueue queue = new StreamEventQueue();
        queue.enqueueOpen(200, Collections.singletonMap("content-type", "text/event-stream"));
        byte[] first = "data: {\"delta\":\"你好\"}\n\n".getBytes(StandardCharsets.UTF_8);
        byte[] second = "data: {\"delta\":\"世界\"}\n\n".getBytes(StandardCharsets.UTF_8);
        assertTrue(queue.enqueueChunk(first, 0, first.length));
        assertTrue(queue.enqueueChunk(second, 0, second.length));
        queue.enqueueEnd();

        List<StreamEventQueue.Event> events = queue.drain();
        assertEquals(3, events.size());
        assertEquals(StreamEventQueue.Kind.OPEN, events.get(0).kind);
        assertEquals(200, events.get(0).status);
        assertEquals(StreamEventQueue.Kind.CHUNK, events.get(1).kind);
        assertEquals(
            "data: {\"delta\":\"你好\"}\n\ndata: {\"delta\":\"世界\"}\n\n",
            new String(events.get(1).data, StandardCharsets.UTF_8)
        );
        assertEquals(StreamEventQueue.Kind.END, events.get(2).kind);
        assertTrue(queue.isEmpty());
        assertEquals(0, queue.bufferedBytes());
    }

    @Test
    public void splitsChunksBeyondCoalesceThresholdWithoutLosingBytes() throws Exception {
        StreamEventQueue queue = new StreamEventQueue();
        byte[] partA = new byte[40_000];
        byte[] partB = new byte[40_000];
        for (int i = 0; i < partA.length; i++) {
            partA[i] = (byte) (i % 127);
            partB[i] = (byte) ((i + 31) % 127);
        }
        assertTrue(queue.enqueueChunk(partA, 0, partA.length));
        assertTrue(queue.enqueueChunk(partB, 0, partB.length));
        List<StreamEventQueue.Event> events = queue.drain();
        assertEquals(2, events.size());
        ByteArrayOutputStream combined = new ByteArrayOutputStream();
        combined.write(events.get(0).data);
        combined.write(events.get(1).data);
        byte[] expected = new byte[partA.length + partB.length];
        System.arraycopy(partA, 0, expected, 0, partA.length);
        System.arraycopy(partB, 0, expected, partA.length, partB.length);
        assertArrayEquals(expected, combined.toByteArray());
    }

    @Test
    public void rejectsOverflowWithSingleErrorEvent() {
        StreamEventQueue queue = new StreamEventQueue();
        byte[] block = new byte[1024 * 1024];
        for (int i = 0; i < 16; i++) assertTrue(queue.enqueueChunk(block, 0, block.length));
        assertFalse(queue.enqueueChunk(block, 0, 1));
        queue.enqueueEnd();
        List<StreamEventQueue.Event> events = queue.drain();
        assertEquals(1, events.size());
        assertEquals(StreamEventQueue.Kind.ERROR, events.get(0).kind);
        assertEquals("RESPONSE", events.get(0).message);
    }

    @Test
    public void preservesDiagnosticDetailOnQueuedError() {
        StreamEventQueue queue = new StreamEventQueue();
        queue.enqueueError("NETWORK", "ECONNABORTED · bg=1 · fgs=on · notif=off");
        List<StreamEventQueue.Event> events = queue.drain();
        assertEquals(1, events.size());
        assertEquals(StreamEventQueue.Kind.ERROR, events.get(0).kind);
        assertEquals("NETWORK", events.get(0).message);
        assertEquals("ECONNABORTED · bg=1 · fgs=on · notif=off", events.get(0).detail);
    }
}
