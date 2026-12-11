package com.glassdesk.remote;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Dedicated foreground Activity launched directly when the user taps an update notification
 * (even when GlassDesk was completely closed) or triggers an in-app update.
 *
 * Downloads the HTTPS APK directly with live Arabic progress, verifies the APK ZIP magic bytes
 * (preventing corrupted installs), checks REQUEST_INSTALL_PACKAGES permission, and launches
 * the Android Package Installer from the foreground so Android 12-15 NEVER blocks it.
 */
public class UpdateInstallerActivity extends Activity {

    public static final String EXTRA_APK_URL = "extra_apk_url";
    public static final String EXTRA_VERSION_NAME = "extra_version_name";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloading = new AtomicBoolean(false);

    private String apkUrl = "";
    private String versionName = "latest";
    private File downloadedApkFile = null;
    private boolean waitingForInstallPermission = false;

    private TextView statusText;
    private TextView percentText;
    private ProgressBar progressBar;
    private Button primaryButton;
    private Button closeButton;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Intent intent = getIntent();
        if (intent != null) {
            String u = intent.getStringExtra(EXTRA_APK_URL);
            String v = intent.getStringExtra(EXTRA_VERSION_NAME);
            apkUrl = u != null ? u.trim() : "";
            versionName = (v != null && !v.trim().isEmpty()) ? v.trim() : "latest";
        }

        buildUi();

        if (!UpdateCheckWorker.isTrustedGithubDownloadUrl(apkUrl)) {
            showError("تم حظر رابط تحديث غير موثوق.");
            return;
        }

