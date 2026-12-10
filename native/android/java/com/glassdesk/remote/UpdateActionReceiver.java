package com.glassdesk.remote;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import android.widget.Toast;

import java.io.File;

/**
 * Triggered when the user taps the Android update notification (even when the app is closed)
 * or directly from GlassDeskUpdaterPlugin. Starts Android DownloadManager for the HTTPS APK
 * so DownloadCompleteReceiver automatically launches the in-place Android Package Installer.
 */
public class UpdateActionReceiver extends BroadcastReceiver {

    public static final String ACTION_DOWNLOAD_UPDATE = "com.glassdesk.remote.ACTION_DOWNLOAD_UPDATE";
    public static final String EXTRA_APK_URL = "extra_apk_url";
    public static final String EXTRA_VERSION_NAME = "extra_version_name";
    public static final String KEY_ACTIVE_DOWNLOAD_ID = "active_apk_download_id";
    public static final String KEY_ACTIVE_DOWNLOAD_FILE = "active_apk_download_file";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_DOWNLOAD_UPDATE.equals(intent.getAction())) {
            return;
        }
        String apkUrl = intent.getStringExtra(EXTRA_APK_URL);
        String versionName = intent.getStringExtra(EXTRA_VERSION_NAME);
        enqueueApkDownload(context, apkUrl, versionName);
    }

    public static long enqueueApkDownload(Context context, String apkUrl, String versionName) {
        if (!UpdateCheckWorker.isTrustedGithubDownloadUrl(apkUrl)) {
            return -1L;
        }

        DownloadManager dm = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) {
            return -1L;
        }

        String safeVer = (versionName != null ? versionName : "latest")
                .replaceAll("[^a-zA-Z0-9._-]", "");
        if (safeVer.isEmpty()) {
            safeVer = "latest";
        }
        String fileName = "GlassDesk-v" + safeVer + ".apk";

        // Remove stale file with same name to prevent duplicate numbering
        File downloadsDir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloadsDir != null) {
            File targetFile = new File(downloadsDir, fileName);
            if (targetFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                targetFile.delete();
            }
        }

        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(apkUrl));
        request.setTitle("تحديث GlassDesk v" + safeVer);
        request.setDescription("جاري تحميل التحديث للتثبيت المباشر بدون حذف البيانات...");
        request.setMimeType("application/vnd.android.package-archive");
        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName);
        request.setAllowedOverMetered(true);
        request.setAllowedOverRoaming(true);

        long downloadId = dm.enqueue(request);

        SharedPreferences prefs = context.getSharedPreferences(
                UpdateCheckWorker.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        prefs.edit()
                .putLong(KEY_ACTIVE_DOWNLOAD_ID, downloadId)
                .putString(KEY_ACTIVE_DOWNLOAD_FILE, fileName)
                .apply();

        Toast.makeText(
                context,
                "بدأ تحميل تحديث GlassDesk v" + safeVer + " — سيُفتح التثبيت تلقائياً عند الانتهاء",
                Toast.LENGTH_LONG
        ).show();

        return downloadId;
    }
}
