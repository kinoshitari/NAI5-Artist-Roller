package com.kinoshitari.nai5artistroller;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeStreamHttpPlugin.class);
        registerPlugin(NativeImageSavePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
