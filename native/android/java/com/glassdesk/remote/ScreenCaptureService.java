package com.glassdesk.remote;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import androidx.core.app.NotificationCompat;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * Android 10-15 compliant Foreground Service (mediaProjection type) for live screen sharing.
 * Captures the Android screen via MediaProjection + VirtualDisplay + ImageReader and streams
 * throttled JPEG frames into GlassDeskRemotePlugin for WebRTC canvas broadcasting.
 */
public class ScreenCaptureService extends Service {

    public static final String ACTION_START = "com.glassdesk.remote.ACTION_START_SCREEN_CAPTURE";
    public static final String ACTION_STOP = "com.glassdesk.remote.ACTION_STOP_SCREEN_CAPTURE";
    public static final String EXTRA_RESULT_CODE = "extra_result_code";
    public static final String EXTRA_RESULT_DATA = "extra_result_data";

    private static final String CHANNEL_ID = "glassdesk_screen_capture_channel";
    private static final int NOTIFICATION_ID = 9055;
    private static final long MIN_FRAME_INTERVAL_MS = 85L; // ~12 FPS smooth low-latency stream

    public interface FrameCallback {
        void onFrame(String base64Jpeg, int width, int height);
        void onStopped();
    }

    private static volatile FrameCallback activeCallback;

    public static void setFrameCallback(FrameCallback callback) {
        activeCallback = callback;
    }

    private MediaProjection mediaProjection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private long lastFrameTimeMs = 0L;
    private int captureWidth = 720;
    private int captureHeight = 1280;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopProjectionAndSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(intent.getAction())) {
            startForegroundNotification();

            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
            Intent resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);
            if (resultCode != Activity.RESULT_OK || resultData == null) {
                stopProjectionAndSelf();
                return START_NOT_STICKY;
            }

            startProjection(resultCode, resultData);
        }

        return START_NOT_STICKY;
    }

    private void startForegroundNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "مشاركة شاشة GlassDesk",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("يعمل أثناء بث شاشة جهازك عبر GlassDesk فقط");
            nm.createNotificationChannel(channel);
        }

        int iconResId = getResources().getIdentifier(
                "ic_stat_glassdesk_update",
                "drawable",
                getPackageName()
        );
        if (iconResId == 0) {
            iconResId = android.R.drawable.ic_menu_share;
        }

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(iconResId)
                .setContentTitle("GlassDesk يبث شاشتك الآن")
                .setContentText("مشاركة الشاشة نشطة — يمكنك إيقافها من داخل التطبيق في أي وقت.")
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void startProjection(int resultCode, Intent resultData) {
        releaseResourcesOnly();

        MediaProjectionManager mpm =
                (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mpm == null) {
            stopProjectionAndSelf();
            return;
        }

        try {
            mediaProjection = mpm.getMediaProjection(resultCode, resultData);
        } catch (Exception e) {
            stopProjectionAndSelf();
            return;
        }

        if (mediaProjection == null) {
            stopProjectionAndSelf();
            return;
        }

        DisplayMetrics metrics = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null && wm.getDefaultDisplay() != null) {
            wm.getDefaultDisplay().getRealMetrics(metrics);
        } else {
            metrics = getResources().getDisplayMetrics();
        }

        int rawW = Math.max(360, metrics.widthPixels);
        int rawH = Math.max(640, metrics.heightPixels);
        float scale = Math.min(1.0f, 720.0f / (float) Math.min(rawW, rawH));
        captureWidth = Math.max(360, ((int) (rawW * scale)) & ~1);
        captureHeight = Math.max(480, ((int) (rawH * scale)) & ~1);
        int densityDpi = Math.max(120, metrics.densityDpi);

        captureThread = new HandlerThread("GlassDeskScreenCapture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());

        mediaProjection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                stopProjectionAndSelf();
            }
        }, captureHandler);

        imageReader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
        imageReader.setOnImageAvailableListener(reader -> {
            Image image = null;
            try {
                image = reader.acquireLatestImage();
                if (image == null) return;

                long now = System.currentTimeMillis();
                if (now - lastFrameTimeMs < MIN_FRAME_INTERVAL_MS) {
                    return;
                }
                lastFrameTimeMs = now;

                Image.Plane[] planes = image.getPlanes();
                if (planes == null || planes.length == 0) return;

                ByteBuffer buffer = planes[0].getBuffer();
                int pixelStride = planes[0].getPixelStride();
                int rowStride = planes[0].getRowStride();
                int rowPadding = rowStride - pixelStride * captureWidth;

                Bitmap fullBitmap = Bitmap.createBitmap(
                        captureWidth + rowPadding / pixelStride,
                        captureHeight,
                        Bitmap.Config.ARGB_8888
                );
                fullBitmap.copyPixelsFromBuffer(buffer);

                Bitmap cropped = Bitmap.createBitmap(fullBitmap, 0, 0, captureWidth, captureHeight);
                if (cropped != fullBitmap) {
                    fullBitmap.recycle();
                }

                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                cropped.compress(Bitmap.CompressFormat.JPEG, 55, baos);
                cropped.recycle();

                String base64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                FrameCallback cb = activeCallback;
                if (cb != null) {
                    cb.onFrame(base64, captureWidth, captureHeight);
                }
            } catch (Throwable ignored) {
                // Skip transient frame error
            } finally {
                if (image != null) {
                    image.close();
                }
            }
        }, captureHandler);

        virtualDisplay = mediaProjection.createVirtualDisplay(
                "GlassDeskScreenShare",
                captureWidth,
                captureHeight,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
        );
    }

    private void releaseResourcesOnly() {
        if (virtualDisplay != null) {
            try {
                virtualDisplay.release();
            } catch (Exception ignored) {
                // ignore
            }
            virtualDisplay = null;
        }
        if (imageReader != null) {
            try {
                imageReader.close();
            } catch (Exception ignored) {
                // ignore
            }
            imageReader = null;
        }
        if (mediaProjection != null) {
            try {
                mediaProjection.stop();
            } catch (Exception ignored) {
                // ignore
            }
            mediaProjection = null;
        }
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
            captureHandler = null;
        }
    }

    private void stopProjectionAndSelf() {
        releaseResourcesOnly();
        FrameCallback cb = activeCallback;
        if (cb != null) {
            cb.onStopped();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        releaseResourcesOnly();
        super.onDestroy();
    }
}