        startDownloadOrInstall();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (waitingForInstallPermission) {
            waitingForInstallPermission = false;
            if (hasInstallPermission()) {
                if (downloadedApkFile != null && downloadedApkFile.exists()) {
                    launchPackageInstaller(downloadedApkFile);
                } else {
                    startDownloadOrInstall();
                }
            } else {
                showPermissionNeededState();
            }
        }
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#090D16"));
        root.setKeepScreenOn(true);
        int pad = dp(24);
        root.setPadding(pad, pad, pad, pad);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(24), dp(28), dp(24), dp(24));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#131C2E"));
        cardBg.setCornerRadius(dp(24));
        cardBg.setStroke(dp(1), Color.parseColor("#2A3B59"));
        card.setBackground(cardBg);

        LinearLayout.LayoutParams cardParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        card.setLayoutParams(cardParams);

        TextView title = new TextView(this);
        title.setText("تحديث GlassDesk (v" + versionName + ")");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        card.addView(title);

        statusText = new TextView(this);
        statusText.setText("جاري تجهيز تحميل التحديث المباشر بدون حذف بياناتك...");
        statusText.setTextColor(Color.parseColor("#CBD5E1"));
        statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        statusText.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams statusParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        statusParams.topMargin = dp(12);
        statusText.setLayoutParams(statusParams);
        card.addView(statusText);

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgress(0);
        progressBar.setIndeterminate(true);
        LinearLayout.LayoutParams pbParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(10)
        );
        pbParams.topMargin = dp(22);
        progressBar.setLayoutParams(pbParams);
        card.addView(progressBar);

        percentText = new TextView(this);
        percentText.setText("جاري الاتصال...");
        percentText.setTextColor(Color.parseColor("#38BDF8"));
        percentText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        percentText.setTypeface(Typeface.DEFAULT_BOLD);
        percentText.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams pctParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        pctParams.topMargin = dp(10);
        percentText.setLayoutParams(pctParams);
        card.addView(percentText);

        primaryButton = new Button(this);
        primaryButton.setAllCaps(false);
        primaryButton.setTextColor(Color.parseColor("#042F2E"));
        primaryButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        primaryButton.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setColor(Color.parseColor("#34D399"));
        btnBg.setCornerRadius(dp(14));
        primaryButton.setBackground(btnBg);
        primaryButton.setVisibility(View.GONE);
        LinearLayout.LayoutParams btnParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(50)
        );
        btnParams.topMargin = dp(20);
        primaryButton.setLayoutParams(btnParams);
        card.addView(primaryButton);

        closeButton = new Button(this);
        closeButton.setText("إغلاق");
        closeButton.setAllCaps(false);
        closeButton.setTextColor(Color.parseColor("#E2E8F0"));
        closeButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        GradientDrawable closeBg = new GradientDrawable();
        closeBg.setColor(Color.parseColor("#1E293B"));
        closeBg.setCornerRadius(dp(14));
        closeButton.setBackground(closeBg);
        LinearLayout.LayoutParams closeParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(46)
        );
        closeParams.topMargin = dp(12);
        closeButton.setLayoutParams(closeParams);
        closeButton.setOnClickListener(v -> finish());
        card.addView(closeButton);

        root.addView(card);
        setContentView(root);
    }

    private void startDownloadOrInstall() {
        if (!hasInstallPermission()) {
            showPermissionNeededState();
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            return;
        }

        primaryButton.setVisibility(View.GONE);
        progressBar.setIndeterminate(true);
        statusText.setText("جاري تحميل التحديث من GitHub...");
        percentText.setText("0%");

        executor.execute(() -> {
            File targetFile = null;
            try {
                File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) {
                    throw new IllegalStateException("التخزين المحلي غير متاح.");
                }
                if (!dir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                }

                String downloadTargetUrl = apkUrl;
                if (!downloadTargetUrl.toLowerCase().contains(".apk")
                        || downloadTargetUrl.toLowerCase().contains("hausefaaaa")) {
                    UpdateCheckWorker.ReleaseCandidate resolved =
                            UpdateCheckWorker.fetchLatestReleaseCandidate(
                                    UpdateCheckWorker.getEffectiveGithubRepo(UpdateInstallerActivity.this)
                            );
                    if (resolved != null && UpdateCheckWorker.isTrustedGithubDownloadUrl(resolved.apkUrl)) {
                        downloadTargetUrl = resolved.apkUrl;
                        apkUrl = resolved.apkUrl;
                        if (resolved.versionName != null && !resolved.versionName.isEmpty()) {
                            versionName = resolved.versionName;
                        }
                    }
                }

                String safeVer = versionName.replaceAll("[^a-zA-Z0-9._-]", "");
                if (safeVer.isEmpty()) safeVer = "latest";
                targetFile = new File(dir, "GlassDesk-v" + safeVer + ".apk");
                if (targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }

                Exception lastErr = null;
                boolean succeeded = false;
                for (int attempt = 1; attempt <= 2; attempt++) {
                    try {
                        if (targetFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            targetFile.delete();
                        }
                        downloadApkFollowingRedirects(downloadTargetUrl, targetFile);
                        succeeded = true;
                        break;
                    } catch (Exception attemptErr) {
                        lastErr = attemptErr;
                        if (attempt < 2) {
                            mainHandler.post(() -> statusText.setText("انقطع الاتصال مؤقتاً — جاري إعادة المحاولة..."));
                            try {
                                Thread.sleep(1500);
                            } catch (InterruptedException ignored) {
                                break;
                            }
                        }
                    }
                }
                if (!succeeded) {
                    throw lastErr != null ? lastErr : new IllegalStateException("Download failed");
                }

                if (!isValidApkZip(targetFile)) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                    throw new IllegalStateException("ملف التحديث المحمّل غير مكتمل أو تالف.");
                }

                downloadedApkFile = targetFile;
                final File finalApk = targetFile;
                mainHandler.post(() -> {
                    downloading.set(false);
                    progressBar.setIndeterminate(false);
                    progressBar.setProgress(100);
                    percentText.setText("100% — اكتمل التحميل!");
                    statusText.setText("جاري فتح شاشة تحديث أندرويد لتثبيت النسخة الجديدة بدون حذف بياناتك...");
                    primaryButton.setText("فتح التثبيت الآن");
                    primaryButton.setVisibility(View.VISIBLE);
                    primaryButton.setOnClickListener(v -> launchPackageInstaller(finalApk));
                    launchPackageInstaller(finalApk);
                });
            } catch (Exception e) {
                if (targetFile != null && targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                final String detail = e.getMessage() != null && e.getMessage().startsWith("HTTP ")
                        ? " (" + e.getMessage() + ")"
                        : "";
                mainHandler.post(() -> {
                    downloading.set(false);
                    showError("تعذر تحميل التحديث" + detail + ". تأكد من اتصالك بالإنترنت ثم اضغط إعادة المحاولة.");
                });
            }
        });
    }

    private void downloadApkFollowingRedirects(String initialUrl, File outFile) throws Exception {
        String currentUrl = initialUrl;
        HttpURLConnection conn = null;
        boolean connectedOk = false;

        for (int hops = 0; hops < 8; hops++) {
            URL url = new URL(currentUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", "GlassDesk-Android-Updater/2.2");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String rawNext = conn.getHeaderField("Location");
                conn.disconnect();
                if (rawNext == null || rawNext.trim().isEmpty()) {
                    throw new IllegalStateException("Empty redirect target");
                }
                String resolvedNext = new URL(url, rawNext.trim()).toString();
                if (!UpdateCheckWorker.isTrustedGithubDownloadUrl(resolvedNext)) {
                    throw new IllegalStateException("Untrusted redirect target blocked");
                }
                currentUrl = resolvedNext;
                continue;
            }

            if (code != HttpURLConnection.HTTP_OK) {
                conn.disconnect();
                throw new IllegalStateException("HTTP " + code);
            }
            connectedOk = true;
            break;
        }

        if (conn == null || !connectedOk) {
            throw new IllegalStateException("Too many redirects");
        }

        try {
            long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    ? conn.getContentLengthLong()
                    : conn.getContentLength();

            try (InputStream in = conn.getInputStream();
                 FileOutputStream out = new FileOutputStream(outFile)) {
                byte[] buf = new byte[16384];
                long downloaded = 0L;
                int lastPct = -1;
                int read;
                while ((read = in.read(buf)) != -1) {
                    out.write(buf, 0, read);
                    downloaded += read;
                    if (totalBytes > 0) {
                        int pct = (int) Math.min(100, (downloaded * 100L) / totalBytes);
                        if (pct != lastPct) {
                            lastPct = pct;
                            final int p = pct;
                            final String dlMb = String.format(java.util.Locale.US, "%.1f", downloaded / (1024.0 * 1024.0));
                            final String totMb = String.format(java.util.Locale.US, "%.1f", totalBytes / (1024.0 * 1024.0));
                            mainHandler.post(() -> {
                                progressBar.setIndeterminate(false);
                                progressBar.setProgress(p);
                                percentText.setText(p + "% (" + dlMb + " / " + totMb + " MB)");
                            });
                        }
                    }
                }
                out.flush();
            }
        } finally {
            conn.disconnect();
        }
    }

    private static boolean isValidApkZip(File file) {
        if (file == null || !file.exists() || file.length() < 100_000L) {
            return false;
        }
        try (FileInputStream fis = new FileInputStream(file)) {
            byte[] header = new byte[4];
            if (fis.read(header) != 4) return false;
            return header[0] == 0x50 && header[1] == 0x4B && header[2] == 0x03 && header[3] == 0x04;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean hasInstallPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private void showPermissionNeededState() {
        progressBar.setIndeterminate(false);
        progressBar.setProgress(0);
        percentText.setText("مطلوب إذن التثبيت");
        statusText.setText("فعّل إذن «تثبيت التطبيقات غير المعروفة» لـ GlassDesk مرة واحدة فقط ليبدأ التحديث فوراً.");
        primaryButton.setText("تفعيل إذن التثبيت الآن");
        primaryButton.setVisibility(View.VISIBLE);
        primaryButton.setOnClickListener(v -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                waitingForInstallPermission = true;
                Intent settingsIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())
                );
                startActivity(settingsIntent);
            }
        });
    }

    private void showError(String message) {
        progressBar.setIndeterminate(false);
        progressBar.setProgress(0);
        percentText.setText("تعذر التحميل");
        statusText.setText(message);
        primaryButton.setText("إعادة المحاولة");
        primaryButton.setVisibility(View.VISIBLE);
        primaryButton.setOnClickListener(v -> startDownloadOrInstall());
    }

    private void launchPackageInstaller(File apkFile) {
        if (!hasInstallPermission()) {
            showPermissionNeededState();
            return;
        }
        try {
            Uri apkUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(installIntent);
        } catch (Exception e) {
            showError("تعذر فتح مثبّت أندرويد. حاول الضغط على «إعادة المحاولة».");
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
        ));
    }
}
