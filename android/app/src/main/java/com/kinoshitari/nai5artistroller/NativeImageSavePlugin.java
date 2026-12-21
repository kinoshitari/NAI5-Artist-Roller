package com.kinoshitari.nai5artistroller;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.annotation.RequiresApi;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;

@CapacitorPlugin(name = "NativeImageSave")
public class NativeImageSavePlugin extends Plugin {
    private volatile boolean picking;

    @Override
    public void load() {
        // A WebView or process killed during export cannot send discard().
        File[] stale = getContext().getCacheDir().listFiles((dir, name) ->
            name.matches("nai5-export-[a-f0-9]{32}\\.tmp"));
        if (stale != null) for (File f : stale) {
            if (f.lastModified() < System.currentTimeMillis() - 86400000L) f.delete();
        }
    }

    private File source(PluginCall call) {
        return ImageExport.stagingFile(getContext().getCacheDir(), call.getString("id", ""));
    }

    @PluginMethod
    public void append(PluginCall call) {
        try {
            String data = call.getString("data", "");
            if (data.length() > ImageExport.CHUNK_BYTES / 3 * 4) throw new IOException();
            ImageExport.append(source(call), call.getInt("offset", -1), Base64.decode(data, Base64.NO_WRAP));
            call.resolve();
        } catch (IOException | RuntimeException e) {
            call.reject("Cannot stage image", "STAGE");
        }
    }

    @PluginMethod
    public void discard(PluginCall call) {
        try {
            source(call).delete();
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("Cannot discard image");
        }
    }

    static void validate(File original, int size, String mime, String name) throws IOException {
        ImageExport.requireSize(original, size);
        String ext = switch (mime) {
            case "image/png" -> "png";
            case "image/jpeg" -> "jpg";
            case "image/webp" -> "webp";
            default -> throw new IOException("Unsupported format");
        };
        if (!name.matches("nai5-[a-f0-9]{8}\\." + ext)) throw new IOException("Incorrect image extension");
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(original.getPath(), opts);
        if (!mime.equals(opts.outMimeType) || opts.outWidth <= 0 || opts.outHeight <= 0)
            throw new IOException("Invalid image");
        // Check decodability with bounded memory. Always export the original bytes, never this preview.
        int side = Math.max(opts.outWidth, opts.outHeight);
        opts.inSampleSize = 1;
        while (side > 768) { side /= 2; opts.inSampleSize *= 2; }
        // Unlike BitmapFactory, ImageDecoder rejects partial images by default.
        opts.inJustDecodeBounds = false;
        Bitmap sample = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? ImageDecoder.decodeBitmap(ImageDecoder.createSource(original),
                (decoder, info, source) -> decoder.setTargetSampleSize(opts.inSampleSize))
            : BitmapFactory.decodeFile(original.getPath(), opts);
        if (sample == null) throw new IOException("Cannot decode image");
        sample.recycle();
    }

    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name", "");
        String mime = call.getString("mime", "");
        int size = call.getInt("size", 0);
        File file;
        try {
            file = source(call);
            validate(file, size, mime, name);
        } catch (IOException | RuntimeException e) {
            call.reject("Invalid generated image", "INVALID");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !call.getBoolean("document", false)) {
            try {
                saveToGallery(getContext().getContentResolver(), file, name, mime, size);
                success(call, true);
            } catch (IOException | RuntimeException e) {
                call.reject("Cannot save to gallery", "GALLERY");
            } finally {
                file.delete();
            }
            return;
        }
        if (picking) {
            call.reject("A document picker is already open", "BUSY");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        try {
            picking = true;
            startActivityForResult(call, intent, "writeImage");
        } catch (RuntimeException e) {
            picking = false;
            call.reject("No document picker", "DOCUMENT");
        }
    }

    private static void writeVerified(ContentResolver resolver, Uri uri, File source, int size) throws IOException {
        ImageExport.requireSize(source, size);
        ImageExport.write(source, resolver.openOutputStream(uri, "wt"));
        ImageExport.verify(source, resolver.openInputStream(uri), size);
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    static Uri saveToGallery(ContentResolver resolver, File file, String name, String mime, int size) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, mime);
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/NAI5");
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
        if (uri == null) throw new IOException("Cannot create media item");
        boolean published = false;
        try {
            writeVerified(resolver, uri, file, size);
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            if (resolver.update(uri, values, null, null) != 1) throw new IOException("Cannot publish media item");
            published = true;
            return uri;
        } finally {
            // Only roll back our own new, unpublished row, never a user-selected document.
            if (!published) resolver.delete(uri, null, null);
        }
    }

    private static void success(PluginCall call, boolean gallery) {
        JSObject result = new JSObject();
        result.put("gallery", gallery);
        result.put("bytes", call.getInt("size"));
        call.resolve(result);
    }

    @ActivityCallback
    private void writeImage(PluginCall call, ActivityResult result) {
        picking = false;
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            source(call).delete();
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        getBridge().execute(() -> {
            File file = source(call);
            try {
                writeVerified(getContext().getContentResolver(), uri, file, call.getInt("size", 0));
                success(call, false);
            } catch (IOException | RuntimeException ex) {
                call.reject("Cannot verify saved document", "DOCUMENT");
            } finally {
                file.delete();
            }
        });
    }
}
