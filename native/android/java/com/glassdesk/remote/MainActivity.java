package com.glassdesk.remote;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * GlassDesk Android MainActivity.
 * Registers native GlassDeskUpdater (Auth + Background Updates) and GlassDeskRemote
 * (MediaProjection Screen Sharing) plugins, and arms WorkManager + AlarmManager wakeups.
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GlassDeskUpdaterPlugin.class);
        registerPlugin(GlassDeskRemotePlugin.class);
        super.onCreate(savedInstanceState);
        GlassDeskUpdaterPlugin.schedulePeriodicBackgroundChecks(getApplicationContext());
        UpdateAlarmReceiver.scheduleNextAlarm(getApplicationContext());
        GlassDeskNotificationService.startIfPermitted(getApplicationContext());
    }
}
