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
 * Background Android WorkManager worker for GlassDesk updates.
 *
 * 1) Checks GitHub Releases CDN manifest (`releases/latest/download/latest-release.json`) FIRST
 *    so mobile carrier NAT networks NEVER hit GitHub's 60/hour unauthenticated API rate limit.
 * 2) Falls back to `api.github.com/repos/<repo>/releases/latest` if needed.
 * 3) Posts a high-priority heads-up notification using a dedicated monochrome vector icon and
 *    a direct Activity PendingIntent (`UpdateInstallerActivity`) so Android 12-15 NEVER blocks
 *    launching the in-place APK installer even when GlassDesk is completely closed.
 */
public class UpdateCheckWorker extends Worker {

    public static final String PREFS_NAME = "glassdesk_updater_prefs";
    public static final String KEY_GITHUB_REPO = "github_repo";
    public static final String KEY_LAST_NOTIFIED_VERSION = "last_notified_version";
    public static final String DEFAULT_GITHUB_REPO = "anwaryousif800-jpg/YoussefAAAA";
    public static final String LEGACY_GITHUB_REPO = "anwaryousif800-jpg/hausefAAAA";
    public static final String CHANNEL_ID = "glassdesk_updates_channel_v2";
    public static final int NOTIFICATION_ID = 9042;

    private static final Pattern BUILD_NUMBER_PATTERN =
            Pattern.compile("Build\\s+(\\d+)", Pattern.CASE_INSENSITIVE);

    static class ReleaseCandidate {
        final String versionName;
        final long versionCode;
        final String apkUrl;

        ReleaseCandidate(String versionName, long versionCode, String apkUrl) {
            this.versionName = versionName;
            this.versionCode = versionCode;
            this.apkUrl = apkUrl;
        }
    }

    public UpdateCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        // Always ensure AlarmManager wakeup stays armed even if the OS cleared alarms
        UpdateAlarmReceiver.scheduleNextAlarm(context);
        GlassDeskNotificationService.startIfPermitted(context);

