package com.glassdesk.remote;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.TimeUnit;

/**
 * Native Capacitor plugin bridging Android 13+ notification permissions,
 * Install-Unknown-Apps permission, battery optimization exemption,
 * background WorkManager update scheduling, and 1-tap DownloadManager APK install.
 */
@CapacitorPlugin(name = "GlassDeskUpdater")
public class GlassDeskUpdaterPlugin extends Plugin {

    public static final String PERIODIC_WORK_NAME = "glassdesk_periodic_update_check";
    private static final int REQ_POST_NOTIFICATIONS = 4109;
    private LocalAuthBridgeServer activeAuthServer;

    public static void schedulePeriodicBackgroundChecks(Context context) {
        Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();

        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
                UpdateCheckWorker.class,
                15,
                TimeUnit.MINUTES
        )
                .setConstraints(constraints)
                .build();

        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC_WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                request
        );
        UpdateAlarmReceiver.scheduleNextAlarm(context);
    }

    @PluginMethod
    public void getPermissionsStatus(PluginCall call) {
        Context ctx = getContext();
        boolean notificationsGranted = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notificationsGranted = ContextCompat.checkSelfPermission(
                    ctx,
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
        }

        boolean installGranted = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            installGranted = ctx.getPackageManager().canRequestPackageInstalls();
        }

        boolean batteryIgnored = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                batteryIgnored = pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            }
        }

        JSObject ret = new JSObject();
        ret.put("notificationsGranted", notificationsGranted);
        ret.put("installPackagesGranted", installGranted);
        ret.put("batteryOptimizationIgnored", batteryIgnored);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("versionName", UpdateCheckWorker.getInstalledVersionName(ctx));
        ret.put("versionCode", UpdateCheckWorker.getInstalledVersionCode(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getActivity() != null) {
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        getActivity(),
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        REQ_POST_NOTIFICATIONS
                );
            }
        }
        JSObject ret = new JSObject();
        ret.put("requested", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestInstallPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && getActivity() != null) {
            Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
            );
            getActivity().startActivity(intent);
        }
        JSObject ret = new JSObject();
        ret.put("opened", true);
        call.resolve(ret);
    }

    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && getActivity() != null) {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getContext().getPackageName())) {
                Intent intent = new Intent(
                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:" + getContext().getPackageName())
                );
                getActivity().startActivity(intent);
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setGithubRepo(PluginCall call) {
        String repo = call.getString("repo", UpdateCheckWorker.DEFAULT_GITHUB_REPO);
        if (repo != null && repo.matches("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")) {
            SharedPreferences prefs = getContext().getSharedPreferences(
                    UpdateCheckWorker.PREFS_NAME,
                    Context.MODE_PRIVATE
            );
            prefs.edit().putString(UpdateCheckWorker.KEY_GITHUB_REPO, repo).apply();
        }
        schedulePeriodicBackgroundChecks(getContext());
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void checkNowInBackground(PluginCall call) {
        boolean force = Boolean.TRUE.equals(call.getBoolean("force", true));
        UpdateAlarmReceiver.scheduleNextAlarm(getContext());
        UpdateAlarmReceiver.enqueueImmediateCheck(getContext(), force);
        JSObject ret = new JSObject();
        ret.put("enqueued", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String url = call.getString("url", "");
        String versionName = call.getString("versionName", "latest");
        if (url == null || !url.startsWith("https://")) {
            call.reject("HTTPS APK URL is required.");
            return;
        }
        Intent installerIntent = new Intent(getContext(), UpdateInstallerActivity.class);
        installerIntent.putExtra(UpdateInstallerActivity.EXTRA_APK_URL, url);
        installerIntent.putExtra(UpdateInstallerActivity.EXTRA_VERSION_NAME, versionName);
        installerIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        getContext().startActivity(installerIntent);

        JSObject ret = new JSObject();
        ret.put("downloadId", 1);
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void showUpdateNotification(PluginCall call) {
        String title = call.getString("title", "تحديث جديد لـ GlassDesk");
        String body = call.getString("body", "اضغط للتحميل والتثبيت المباشر بدون حذف بياناتك.");
        String downloadUrl = call.getString("downloadUrl", "");
        String versionName = call.getString("versionName", "latest");

        UpdateCheckWorker.showClickableUpdateNotification(
                getContext(),
                title,
                body,
                downloadUrl,
                versionName
        );
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    /**
     * Starts an ephemeral loopback-only server (`http://localhost:<port>/auth`) inside the APK
     * and opens it in the phone's full system browser (preserving `window.opener` for Firebase
     * `signInWithPopup` without any external server 404 or WebView disallowed_useragent error).
     */
    @PluginMethod
    public void startLocalGoogleAuth(PluginCall call) {
        String state = call.getString("state", "");
        if (activeAuthServer != null) {
            activeAuthServer.stop();
            activeAuthServer = null;
        }

        try {
            activeAuthServer = new LocalAuthBridgeServer(
                    getContext(),
                    state,
                    (idToken, accessToken, returnedState) -> {
                        JSObject payload = new JSObject();
                        payload.put("idToken", idToken);
                        payload.put("accessToken", accessToken);
                        payload.put("state", returnedState);
                        notifyListeners("googleAuthCallback", payload, true);

                        // Bring GlassDesk MainActivity straight back to foreground
                        try {
                            Intent bringToFront = new Intent(getContext(), MainActivity.class);
                            bringToFront.addFlags(
                                    Intent.FLAG_ACTIVITY_NEW_TASK
                                            | Intent.FLAG_ACTIVITY_SINGLE_TOP
                                            | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                            );
                            getContext().startActivity(bringToFront);
                        } catch (Exception ignored) {
                            // Deep link fallback handles foreground switch as well
                        }

                        if (activeAuthServer != null) {
                            LocalAuthBridgeServer toStop = activeAuthServer;
                            activeAuthServer = null;
                            new android.os.Handler(android.os.Looper.getMainLooper())
                                    .postDelayed(toStop::stop, 1500);
                        }
                    }
            );

            int port = activeAuthServer.start();
            String authUrl = "http://localhost:" + port + "/auth?state=" + Uri.encode(state != null ? state : "");

            Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(authUrl));
            browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(browserIntent);

            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("port", port);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to start local Google Auth bridge: " + e.getMessage());
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (activeAuthServer != null) {
            activeAuthServer.stop();
            activeAuthServer = null;
        }
        super.handleOnDestroy();
    }
}
