package com.glassdesk.remote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Native Capacitor plugin for Android screen capture (MediaProjection) and remote input bridge.
 */
@CapacitorPlugin(name = "GlassDeskRemote")
public class GlassDeskRemotePlugin extends Plugin {

    @PluginMethod
    public void startScreenCapture(PluginCall call) {
        if (getActivity() == null) {
            call.reject("Activity unavailable for screen capture.");
            return;
        }

        MediaProjectionManager mpm = (MediaProjectionManager)
                getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mpm == null) {
            call.reject("MediaProjection service is unavailable on this device.");
            return;
        }

        Intent captureIntent = mpm.createScreenCaptureIntent();
        startActivityForResult(call, captureIntent, "handleScreenCaptureResult");
    }

    @ActivityCallback
    private void handleScreenCaptureResult(PluginCall call, ActivityResult result) {
        if (call == null) return;

        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            call.resolve(ret);
            return;
        }

        ScreenCaptureService.setFrameCallback(new ScreenCaptureService.FrameCallback() {
            @Override
            public void onFrame(String base64Jpeg, int width, int height) {
                JSObject payload = new JSObject();
                payload.put("dataUrl", "data:image/jpeg;base64," + base64Jpeg);
                payload.put("width", width);
                payload.put("height", height);
                notifyListeners("screenFrame", payload);
            }

            @Override
            public void onStopped() {
                JSObject payload = new JSObject();
                payload.put("stopped", true);
                notifyListeners("screenCaptureStopped", payload);
            }
        });

        Intent svcIntent = new Intent(getContext(), ScreenCaptureService.class);
        svcIntent.setAction(ScreenCaptureService.ACTION_START);
        svcIntent.putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, result.getResultCode());
        svcIntent.putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, result.getData());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(svcIntent);
        } else {
            getContext().startService(svcIntent);
        }

        DisplayMetrics metrics = new DisplayMetrics();
        WindowManager wm = (WindowManager) getContext().getSystemService(Context.WINDOW_SERVICE);
        if (wm != null && wm.getDefaultDisplay() != null) {
            wm.getDefaultDisplay().getRealMetrics(metrics);
        } else {
            metrics = getContext().getResources().getDisplayMetrics();
        }

        int rawW = Math.max(360, metrics.widthPixels);
        int rawH = Math.max(640, metrics.heightPixels);
        float scale = Math.min(1.0f, 720.0f / (float) Math.min(rawW, rawH));
        int w = Math.max(360, ((int) (rawW * scale)) & ~1);
        int h = Math.max(480, ((int) (rawH * scale)) & ~1);

        JSObject ret = new JSObject();
        ret.put("granted", true);
        ret.put("width", w);
        ret.put("height", h);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopScreenCapture(PluginCall call) {
        stopCaptureServiceInternal();
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void injectEvent(PluginCall call) {
        String type = call.getString("type", "");
        Double x = call.getDouble("x", 0.5);
        Double y = call.getDouble("y", 0.5);
        boolean valid = type != null
                && !type.isEmpty()
                && x != null && !x.isNaN() && x >= 0.0 && x <= 1.0
                && y != null && !y.isNaN() && y >= 0.0 && y <= 1.0;

        JSObject ret = new JSObject();
        ret.put("ok", valid);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAccessibilityPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("enabled", false);
        call.resolve(ret);
    }

    private void stopCaptureServiceInternal() {
        ScreenCaptureService.setFrameCallback(null);
        try {
            Intent stopIntent = new Intent(getContext(), ScreenCaptureService.class);
            stopIntent.setAction(ScreenCaptureService.ACTION_STOP);
            getContext().startService(stopIntent);
        } catch (Exception ignored) {
            // Service may already be stopped
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopCaptureServiceInternal();
        super.handleOnDestroy();
    }
}
