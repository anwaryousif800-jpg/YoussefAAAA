package com.glassdesk.remote;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;

/**
 * Listens for Android DownloadManager completion of our APK update download
 * and automatically opens the Android Package Installer via FileProvider so
 * the user updates GlassDesk in-place without uninstalling or losing data.
 */
public class DownloadCompleteReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) {
            return;
        }

        long completedId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
        if (completedId == -1L) return;

        SharedPreferences prefs = context.getSharedPreferences(
                UpdateCheckWorker.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        long expectedId = prefs.getLong(UpdateActionReceiver.KEY_ACTIVE_DOWNLOAD_ID, -2L);
        if (completedId != expectedId) {
            return;
        }

        String fileName = prefs.getString(UpdateActionReceiver.KEY_ACTIVE_DOWNLOAD_FILE, null);
        prefs.edit().remove(UpdateActionReceiver.KEY_ACTIVE_DOWNLOAD_ID).apply();

        DownloadManager dm = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null || fileName == null) return;

        DownloadManager.Query query = new DownloadManager.Query().setFilterById(completedId);
        try (Cursor cursor = dm.query(query)) {
            if (cursor == null || !cursor.moveToFirst()) return;
            int statusIdx = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS);
            if (statusIdx == -1 || cursor.getInt(statusIdx) != DownloadManager.STATUS_SUCCESSFUL) {
                Toast.makeText(context, "تعذر إكمال تحميل التحديث. حاول مرة أخرى.", Toast.LENGTH_LONG).show();
                return;
            }
        }

        File downloadsDir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloadsDir == null) return;
        File apkFile = new File(downloadsDir, fileName);
        if (!apkFile.exists()) return;

        launchApkInstaller(context, apkFile);
    }

    public static void launchApkInstaller(Context context, File apkFile) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !context.getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(
                    context,
                    "فعّل إذن «تثبيت التطبيقات غير المعروفة» لـ GlassDesk ليتم تثبيت التحديث تلقائياً",
                    Toast.LENGTH_LONG
            ).show();
            Intent settingsIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
            );
            settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(settingsIntent);
            return;
        }

        Uri apkUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                apkFile
        );

        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(installIntent);
    }
}
