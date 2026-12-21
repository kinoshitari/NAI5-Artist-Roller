package com.kinoshitari.nai5artistroller;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;

// Each bridge message contains only one independently decoded chunk. Never keep
// image bytes in the PluginCall passed to Android's document picker.
final class ImageExport {
    static final int MAX_BYTES = 32 * 1024 * 1024;
    static final int CHUNK_BYTES = 192 * 1024;

    static File stagingFile(File cache, String id) {
        if (!id.matches("[a-f0-9]{32}")) throw new IllegalArgumentException("Invalid export id");
        return new File(cache, "nai5-export-" + id + ".tmp");
    }

    static void append(File file, int offset, byte[] chunk) throws IOException {
        if (offset < 0 || chunk.length == 0 || chunk.length > CHUNK_BYTES ||
            offset > MAX_BYTES - chunk.length || (offset == 0 ? !file.createNewFile() : !file.exists()) ||
            file.length() != offset) throw new IOException("Invalid chunk sequence");
        try (FileOutputStream out = new FileOutputStream(file, true)) {
            out.write(chunk);
        }
    }

    static void requireSize(File file, int size) throws IOException {
        if (size < 1 || size > MAX_BYTES || file.length() != size) throw new IOException("Incomplete image");
    }

    static void write(File source, OutputStream destination) throws IOException {
        if (destination == null) throw new IOException("Cannot open destination");
        try (OutputStream out = destination; InputStream in = new FileInputStream(source)) {
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) != -1;) out.write(buf, 0, n);
            out.flush();
        }
    }

    static void verify(File source, InputStream destination, int size) throws IOException {
        if (destination == null) throw new IOException("Cannot reopen destination");
        try (DataInputStream actual = new DataInputStream(destination);
             DataInputStream expected = new DataInputStream(new FileInputStream(source))) {
            requireSize(source, size);
            byte[] a = new byte[64 * 1024], b = new byte[a.length];
            for (int left = size; left > 0; left -= a.length) {
                int count = Math.min(left, a.length);
                actual.readFully(a, 0, count);
                expected.readFully(b, 0, count);
                if (!Arrays.equals(a, b)) throw new IOException("Image data changed");
            }
            if (actual.read() != -1) throw new IOException("Unexpected trailing bytes");
        }
    }
}
