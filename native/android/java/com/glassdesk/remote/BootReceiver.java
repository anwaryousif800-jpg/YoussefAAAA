package com.glassdesk.remote;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Automatically re-arms background update checks after device reboot or after
 * GlassDesk installs an in-place APK update — even before the user opens the app.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            Context appCtx = context.getApplicationContext();
            GlassDeskUpdaterPlugin.schedulePeriodicBackgroundChecks(appCtx);
            UpdateAlarmReceiver.scheduleNextAlarm(appCtx);
            UpdateAlarmReceiver.enqueueImmediateCheck(appCtx, false);
            GlassDeskNotificationService.startIfPermitted(appCtx);
        }
    }
}
