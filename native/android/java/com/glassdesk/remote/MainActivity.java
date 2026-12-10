package com.glassdesk.remote;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * GlassDesk Android MainActivity.
 * Registers the native GlassDeskUpdater plugin and starts periodic WorkManager
 * background release checks so update notifications arrive even when the app is closed.
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GlassDeskUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        GlassDeskUpdaterPlugin.schedulePeriodicBackgroundChecks(getApplicationContext());
    }
}
