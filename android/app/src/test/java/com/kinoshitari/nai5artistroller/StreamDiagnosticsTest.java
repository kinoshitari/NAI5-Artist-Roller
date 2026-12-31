package com.kinoshitari.nai5artistroller;

import static org.junit.Assert.*;

import java.io.EOFException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import org.junit.Test;

public class StreamDiagnosticsTest {
    @Test
    public void classifiesAbortAndRedactsSensitiveMessageParts() {
        SocketException err = new SocketException(
            "Software caused connection abort while connecting to https://192.168.5.10:3425/v1?key=sk-secret"
        );
        assertEquals("NETWORK", StreamDiagnostics.classifyCode(err));
        assertEquals("ECONNABORTED", StreamDiagnostics.extractSocketTag(err));

        String diag = StreamDiagnostics.buildDiagnostic(
            err,
            true,
            true,
            null,
            false,
            true,
            9680L,
            24L
        );
        assertTrue(diag.contains("未授予通知权限"));
        assertTrue(diag.contains("ECONNABORTED"));
        assertTrue(diag.contains("bg=1"));
        assertTrue(diag.contains("fgs=on"));
        assertTrue(diag.contains("notif=off"));
        assertTrue(diag.contains("bat=ok"));
        assertTrue(diag.contains("9s"));
        assertTrue(diag.contains("24B"));
        assertFalse(diag.contains("192.168"));
        assertFalse(diag.contains("sk-secret"));
    }

    @Test
    public void reportsFgsFailureAndTimeoutCorrectly() {
        SocketTimeoutException timeout = new SocketTimeoutException("read timed out");
        assertEquals("TIMEOUT", StreamDiagnostics.classifyCode(timeout));
        String diag = StreamDiagnostics.buildDiagnostic(
            timeout,
            true,
            false,
            "ForegroundServiceStartNotAllowedException",
            true,
            false,
            7540L,
            12L
        );
        assertTrue(diag.contains("后台保活服务启动受限"));
        assertTrue(diag.contains("fgs=off"));
        assertTrue(diag.contains("fgsErr="));
    }

    @Test
    public void handlesEofExceptionWithoutHintWhenForeground() {
        EOFException eof = new EOFException("unexpected end of stream");
        assertEquals("EOF", StreamDiagnostics.extractSocketTag(eof));
        String diag = StreamDiagnostics.buildDiagnostic(eof, false, true, null, true, true, 3200L, 1024L);
        assertFalse(diag.contains("切到后台"));
        assertTrue(diag.startsWith("EOF · bg=0"));
    }
}
