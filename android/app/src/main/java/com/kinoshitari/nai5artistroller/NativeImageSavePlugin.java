package com.kinoshitari.nai5artistroller;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "NativeImageSave")
public class NativeImageSavePlugin extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name", "");
        String mime = call.getString("mime", "");
        String data = call.getString("data", "");
        if (!name.matches("nai5-[a-f0-9]{8}\\.(png|jpg|webp)") ||
            !mime.matches("image/(png|jpeg|webp)") || data.isEmpty() ||
            data.length() > 4 * ((32 * 1024 * 1024 + 2) / 3)) {
            call.reject("Invalid generated image");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(call, intent, "writeImage");
    }

    @ActivityCallback
    private void writeImage(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        getBridge().execute(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri);
                 android.util.Base64InputStream in = new android.util.Base64InputStream(
                    new ByteArrayInputStream(call.getString("data", "").getBytes(StandardCharsets.US_ASCII)), Base64.DEFAULT)) {
                if (out == null) throw new IOException("No output stream");
                byte[] buffer = new byte[16384];
                for (int count; (count = in.read(buffer)) != -1;) out.write(buffer, 0, count);
            } catch (IOException | IllegalArgumentException | SecurityException ex) {
                call.reject("Unable to save image");
                return;
            }
            call.resolve(new JSObject().put("cancelled", false));
        });
    }
}
