package com.glassdesk.remote;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * 24/7 lightweight Android Foreground Service (`foregroundServiceType="dataSync"`) that keeps
 * real-time GlassDesk notifications active even when the app is completely closed or swiped
 * away from Recents on Samsung OneUI / Xiaomi MIUI / Android 14-15.
 *
 * Every 45 seconds it automatically checks:
 * 1) GitHub Releases CDN (`latest-release.json`) -> fires automatic clickable APK update notifications.
 * 2) Authenticated Firestore `/broadcasts/latest` (via saved Firebase refreshToken) -> fires
 *    instant general broadcast notifications sent by the admin.
 */
public class GlassDeskNotificationService extends Service {

    public static final String SERVICE_CHANNEL_ID = "glassdesk_realtime_service_channel";
    public static final String GENERAL_CHANNEL_ID = "glassdesk_general_messages_channel";
    public static final int SERVICE_NOTIFICATION_ID = 9050;

    public static final String KEY_FIREBASE_REFRESH_TOKEN = "firebase_refresh_token";
    public static final String KEY_FIREBASE_ID_TOKEN = "firebase_id_token";
    public static final String KEY_FIREBASE_ID_TOKEN_EXPIRY = "firebase_id_token_expiry";
    public static final String KEY_LAST_BROADCAST_ID = "last_broadcast_message_id";

    private static final long POLL_INTERVAL_SECONDS = 45L;

    private ScheduledExecutorService scheduler;

