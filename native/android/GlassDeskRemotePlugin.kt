package com.glassdesk.remote

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.media.projection.MediaProjectionManager
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.accessibility.AccessibilityEvent
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Native Android Capacitor Plugin for GlassDesk:
 * 1. Requests MediaProjection screen capture permission so WebView WebRTC can stream the full Android screen.
 * 2. Bridges incoming WebRTC control events (tap, drag, back, home, recents) to GlassDeskAccessibilityService.
 */
@CapacitorPlugin(name = "GlassDeskRemote")
class GlassDeskRemotePlugin : Plugin() {

    @PluginMethod
    fun startScreenCapture(call: PluginCall) {
        val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val intent = manager.createScreenCaptureIntent()
        startActivityForResult(call, intent, "handleMediaProjectionResult")
    }

    @ActivityCallback
    private fun handleMediaProjectionResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val granted = result.resultCode == Activity.RESULT_OK && result.data != null
        val ret = JSObject()
        ret.put("granted", granted)
        call.resolve(ret)
    }

    @PluginMethod
    fun requestAccessibilityPermission(call: PluginCall) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        val ret = JSObject()
        ret.put("enabled", GlassDeskAccessibilityService.instance != null)
        call.resolve(ret)
    }

    @PluginMethod
    fun injectEvent(call: PluginCall) {
        val service = GlassDeskAccessibilityService.instance
        val ret = JSObject()
        if (service == null) {
            ret.put("ok", false)
            call.resolve(ret)
            return
        }

        val type = call.getString("type") ?: ""
        when (type) {
            "click" -> {
                val nx = call.getDouble("x", 0.5) ?: 0.5
                val ny = call.getDouble("y", 0.5) ?: 0.5
                service.performNormalizedTap(nx.toFloat(), ny.toFloat())
                ret.put("ok", true)
            }
            "android_nav" -> {
                when (call.getString("action")) {
                    "back" -> service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
                    "home" -> service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
                    "recents" -> service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_RECENTS)
                }
                ret.put("ok", true)
            }
            else -> ret.put("ok", false)
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun showUpdateNotification(call: PluginCall) {
        val title = call.getString("title") ?: "تحديث جديد لـ GlassDesk"
        val body = call.getString("body") ?: "اضغط لتحميل التحديث بدون حذف بياناتك."
        val downloadUrl = call.getString("downloadUrl") ?: ""
        val ret = JSObject()
        try {
            val channelId = "glassdesk_updates"
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                val channel = android.app.NotificationChannel(
                    channelId,
                    "تحديثات التطبيق",
                    android.app.NotificationManager.IMPORTANCE_HIGH
                )
                manager.createNotificationChannel(channel)
            }

            val openIntent = if (downloadUrl.startsWith("https://")) {
                Intent(Intent.ACTION_VIEW, android.net.Uri.parse(downloadUrl))
            } else {
                context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
            }
            val pendingIntent = android.app.PendingIntent.getActivity(
                context,
                9001,
                openIntent,
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
            )

            val notification = androidx.core.app.NotificationCompat.Builder(context, channelId)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pendingIntent)
                .build()

            manager.notify(9001, notification)
            ret.put("ok", true)
        } catch (_: Exception) {
            ret.put("ok", false)
        }
        call.resolve(ret)
    }
}

class GlassDeskAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: GlassDeskAccessibilityService? = null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}

    override fun onInterrupt() {}

    override fun onDestroy() {
        super.onDestroy()
        instance = null
    }

    fun performNormalizedTap(nx: Float, ny: Float) {
        val metrics: DisplayMetrics = resources.displayMetrics
        val x = (nx.coerceIn(0f, 1f)) * metrics.widthPixels
        val y = (ny.coerceIn(0f, 1f)) * metrics.heightPixels
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 50)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        dispatchGesture(gesture, null, null)
    }
}
