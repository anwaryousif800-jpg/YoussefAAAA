package com.glassdesk.remote;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * GlassDesk Android MainActivity.
 * Registers the native GlassDeskUpdater plugin and arms BOTH periodic WorkManager
 * and AlarmManager wakeup checks so update notifications arrive even when closed.
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GlassDeskUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        GlassDeskUpdaterPlugin.schedulePeriodicBackgroundChecks(getApplicationContext());
        UpdateAlarmReceiver.scheduleNextAlarm(getApplicationContext());
    }
}
