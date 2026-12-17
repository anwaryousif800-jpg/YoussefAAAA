package com.glassdesk.remote;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.graphics.Path;
import android.os.Build;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

/**
 * System-wide Android AccessibilityService for full AnyDesk-style touch, drag,
 * scroll, global navigation, and text input across all installed Android apps.
 */
public class GlassDeskAccessibilityService extends AccessibilityService {

    private static volatile GlassDeskAccessibilityService instance;

    public static GlassDeskAccessibilityService getInstance() {
        return instance;
    }

    public static boolean isConnected() {
        return instance != null;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Events handled on-demand during remote control injection
    }

    @Override
    public void onInterrupt() {
        // No persistent background queue to interrupt
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        if (instance == this) {
            instance = null;
        }
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        if (instance == this) {
            instance = null;
        }
        super.onDestroy();
    }

    private float[] toScreenCoords(double normX, double normY) {
        DisplayMetrics metrics = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null && wm.getDefaultDisplay() != null) {
            wm.getDefaultDisplay().getRealMetrics(metrics);
        } else {
            metrics = getResources().getDisplayMetrics();
        }
        float w = Math.max(1.0f, (float) metrics.widthPixels);
        float h = Math.max(1.0f, (float) metrics.heightPixels);
        float cx = (float) Math.max(0.0, Math.min(1.0, normX));
        float cy = (float) Math.max(0.0, Math.min(1.0, normY));
        return new float[]{
                Math.max(1.0f, Math.min(w - 1.0f, cx * w)),
                Math.max(1.0f, Math.min(h - 1.0f, cy * h))
        };
    }

    public boolean performTap(double normX, double normY, boolean isDoubleTap) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        float[] pt = toScreenCoords(normX, normY);
        GestureDescription.Builder builder = new GestureDescription.Builder();

        Path p1 = new Path();
        p1.moveTo(pt[0], pt[1]);
        builder.addStroke(new GestureDescription.StrokeDescription(p1, 0L, 45L));

        if (isDoubleTap) {
            Path p2 = new Path();
            p2.moveTo(pt[0], pt[1]);
            builder.addStroke(new GestureDescription.StrokeDescription(p2, 110L, 45L));
        }

        return dispatchGesture(builder.build(), null, null);
    }

    public boolean performLongPress(double normX, double normY) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        float[] pt = toScreenCoords(normX, normY);
        Path p = new Path();
        p.moveTo(pt[0], pt[1]);
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(p, 0L, 600L))
                .build();
        return dispatchGesture(gesture, null, null);
    }

    public boolean performSwipe(double x1, double y1, double x2, double y2, long durationMs) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        float[] start = toScreenCoords(x1, y1);
        float[] end = toScreenCoords(x2, y2);
        if (Math.hypot(end[0] - start[0], end[1] - start[1]) < 4.0) {
            return performTap(x2, y2, false);
        }
        Path p = new Path();
        p.moveTo(start[0], start[1]);
        p.lineTo(end[0], end[1]);
        long dur = Math.max(80L, Math.min(1200L, durationMs));
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(p, 0L, dur))
                .build();
        return dispatchGesture(gesture, null, null);
    }

    public boolean performGlobalNav(String action) {
        if (action == null) return false;
        switch (action) {
            case "back":
                return performGlobalAction(GLOBAL_ACTION_BACK);
            case "home":
                return performGlobalAction(GLOBAL_ACTION_HOME);
            case "recents":
                return performGlobalAction(GLOBAL_ACTION_RECENTS);
            case "notifications":
                return performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS);
            default:
                return false;
        }
    }

    public boolean injectTextOrKey(String text, String key) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;
        AccessibilityNodeInfo target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (target == null || !target.isEditable()) {
            return false;
        }
        try {
            if ("Enter".equals(key) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
            }

            CharSequence existingSeq = target.getText();
            String existing = existingSeq != null ? existingSeq.toString() : "";

            // Avoid duplicating hint placeholder if node reports hint as text
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && target.isShowingHintText()) {
                existing = "";
            }

            String nextText = existing;
            if ("Backspace".equals(key)) {
                nextText = existing.isEmpty() ? "" : existing.substring(0, existing.length() - 1);
            } else if (text != null && !text.isEmpty()) {
                nextText = existing + text;
            } else if (key != null && key.length() == 1) {
                nextText = existing + key;
            } else {
                return false;
            }

            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, nextText);
            return target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        } finally {
            target.recycle();
        }
    }
}