    public static void startIfPermitted(Context context) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            int perm = ContextCompat.checkSelfPermission(appCtx, Manifest.permission.POST_NOTIFICATIONS);
            if (perm != PackageManager.PERMISSION_GRANTED) {
                return;
            }
        }

        try {
            Intent intent = new Intent(appCtx, GlassDeskNotificationService.class);
            ContextCompat.startForegroundService(appCtx, intent);
        } catch (Exception ignored) {
            // On Android 12+ background FGS restrictions (e.g. cold boot), WorkManager/AlarmManager covers updates
        }
    }

    public static void saveRefreshToken(Context context, String refreshToken) {
        if (context == null || refreshToken == null || refreshToken.trim().isEmpty()) return;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(
                UpdateCheckWorker.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        prefs.edit()
                .putString(KEY_FIREBASE_REFRESH_TOKEN, refreshToken.trim())
                .apply();
    }

    public static void clearAuthTokens(Context context) {
        if (context == null) return;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(
                UpdateCheckWorker.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        prefs.edit()
                .remove(KEY_FIREBASE_REFRESH_TOKEN)
                .remove(KEY_FIREBASE_ID_TOKEN)
                .remove(KEY_FIREBASE_ID_TOKEN_EXPIRY)
                .apply();
    }

    public static void markBroadcastNotified(Context context, String messageId) {
        if (context == null || messageId == null || messageId.trim().isEmpty()) return;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(
                UpdateCheckWorker.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        prefs.edit().putString(KEY_LAST_BROADCAST_ID, messageId.trim()).apply();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        startPersistentForegroundNotification();
        startPollingLoop();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startPersistentForegroundNotification();
        if (scheduler == null || scheduler.isShutdown()) {
            startPollingLoop();
        }
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        // Re-arm quick check & service wakeup when user swipes GlassDesk out of Recents
        Context appCtx = getApplicationContext();
        UpdateAlarmReceiver.scheduleNextAlarm(appCtx);
        try {
            AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                Intent restart = new Intent(appCtx, UpdateAlarmReceiver.class);
                restart.setAction(UpdateAlarmReceiver.ACTION_CHECK_UPDATES_ALARM);
                int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    piFlags |= PendingIntent.FLAG_IMMUTABLE;
                }
                PendingIntent pi = PendingIntent.getBroadcast(appCtx, 9055, restart, piFlags);
                am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 5_000L, pi);
            }
        } catch (Exception ignored) {
            // Best-effort OEM persistence
        }
    }

    @Override
    public void onDestroy() {
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startPersistentForegroundNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel serviceChannel = new NotificationChannel(
                    SERVICE_CHANNEL_ID,
                    "خدمة الإشعارات الفورية",
                    NotificationManager.IMPORTANCE_LOW
            );
            serviceChannel.setDescription("تُبقي استقبال الإشعارات والتحديثات التلقائية مفعّلاً حتى عند إغلاق التطبيق");
            serviceChannel.setShowBadge(false);
            serviceChannel.setSound(null, null);
            serviceChannel.enableVibration(false);
            nm.createNotificationChannel(serviceChannel);
        }

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent openPi = PendingIntent.getActivity(this, SERVICE_NOTIFICATION_ID, openIntent, piFlags);

        int iconResId = getNotificationIconResId(this);

        Notification notification = new NotificationCompat.Builder(this, SERVICE_CHANNEL_ID)
                .setSmallIcon(iconResId)
                .setContentTitle("GlassDesk")
                .setContentText("استقبال الإشعارات الفورية مفعّل")
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setOngoing(true)
                .setSilent(true)
                .setContentIntent(openPi)
                .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    SERVICE_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        } else {
            startForeground(SERVICE_NOTIFICATION_ID, notification);
        }
    }

    private void startPollingLoop() {
        scheduler = Executors.newSingleThreadScheduledExecutor();
        scheduler.scheduleWithFixedDelay(
                () -> {
                    Context appCtx = getApplicationContext();
                    try {
                        // 1. Automatic GitHub Releases APK update check (zero manual action!)
                        UpdateCheckWorker.checkForUpdatesNow(appCtx, false);
                    } catch (Exception ignored) {
                        // Retry on next cycle
                    }
                    try {
                        // 2. Authenticated Firestore general broadcast notification check
                        pollLatestBroadcast(appCtx);
                    } catch (Exception ignored) {
                        // Retry on next cycle
                    }
                },
                3L,
                POLL_INTERVAL_SECONDS,
                TimeUnit.SECONDS
        );
    }

    private void pollLatestBroadcast(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
        String refreshToken = prefs.getString(KEY_FIREBASE_REFRESH_TOKEN, "");
        if (refreshToken == null || refreshToken.trim().isEmpty()) {
            return;
        }

        String apiKey = getConfigString(context, "glassdesk_firebase_api_key");
        String projectId = getConfigString(context, "glassdesk_firebase_project_id");
        String databaseId = getConfigString(context, "glassdesk_firebase_database_id");
        if (apiKey.isEmpty() || projectId.isEmpty() || databaseId.isEmpty()) {
            return;
        }

        String idToken = getOrRefreshFirebaseIdToken(prefs, apiKey, refreshToken);
        if (idToken == null || idToken.isEmpty()) {
            return;
        }

        String docUrl = "https://firestore.googleapis.com/v1/projects/"
                + projectId + "/databases/" + databaseId + "/documents/broadcasts/latest";

        HttpURLConnection conn = null;
        try {
            URL url = new URL(docUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setUseCaches(false);
            conn.setRequestProperty("Authorization", "Bearer " + idToken);
            conn.setRequestProperty("Accept", "application/json");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_UNAUTHORIZED) {
                // Force token refresh on next cycle
                prefs.edit().remove(KEY_FIREBASE_ID_TOKEN).remove(KEY_FIREBASE_ID_TOKEN_EXPIRY).apply();
                return;
            }
            if (code != HttpURLConnection.HTTP_OK) {
                return;
            }

            String raw = readStream(conn.getInputStream());
            JSONObject doc = new JSONObject(raw);
            JSONObject fields = doc.optJSONObject("fields");
            if (fields == null) return;

            String messageId = extractStringField(fields, "messageId");
            String title = extractStringField(fields, "title");
            String body = extractStringField(fields, "body");
            if (messageId.isEmpty() || title.isEmpty() || body.isEmpty()) {
                return;
            }

            String lastNotifiedId = prefs.getString(KEY_LAST_BROADCAST_ID, "");
            if (messageId.equals(lastNotifiedId)) {
                return;
            }

            prefs.edit().putString(KEY_LAST_BROADCAST_ID, messageId).apply();
            showGeneralNotification(context, messageId, title, body);
        } catch (Exception ignored) {
            // Network transient error — retry next cycle
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    @Nullable
    private String getOrRefreshFirebaseIdToken(
            SharedPreferences prefs,
            String apiKey,
            String refreshToken
    ) {
        String cachedToken = prefs.getString(KEY_FIREBASE_ID_TOKEN, "");
        long expiryMs = prefs.getLong(KEY_FIREBASE_ID_TOKEN_EXPIRY, 0L);
        long now = System.currentTimeMillis();
        if (cachedToken != null && !cachedToken.isEmpty() && now < expiryMs - 120_000L) {
            return cachedToken;
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL("https://securetoken.googleapis.com/v1/token?key=" + URLEncoder.encode(apiKey, "UTF-8"));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");

            String formBody = "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refreshToken, "UTF-8");
            try (OutputStream out = conn.getOutputStream()) {
                out.write(formBody.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }

            if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
                return null;
            }

            JSONObject json = new JSONObject(readStream(conn.getInputStream()));
            String newIdToken = json.optString("id_token", "");
            long expiresInSec = json.optLong("expires_in", 3600L);
            if (newIdToken.isEmpty()) return null;

            prefs.edit()
                    .putString(KEY_FIREBASE_ID_TOKEN, newIdToken)
                    .putLong(KEY_FIREBASE_ID_TOKEN_EXPIRY, now + expiresInSec * 1000L)
                    .apply();
            return newIdToken;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    public static void showGeneralNotification(
            Context context,
            String messageId,
            String title,
            String body
    ) {
        if (context == null || title == null || title.trim().isEmpty()) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            int perm = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS);
            if (perm != PackageManager.PERMISSION_GRANTED) {
                return;
            }
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    GENERAL_CHANNEL_ID,
                    "الإشعارات والرسائل العامة",
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("رسائل وتنبيهات إدارة GlassDesk الفورية");
            channel.enableVibration(true);
            channel.setShowBadge(true);
            nm.createNotificationChannel(channel);
        }

        Intent openIntent = new Intent(context, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int notifId = 9100 + Math.abs((messageId != null ? messageId : title).hashCode() % 800);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(context, notifId, openIntent, piFlags);

        int iconResId = getNotificationIconResId(context);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, GENERAL_CHANNEL_ID)
                .setSmallIcon(iconResId)
                .setContentTitle(title.trim())
                .setContentText(body != null ? body.trim() : "")
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null ? body.trim() : ""))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);

        nm.notify(notifId, builder.build());
    }

    private static int getNotificationIconResId(Context context) {
        int iconResId = context.getResources().getIdentifier(
                "ic_stat_glassdesk_update",
                "drawable",
                context.getPackageName()
        );
        return iconResId != 0 ? iconResId : android.R.drawable.ic_dialog_info;
    }

    private static String getConfigString(Context context, String resName) {
        int resId = context.getResources().getIdentifier(resName, "string", context.getPackageName());
        if (resId == 0) return "";
        String val = context.getString(resId);
        return val != null ? val.trim() : "";
    }

    private static String extractStringField(JSONObject fields, String key) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return "";
        return obj.optString("stringValue", "").trim();
    }

    private static String readStream(InputStream in) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }
}
