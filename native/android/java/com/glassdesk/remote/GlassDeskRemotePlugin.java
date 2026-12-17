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

    private double dragStartX = -1.0;
    private double dragStartY = -1.0;

    @PluginMethod
    public void getControlStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("accessibilityEnabled", GlassDeskAccessibilityService.isConnected());
        call.resolve(ret);
    }

    @PluginMethod
    public void injectEvent(PluginCall call) {
        String type = call.getString("type", "");
        GlassDeskAccessibilityService service = GlassDeskAccessibilityService.getInstance();
        if (service == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("needsAccessibility", true);
            call.resolve(ret);
            return;
        }

        boolean ok = false;
        Double xObj = call.getDouble("x", 0.5);
        Double yObj = call.getDouble("y", 0.5);
        double x = xObj != null && !xObj.isNaN() ? Math.max(0.0, Math.min(1.0, xObj)) : 0.5;
        double y = yObj != null && !yObj.isNaN() ? Math.max(0.0, Math.min(1.0, yObj)) : 0.5;

        if ("click".equals(type)) {
            String button = call.getString("button", "left");
            if ("right".equals(button)) {
                ok = service.performLongPress(x, y);
            } else {
                ok = service.performTap(x, y, "double".equals(button));
            }
        } else if ("mousedown".equals(type)) {
            dragStartX = x;
            dragStartY = y;
            ok = true;
        } else if ("mouseup".equals(type)) {
            if (dragStartX >= 0.0 && dragStartY >= 0.0) {
                double dist = Math.hypot(x - dragStartX, y - dragStartY);
                if (dist > 0.025) {
                    ok = service.performSwipe(dragStartX, dragStartY, x, y, 220L);
                } else {
                    ok = service.performTap(x, y, false);
                }
            }
            dragStartX = -1.0;
            dragStartY = -1.0;
        } else if ("scroll".equals(type)) {
            Double dyObj = call.getDouble("deltaY", 0.0);
            Double dxObj = call.getDouble("deltaX", 0.0);
            double dy = dyObj != null && !dyObj.isNaN() ? dyObj : 0.0;
            double dx = dxObj != null && !dxObj.isNaN() ? dxObj : 0.0;
            double swipeY = Math.max(0.15, Math.min(0.85, y - Math.max(-0.32, Math.min(0.32, dy / 1000.0))));
            double swipeX = Math.max(0.15, Math.min(0.85, x - Math.max(-0.32, Math.min(0.32, dx / 1000.0))));
            ok = service.performSwipe(x, y, swipeX, swipeY, 180L);
        } else if ("android_nav".equals(type)) {
            String action = call.getString("action", "");
            ok = service.performGlobalNav(action);
        } else if ("text".equals(type)) {
            String text = call.getString("text", "");
            ok = service.injectTextOrKey(text, null);
        } else if ("key".equals(type)) {
            String key = call.getString("key", "");
            ok = service.injectTextOrKey(null, key);
        } else if ("move".equals(type)) {
            ok = true;
        }

        JSObject ret = new JSObject();
        ret.put("ok", ok);
        ret.put("systemWide", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAccessibilityPermission(PluginCall call) {
        boolean enabled = GlassDeskAccessibilityService.isConnected();
        boolean openedSettings = false;
        if (!enabled) {
            try {
                Intent intent = new Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                openedSettings = true;
            } catch (Exception ignored) {
                openedSettings = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("enabled", enabled);
        ret.put("openedSettings", openedSettings);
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
