package com.glassdesk.remote;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.OutOfQuotaPolicy;
import androidx.work.WorkManager;

/**
 * AlarmManager wakeup receiver that runs periodically even when GlassDesk is completely closed
 * or swiped away from Recents on Samsung, Xiaomi, Oppo, and stock Android devices.
 * Each wakeup dispatches an immediate expedited UpdateCheckWorker and re-arms the next alarm.
 */
public class UpdateAlarmReceiver extends BroadcastReceiver {

    public static final String ACTION_CHECK_UPDATES_ALARM = "com.glassdesk.remote.ACTION_CHECK_UPDATES_ALARM";
    private static final int ALARM_REQUEST_CODE = 9045;
    private static final String IMMEDIATE_WORK_NAME = "glassdesk_alarm_update_check";

    // Check every 5 minutes when exempted from battery optimization, or 15 minutes otherwise
    private static final long FAST_INTERVAL_MS = 5L * 60L * 1000L;
    private static final long STANDARD_INTERVAL_MS = 15L * 60L * 1000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();

        // 1. Re-arm the next wakeup alarm right away so the chain never breaks
        scheduleNextAlarm(appCtx);

        // 2. Dispatch an expedited WorkManager job to check GitHub Releases CDN
        enqueueImmediateCheck(appCtx, false);
    }

    public static void enqueueImmediateCheck(Context context, boolean force) {
        Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();

        androidx.work.Data input = new androidx.work.Data.Builder()
                .putBoolean("force", force)
                .build();

        OneTimeWorkRequest.Builder builder = new OneTimeWorkRequest.Builder(UpdateCheckWorker.class)
                .setConstraints(constraints)
                .setInputData(input);

        try {
            builder.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST);
        } catch (Throwable ignored) {
            // Older WorkManager fallback
        }

        WorkManager.getInstance(context).enqueueUniqueWork(
                IMMEDIATE_WORK_NAME,
                ExistingWorkPolicy.REPLACE,
                builder.build()
        );
    }

    public static void scheduleNextAlarm(Context context) {
        Context appCtx = context.getApplicationContext();
        AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent alarmIntent = new Intent(appCtx, UpdateAlarmReceiver.class);
        alarmIntent.setAction(ACTION_CHECK_UPDATES_ALARM);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getBroadcast(appCtx, ALARM_REQUEST_CODE, alarmIntent, flags);

        long intervalMs = isBatteryOptimizationIgnored(appCtx) ? FAST_INTERVAL_MS : STANDARD_INTERVAL_MS;
        long triggerAt = SystemClock.elapsedRealtime() + intervalMs;

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi);
            } else {
                am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi);
            }
        } catch (SecurityException ignored) {
            // Fallback to inexact set if OEM restricts alarm API
            am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi);
        }
    }

    private static boolean isBatteryOptimizationIgnored(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
    }
}
