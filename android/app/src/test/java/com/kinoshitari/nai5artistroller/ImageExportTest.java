package com.kinoshitari.nai5artistroller;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Base64;
import java.util.Random;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ImageExportTest {
    @Rule public TemporaryFolder cache = new TemporaryFolder();

    private File staging() {
        return ImageExport.stagingFile(cache.getRoot(), "abcd1234abcd1234abcd1234abcd1234");
    }

    @Test public void largePayloadSurvivesChunkingAndReopening() throws Exception {
        // A whole number of chunks plus a final byte requiring Base64 padding.
        byte[] data = new byte[3 * 1024 * 1024 + 1];
        new Random(42).nextBytes(data);
        File source = staging();
        for (int offset = 0; offset < data.length; offset += ImageExport.CHUNK_BYTES) {
            byte[] part = Arrays.copyOfRange(data, offset, Math.min(data.length, offset + ImageExport.CHUNK_BYTES));
            String base64 = Base64.getEncoder().encodeToString(part);
            ImageExport.append(source, offset, Base64.getDecoder().decode(base64));
        }
        ImageExport.requireSize(source, data.length);
        File result = cache.newFile("download");
        ImageExport.write(source, new FileOutputStream(result));
        ImageExport.verify(source, new FileInputStream(result), data.length);
        assertArrayEquals(data, Files.readAllBytes(result.toPath()));
    }

    @Test public void rejectsCorruptionEvenWhenSizeMatches() throws Exception {
        File source = staging();
        byte[] data = new byte[65539];
        new Random(11).nextBytes(data);
        ImageExport.append(source, 0, data);
        for (int length : new int[]{0, data.length - 1, data.length + 1}) {
            byte[] invalid = Arrays.copyOf(data, length);
            assertThrows(IOException.class, () -> ImageExport.verify(source, new ByteArrayInputStream(invalid), data.length));
        }
        data[data.length - 1] ^= 1;
        assertThrows(IOException.class, () -> ImageExport.verify(source, new ByteArrayInputStream(data), data.length));
        assertThrows(IOException.class, () -> ImageExport.verify(source, null, data.length));
        assertThrows(IOException.class, () -> ImageExport.write(source, null));
    }

    @Test public void rejectsSkippedRepeatedOversizedAndEmptyChunks() throws Exception {
        File file = staging();
        byte[] chunk = {1,2,3};
        assertThrows(IllegalArgumentException.class, () -> ImageExport.stagingFile(cache.getRoot(), "../escape"));
        assertThrows(IOException.class, () -> ImageExport.append(file, 0, new byte[0]));
        assertThrows(IOException.class, () -> ImageExport.append(file, 0, new byte[ImageExport.CHUNK_BYTES + 1]));
        assertThrows(IOException.class, () -> ImageExport.append(file, 1, chunk));
        ImageExport.append(file, 0, chunk);
        assertThrows(IOException.class, () -> ImageExport.append(file, 0, chunk));
        assertThrows(IOException.class, () -> ImageExport.append(file, 2, chunk));
        assertThrows(IOException.class, () -> ImageExport.append(file, 4, chunk));
        assertThrows(IOException.class, () -> ImageExport.requireSize(file, 4));
        assertArrayEquals(chunk, Files.readAllBytes(file.toPath()));
    }
}