        boolean forceNotify = getInputData().getBoolean("force", false);
        try {
            checkForUpdatesNow(context, forceNotify);
            return Result.success();
        } catch (Exception e) {
            return Result.retry();
        }
    }

    /**
     * Resolves the real GitHub repository from SharedPreferences or build-time string resource,
     * automatically migrating the legacy dead repo slug (`hausefAAAA`) to `YoussefAAAA`.
     */
    public static String getEffectiveGithubRepo(Context context) {
        String fallbackRepo = DEFAULT_GITHUB_REPO;
        if (context != null) {
            int resId = context.getResources().getIdentifier(
                    "glassdesk_github_repo",
                    "string",
                    context.getPackageName()
            );
            if (resId != 0) {
                String resRepo = context.getString(resId);
                if (resRepo != null && resRepo.trim().matches("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")) {
                    fallbackRepo = resRepo.trim();
                }
            }
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String saved = prefs.getString(KEY_GITHUB_REPO, "");
            if (saved != null && saved.trim().equalsIgnoreCase(LEGACY_GITHUB_REPO)) {
                prefs.edit().putString(KEY_GITHUB_REPO, fallbackRepo).apply();
                return fallbackRepo;
            }
            if (saved != null && saved.trim().matches("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")) {
                return saved.trim();
            }
            return fallbackRepo;
        }
        return fallbackRepo;
    }

    /**
     * Fetches the newest release directly from GitHub CDN (`latest-release.json`, zero API rate limit)
     * with fallback to GitHub REST Releases API.
     */
    static ReleaseCandidate fetchLatestReleaseCandidate(String repo) {
        if (repo == null
                || repo.trim().equalsIgnoreCase(LEGACY_GITHUB_REPO)
                || !repo.trim().matches("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")) {
            repo = DEFAULT_GITHUB_REPO;
        } else {
            repo = repo.trim();
        }
        // 1. Primary (Zero API rate limit): CDN-hosted latest-release.json
        ReleaseCandidate candidate = fetchFromCdnManifest(repo);
        // 2. Fallback: GitHub REST Releases API
        if (candidate == null) {
            candidate = fetchFromGithubApi(repo);
        }
        return candidate;
    }

    /**
     * Shared automatic GitHub Releases update check invoked by both WorkManager
     * and the 24/7 GlassDeskNotificationService.
     */
    public static boolean checkForUpdatesNow(Context context, boolean forceNotify) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String repo = getEffectiveGithubRepo(context);
        ReleaseCandidate candidate = fetchLatestReleaseCandidate(repo);

        if (candidate == null || candidate.apkUrl == null || candidate.apkUrl.isEmpty()) {
            return false;
        }

        long installedCode = getInstalledVersionCode(context);
        String installedName = getInstalledVersionName(context);

        boolean isNewer = candidate.versionCode > installedCode
                || compareSemver(candidate.versionName, installedName) > 0;

        if (!isNewer) {
            return false;
        }

        String notifyKey = candidate.versionName + ":" + candidate.versionCode;
        String lastNotified = prefs.getString(KEY_LAST_NOTIFIED_VERSION, "");
        if (!forceNotify && notifyKey.equals(lastNotified)) {
            return false;
        }

        prefs.edit().putString(KEY_LAST_NOTIFIED_VERSION, notifyKey).apply();

        showClickableUpdateNotification(
                context,
                "تحديث جديد لـ GlassDesk (v" + candidate.versionName + ")",
                "اضغط للتحميل والتثبيت المباشر فوق التطبيق بدون حذف بياناتك.",
                candidate.apkUrl,
                candidate.versionName
        );
        return true;
    }

    public static boolean isTrustedGithubDownloadUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL parsed = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(parsed.getProtocol())) return false;
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase() : "";
            return "github.com".equals(host)
                    || "api.github.com".equals(host)
                    || host.endsWith(".githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    private static ReleaseCandidate fetchFromCdnManifest(String repo) {
        String manifestUrl = "https://github.com/" + repo + "/releases/latest/download/latest-release.json";
        String raw = httpGetFollowingRedirects(manifestUrl, false);
        if (raw == null || raw.isEmpty()) return null;

        try {
            JSONObject json = new JSONObject(raw);
            String versionName = json.optString("versionName", "").trim().replaceFirst("^[vV]", "");
            long versionCode = json.optLong("versionCode", 0L);
            String apkUrl = json.optString("apkDownloadUrl", "").trim();
            if (apkUrl.isEmpty()) {
                apkUrl = json.optString("apkUrl", "").trim();
            }
            if (versionName.isEmpty() || !isTrustedGithubDownloadUrl(apkUrl)) {
                return null;
            }
            if (versionCode <= 0L) {
                versionCode = parseRemoteVersionCode(versionName, "");
            }
            return new ReleaseCandidate(versionName, versionCode, apkUrl);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static ReleaseCandidate fetchFromGithubApi(String repo) {
        String apiUrl = "https://api.github.com/repos/" + repo + "/releases/latest";
        String raw = httpGetFollowingRedirects(apiUrl, true);
        if (raw == null || raw.isEmpty()) {
            // Fallback to /releases?per_page=1 in case newest release was tagged as prerelease
            String listRaw = httpGetFollowingRedirects(
                    "https://api.github.com/repos/" + repo + "/releases?per_page=1",
                    true
            );
            if (listRaw == null || listRaw.isEmpty()) return null;
            try {
                JSONArray arr = new JSONArray(listRaw);
                if (arr.length() == 0) return null;
                raw = arr.getJSONObject(0).toString();
            } catch (Exception ignored) {
                return null;
            }
        }

        try {
            JSONObject json = new JSONObject(raw);
            String rawTag = json.optString("tag_name", "").trim();
            if (rawTag.isEmpty()) return null;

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
                    if (name.endsWith(".apk") && isTrustedGithubDownloadUrl(dl)) {
                        apkUrl = dl;
                        if (!name.contains("debug")) {
                            break;
                        }
                    }
                }
            }
            if (apkUrl.isEmpty()) return null;
            return new ReleaseCandidate(remoteVersionName, remoteVersionCode, apkUrl);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String httpGetFollowingRedirects(String initialUrl, boolean githubApiHeader) {
        String currentUrl = initialUrl;
        for (int hops = 0; hops < 6; hops++) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(12000);
                conn.setUseCaches(false);
                conn.setRequestProperty("Cache-Control", "no-cache");
                conn.setRequestProperty("User-Agent", "GlassDesk-Android-Updater/2.0");
                if (githubApiHeader) {
                    conn.setRequestProperty("Accept", "application/vnd.github+json");
                } else {
                    conn.setRequestProperty("Accept", "application/json");
                }

                int code = conn.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                    String rawNext = conn.getHeaderField("Location");
                    if (rawNext == null || rawNext.trim().isEmpty()) {
                        return null;
                    }
                    String resolvedNext = new URL(url, rawNext.trim()).toString();
                    if (!isTrustedGithubDownloadUrl(resolvedNext)) {
                        return null;
                    }
                    currentUrl = resolvedNext;
                    continue;
                }

                if (code != HttpURLConnection.HTTP_OK) {
                    return null;
                }

                StringBuilder sb = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                }
                return sb.toString();
            } catch (Exception ignored) {
                return null;
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        }
        return null;
    }

    public static void showClickableUpdateNotification(
            Context context,
            String title,
            String body,
            String apkUrl,
            String versionName
    ) {
        if (!isTrustedGithubDownloadUrl(apkUrl)) {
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
            channel.setDescription("إشعارات توفر إصدارات جديدة من تطبيق GlassDesk حتى والتطبيق مغلق");
            channel.enableVibration(true);
            channel.setShowBadge(true);
            nm.createNotificationChannel(channel);
        }

        // Launch UpdateInstallerActivity DIRECTLY (Activity PendingIntent — Android 12-15 compliant!)
        Intent installerIntent = new Intent(context, UpdateInstallerActivity.class);
        installerIntent.putExtra(UpdateInstallerActivity.EXTRA_APK_URL, apkUrl);
        installerIntent.putExtra(
                UpdateInstallerActivity.EXTRA_VERSION_NAME,
                versionName != null ? versionName : "latest"
        );
        installerIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(
                context,
                NOTIFICATION_ID,
                installerIntent,
                flags
        );

        int iconResId = context.getResources().getIdentifier(
                "ic_stat_glassdesk_update",
                "drawable",
                context.getPackageName()
        );
        if (iconResId == 0) {
            iconResId = android.R.drawable.stat_sys_download_done;
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(iconResId)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .addAction(iconResId, "تحميل وتثبيت الآن", pendingIntent);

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
