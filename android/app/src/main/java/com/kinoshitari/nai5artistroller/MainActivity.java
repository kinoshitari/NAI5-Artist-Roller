package com.kinoshitari.nai5artistroller;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeStreamHttpPlugin.class);
        registerPlugin(NativeImageSavePlugin.class);
        super.onCreate(savedInstanceState);
        requestNotificationPermissionOnce();
    }

    private void requestNotificationPermissionOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        SharedPreferences prefs = getSharedPreferences(NativeStreamHttpPlugin.PREFS_NAME, MODE_PRIVATE);
        if (prefs.getBoolean(NativeStreamHttpPlugin.KEY_ASKED_NOTIF, false)) return;
        prefs.edit().putBoolean(NativeStreamHttpPlugin.KEY_ASKED_NOTIF, true).apply();
        ActivityCompat.requestPermissions(
            this,
            new String[] { Manifest.permission.POST_NOTIFICATIONS },
            NativeStreamHttpPlugin.REQ_POST_NOTIFICATIONS
        );
    }
}
