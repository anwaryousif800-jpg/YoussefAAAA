package com.glassdesk.remote;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.pm.PackageInfoCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Periodic Android WorkManager background worker.
 * Runs automatically even when GlassDesk is closed or after device reboot,
 * checks GitHub Releases for newer APK versions, and posts a clickable
 * system notification that downloads & launches the in-place APK installer.
 */
public class UpdateCheckWorker extends Worker {

    public static final String PREFS_NAME = "glassdesk_updater_prefs";
    public static final String KEY_GITHUB_REPO = "github_repo";
    public static final String KEY_LAST_NOTIFIED_VERSION = "last_notified_version";
    public static final String DEFAULT_GITHUB_REPO = "anwaryousif800-jpg/hausefAAAA";
    public static final String CHANNEL_ID = "glassdesk_updates_channel";
    public static final int NOTIFICATION_ID = 9042;

    private static final Pattern BUILD_NUMBER_PATTERN =
            Pattern.compile("Build\\s+(\\d+)", Pattern.CASE_INSENSITIVE);

    public UpdateCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String repo = prefs.getString(KEY_GITHUB_REPO, DEFAULT_GITHUB_REPO);
        if (repo == null || !repo.matches("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")) {
            repo = DEFAULT_GITHUB_REPO;
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL("https://api.github.com/repos/" + repo + "/releases/latest");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "GlassDesk-Android-Updater");

            int code = conn.getResponseCode();
            if (code != 200) {
                return Result.success();
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
            }

            JSONObject json = new JSONObject(sb.toString());
            String rawTag = json.optString("tag_name", "").trim();
            if (rawTag.isEmpty()) {
                return Result.success();
            }

            String remoteVersionName = rawTag.replaceFirst("^[vV]", "");
            String body = json.optString("body", "");
            long remoteVersionCode = parseRemoteVersionCode(remoteVersionName, body);

            String apkUrl = "";
            JSONArray assets = json.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset == null) continue;
                    String name = asset.optString("name", "").toLowerCase();
                    String dl = asset.optString("browser_download_url", "");
                    if (name.endsWith(".apk") && dl.startsWith("https://")) {
                        apkUrl = dl;
                        // Prefer signed release APK over debug APK if multiple exist
                        if (!name.contains("debug")) {
                            break;
                        }
                    }
                }
            }

            if (apkUrl.isEmpty()) {
                return Result.success();
            }

            long installedCode = getInstalledVersionCode(context);
            String installedName = getInstalledVersionName(context);

            boolean isNewer = remoteVersionCode > installedCode
                    || compareSemver(remoteVersionName, installedName) > 0;

            if (!isNewer) {
                return Result.success();
            }

            String notifyKey = remoteVersionName + ":" + remoteVersionCode;
            boolean forceNotify = getInputData().getBoolean("force", false);
            String lastNotified = prefs.getString(KEY_LAST_NOTIFIED_VERSION, "");
            if (!forceNotify && notifyKey.equals(lastNotified)) {
                return Result.success();
            }

            prefs.edit().putString(KEY_LAST_NOTIFIED_VERSION, notifyKey).apply();

            showClickableUpdateNotification(
                    context,
                    "تحديث جديد لـ GlassDesk (v" + remoteVersionName + ")",
                    "اضغط للتحميل والتثبيت المباشر فوق التطبيق بدون حذف بياناتك.",
                    apkUrl,
                    remoteVersionName
            );

            return Result.success();
        } catch (Exception e) {
            return Result.retry();
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    public static void showClickableUpdateNotification(
            Context context,
            String title,
            String body,
            String apkUrl,
            String versionName
    ) {
        if (apkUrl == null || !apkUrl.startsWith("https://")) {
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            int perm = ContextCompat.checkSelfPermission(
                    context,
                    android.Manifest.permission.POST_NOTIFICATIONS
            );
            if (perm != PackageManager.PERMISSION_GRANTED) {
                return;
            }
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "تحديثات تطبيق GlassDesk",
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("إشعارات توفر إصدارات جديدة من تطبيق GlassDesk");
            nm.createNotificationChannel(channel);
        }

        Intent tapIntent = new Intent(context, UpdateActionReceiver.class);
        tapIntent.setAction(UpdateActionReceiver.ACTION_DOWNLOAD_UPDATE);
        tapIntent.putExtra(UpdateActionReceiver.EXTRA_APK_URL, apkUrl);
        tapIntent.putExtra(UpdateActionReceiver.EXTRA_VERSION_NAME, versionName != null ? versionName : "latest");

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getBroadcast(context, NOTIFICATION_ID, tapIntent, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(context.getApplicationInfo().icon)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);

        nm.notify(NOTIFICATION_ID, builder.build());
    }

    private static long parseRemoteVersionCode(String versionName, String body) {
        if (body != null) {
            Matcher matcher = BUILD_NUMBER_PATTERN.matcher(body);
            if (matcher.find()) {
                try {
                    return Long.parseLong(matcher.group(1));
                } catch (NumberFormatException ignored) {
                    // fall back to semver patch
                }
            }
        }
        String[] parts = versionName.split("\\.");
        if (parts.length >= 3) {
            try {
                long patch = Long.parseLong(parts[2].replaceAll("[^0-9]", ""));
                return patch >= 100 ? patch : 100 + patch;
            } catch (NumberFormatException ignored) {
                return 100;
            }
        }
        return 100;
    }

    public static long getInstalledVersionCode(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return PackageInfoCompat.getLongVersionCode(info);
        } catch (Exception e) {
            return 1;
        }
    }

    public static String getInstalledVersionName(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return info.versionName != null ? info.versionName : "1.0.0";
        } catch (Exception e) {
            return "1.0.0";
        }
    }

    private static int compareSemver(String a, String b) {
        int[] pa = parseSemver(a);
        int[] pb = parseSemver(b);
        for (int i = 0; i < 3; i++) {
            if (pa[i] != pb[i]) {
                return Integer.compare(pa[i], pb[i]);
            }
        }
        return 0;
    }

    private static int[] parseSemver(String version) {
        int[] res = new int[]{0, 0, 0};
        if (version == null) return res;
        String cleaned = version.trim().replaceFirst("^[vV]", "");
        String[] parts = cleaned.split("\\.");
        for (int i = 0; i < Math.min(3, parts.length); i++) {
            String digits = parts[i].replaceAll("[^0-9]", "");
            if (!digits.isEmpty()) {
                try {
                    res[i] = Integer.parseInt(digits);
                } catch (NumberFormatException ignored) {
                    res[i] = 0;
                }
            }
        }
        return res;
    }
}
