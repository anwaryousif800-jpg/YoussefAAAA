package com.glassdesk.remote;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.tasks.Task;

import java.util.concurrent.TimeUnit;

/**
 * Native Capacitor plugin bridging:
 * 1) In-App Native Android Google Sign-In Account Picker Sheet (GoogleSignInClient -> idToken).
 * 2) Android 13+ notification permissions, Install-Unknown-Apps permission, battery optimization.
 * 3) Closed-app WorkManager + AlarmManager update checks & trusted-host APK installer.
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

    /**
     * Launches Android's native in-app Google Account Picker sheet (zero external browser!).
     * Requires SHA-1 of the APK signing key registered on the Android app (`com.glassdesk.remote`)
     * in Firebase Console. Returns `{ idToken, email, displayName }` directly to Firebase Auth.
     */
    @PluginMethod
    public void signInWithGoogleNative(PluginCall call) {
        if (getActivity() == null) {
            call.reject("Activity unavailable.");
            return;
        }

        String webClientId = call.getString("webClientId", "");
        if (webClientId == null || webClientId.trim().isEmpty()) {
            int resId = getContext().getResources().getIdentifier(
                    "glassdesk_google_web_client_id",
                    "string",
                    getContext().getPackageName()
            );
            if (resId != 0) {
                webClientId = getContext().getString(resId);
            }
        }

        if (webClientId == null || webClientId.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("needsShaSetup", true);
            ret.put("code", 10);
            call.resolve(ret);
            return;
        }

        GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                .requestIdToken(webClientId.trim())
                .requestEmail()
                .build();

        GoogleSignInClient client = GoogleSignIn.getClient(getActivity(), gso);
        // Sign out cached picker selection first so Android ALWAYS shows the account chooser dropdown
        client.signOut().addOnCompleteListener(task -> {
            if (getActivity() == null) {
                call.reject("Activity unavailable.");
                return;
            }
            Intent signInIntent = client.getSignInIntent();
            startActivityForResult(call, signInIntent, "handleGoogleSignInResult");
        });
    }

    @ActivityCallback
    private void handleGoogleSignInResult(PluginCall call, ActivityResult result) {
        if (call == null) return;

        if (result.getResultCode() == Activity.RESULT_CANCELED && result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }

        Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(result.getData());
        try {
            GoogleSignInAccount account = task.getResult(ApiException.class);
            String idToken = account != null ? account.getIdToken() : null;
            if (idToken == null || idToken.trim().isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("needsShaSetup", true);
                ret.put("code", 10);
                call.resolve(ret);
                return;
            }

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("idToken", idToken);
            ret.put("email", account.getEmail() != null ? account.getEmail() : "");
            ret.put("displayName", account.getDisplayName() != null ? account.getDisplayName() : "");
            call.resolve(ret);
        } catch (ApiException e) {
            int statusCode = e.getStatusCode();
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("code", statusCode);
            // Status 12501 = user cancelled; Status 10 = DEVELOPER_ERROR (SHA-1 missing in Firebase Console)
            ret.put("cancelled", statusCode == 12501);
            ret.put("needsShaSetup", statusCode == 10 || statusCode == 12500);
            call.resolve(ret);
        }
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
        String repo = call.getString("repo", UpdateCheckWorker.getEffectiveGithubRepo(getContext()));
        if (repo != null && repo.trim().equalsIgnoreCase(UpdateCheckWorker.LEGACY_GITHUB_REPO)) {
            repo = UpdateCheckWorker.DEFAULT_GITHUB_REPO;
        }
        if (repo != null && repo.trim().matches("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")) {
            SharedPreferences prefs = getContext().getSharedPreferences(
                    UpdateCheckWorker.PREFS_NAME,
                    Context.MODE_PRIVATE
            );
            prefs.edit().putString(UpdateCheckWorker.KEY_GITHUB_REPO, repo.trim()).apply();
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
    public void fetchLatestRelease(PluginCall call) {
        String repo = call.getString("repo", UpdateCheckWorker.getEffectiveGithubRepo(getContext()));
        new Thread(() -> {
            UpdateCheckWorker.ReleaseCandidate candidate =
                    UpdateCheckWorker.fetchLatestReleaseCandidate(repo);
            JSObject ret = new JSObject();
            if (candidate != null) {
                ret.put("found", true);
                ret.put("versionName", candidate.versionName);
                ret.put("versionCode", candidate.versionCode);
                ret.put("apkDownloadUrl", candidate.apkUrl);
            } else {
                ret.put("found", false);
            }
            call.resolve(ret);
        }).start();
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String url = call.getString("url", "");
        String versionName = call.getString("versionName", "latest");
        if (!UpdateCheckWorker.isTrustedGithubDownloadUrl(url)) {
            call.reject("Untrusted update download URL blocked.");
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

        if (!UpdateCheckWorker.isTrustedGithubDownloadUrl(downloadUrl)) {
            call.reject("Untrusted update notification URL blocked.");
            return;
        }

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

    @PluginMethod
    public void saveAuthSession(PluginCall call) {
        String refreshToken = call.getString("refreshToken", "");
        if (refreshToken != null && !refreshToken.trim().isEmpty()) {
            GlassDeskNotificationService.saveRefreshToken(getContext(), refreshToken);
        }
        GlassDeskNotificationService.startIfPermitted(getContext());
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearAuthSession(PluginCall call) {
        GlassDeskNotificationService.clearAuthTokens(getContext());
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startRealtimeNotifications(PluginCall call) {
        GlassDeskNotificationService.startIfPermitted(getContext());
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void showGeneralNotification(PluginCall call) {
        String messageId = call.getString("messageId", "msg_" + System.currentTimeMillis());
        String title = call.getString("title", "إشعار جديد من GlassDesk");
        String body = call.getString("body", "");

        GlassDeskNotificationService.markBroadcastNotified(getContext(), messageId);
        GlassDeskNotificationService.showGeneralNotification(
                getContext(),
                messageId,
                title,
                body
        );
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    /**
     * Fallback browser loopback bridge used ONLY if SHA-1 is not yet added in Firebase Console.
     */
    @PluginMethod
    public void startLocalGoogleAuth(PluginCall call) {
        String state = call.getString("state", "");
        if (state == null || state.trim().length() < 12) {
            call.reject("Valid cryptographic state nonce is required.");
            return;
        }
        if (activeAuthServer != null) {
            activeAuthServer.stop();
            activeAuthServer = null;
        }

        try {
            activeAuthServer = new LocalAuthBridgeServer(
                    getContext(),
                    state.trim(),
                    (idToken, accessToken, returnedState) -> {
                        JSObject payload = new JSObject();
                        payload.put("idToken", idToken);
                        payload.put("accessToken", accessToken);
                        payload.put("state", returnedState);
                        notifyListeners("googleAuthCallback", payload, true);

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
            String authUrl = "http://localhost:" + port + "/auth?state=" + Uri.encode(state.trim());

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
