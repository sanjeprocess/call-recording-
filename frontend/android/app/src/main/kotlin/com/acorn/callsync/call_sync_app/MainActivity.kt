package com.acorn.callsync.call_sync_app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

/**
 * Native side of AndroidNativePlatform (lib/platform_android/android_native_platform.dart).
 *
 *  callsync/native (methods): deviceModel, placeCall, keepRecording, hasPermissions,
 *                             requestPermissions, collectRecordings
 *  callsync/calls  (events):  {phase: ringing|active|ended, direction, number?, at}
 *
 * Android 10+ does not let ordinary apps capture call audio. The phone's own call recorder
 * records the call (its auto-record setting must be on). CallReceiver + CallOverlay show a
 * floating Record button over the call screen, even when this app is closed, and
 * RecordingFinder picks up the recorder's file for every call that was kept.
 */
class MainActivity : FlutterActivity() {
    private val permissions = arrayOf(
        Manifest.permission.CALL_PHONE,
        Manifest.permission.READ_PHONE_STATE,
        // The customer's number for incoming calls.
        Manifest.permission.READ_CALL_LOG,
        // The audio files the phone's call recorder saves.
        if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE,
    )
    /** Asked together with [permissions] but not required (the service runs without it). */
    private val optional = if (Build.VERSION.SDK_INT >= 33) arrayOf(Manifest.permission.POST_NOTIFICATIONS) else emptyArray()
    private var pendingPermissionResult: MethodChannel.Result? = null
    private var awaitingOverlaySettings = false
    private var awaitingBatterySettings = false
    private val worker = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var calls: CallStateWatcher? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Call details on screen: keep them out of screenshots and the app switcher.
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger

        MethodChannel(messenger, "callsync/native").setMethodCallHandler { call, result ->
            when (call.method) {
                "deviceModel" -> result.success("${Build.MANUFACTURER} ${Build.MODEL}".trim())
                "placeCall" -> {
                    val number = call.argument<String>("number")
                    if (number == null || !Regex("^\\+?[0-9]{3,20}$").matches(number)) {
                        result.error("BAD_NUMBER", "invalid number", null)
                    } else {
                        placeCall(number)
                        result.success(null)
                    }
                }
                // Incoming call: the user pressed Record. The recorder-folder watcher keeps
                // recordings of incoming calls only when this was set.
                "keepRecording" -> {
                    CallTracker.keep(applicationContext)
                    result.success(null)
                }
                "hasPermissions" -> result.success(hasAll())
                "requestPermissions" -> {
                    if (hasAll()) {
                        result.success(true)
                    } else {
                        pendingPermissionResult?.success(hasAll())
                        pendingPermissionResult = result
                        if (hasRuntime()) askOverlay() else requestPermissions(permissions + optional, REQUEST_CODE)
                    }
                }
                "collectRecordings" -> worker.execute {
                    val found = runCatching { RecordingFinder.collect(applicationContext) }.getOrElse { emptyList() }
                    main.post { result.success(found) }
                }
                "phoneRecordings" -> worker.execute {
                    val list = runCatching { RecordingFinder.recent(applicationContext) }.getOrElse { emptyList() }
                    main.post { result.success(list) }
                }
                "importPhoneRecording" -> {
                    val id = (call.argument<Number>("id"))?.toLong()
                    if (id == null) {
                        result.error("BAD_ID", "invalid id", null)
                    } else {
                        worker.execute {
                            val found = runCatching { RecordingFinder.importOne(applicationContext, id) }
                                .onFailure { CallStore.note(applicationContext, "add by hand failed: ${it.javaClass.simpleName}") }
                                .getOrNull()
                            main.post { result.success(found) }
                        }
                    }
                }
                "setSignedIn" -> {
                    val on = call.argument<Boolean>("on") == true
                    CallStore.setSignedIn(applicationContext, on)
                    if (on) {
                        CallService.start(applicationContext)
                    } else {
                        CallService.stop(applicationContext)
                        CallOverlay.hide(applicationContext)
                        CallNotice.callEnded(applicationContext)
                    }
                    result.success(null)
                }
                "recordingCheck" -> worker.execute {
                    val check = runCatching { RecordingFinder.check(applicationContext) }.getOrElse { emptyMap() }
                    main.post { result.success(check) }
                }
                else -> result.notImplemented()
            }
        }

        EventChannel(messenger, "callsync/calls").setStreamHandler(object : EventChannel.StreamHandler {
            override fun onListen(args: Any?, sink: EventChannel.EventSink) {
                calls = CallStateWatcher(this@MainActivity) { event -> runOnUiThread { sink.success(event) } }
                    .also { it.start() }
            }

            override fun onCancel(args: Any?) {
                calls?.stop()
                calls = null
            }
        })
    }

    private fun hasRuntime() = permissions.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun hasAll() = hasRuntime() && Settings.canDrawOverlays(this)

    /** "Display over other apps" is a settings page, not a dialog. Finishes in onResume. */
    private fun askOverlay() {
        if (Settings.canDrawOverlays(this)) {
            askBattery()
            return
        }
        awaitingOverlaySettings = true
        startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
    }

    /** "Allow the app to always run in the background?" (a system dialog). */
    @SuppressLint("BatteryLife")
    private fun askBattery() {
        if (ignoresBatteryLimits(this)) {
            finishPermissionRequest()
            return
        }
        awaitingBatterySettings = true
        runCatching {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        }.onFailure {
            awaitingBatterySettings = false
            finishPermissionRequest()
        }
    }

    private fun finishPermissionRequest() {
        pendingPermissionResult?.success(hasAll())
        pendingPermissionResult = null
        CallService.start(applicationContext)
    }

    override fun onResume() {
        super.onResume()
        visible = true
        when {
            awaitingOverlaySettings -> {
                awaitingOverlaySettings = false
                askBattery()
            }
            awaitingBatterySettings -> {
                awaitingBatterySettings = false
                finishPermissionRequest()
            }
            // Keep following calls in the background from now on (no-op when running).
            else -> {
                CallService.start(applicationContext)
                askNotificationsOnce()
            }
        }
    }

    /**
     * Installs that granted everything before the call pop-ups existed were never asked for
     * notifications (they are optional, so hasAll() ignores them). Ask once.
     */
    private fun askNotificationsOnce() {
        if (optional.isEmpty() || !hasRuntime()) return
        if (optional.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) return
        val p = getSharedPreferences("callsync_ui", Context.MODE_PRIVATE)
        if (p.getBoolean("asked_notifications", false)) return
        p.edit().putBoolean("asked_notifications", true).apply()
        requestPermissions(optional, NOTIFY_CODE)
    }

    override fun onPause() {
        visible = false
        super.onPause()
    }

    private fun placeCall(number: String) {
        calls?.expectOutgoing(number)
        CallStore.expectOutgoing(applicationContext, number)
        val uri = Uri.fromParts("tel", number, null)
        val canCall = checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
        // Without CALL_PHONE, open the dialer pre-filled and let the user press call.
        startActivity(Intent(if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL, uri))
    }

    override fun onRequestPermissionsResult(requestCode: Int, perms: Array<out String>, grants: IntArray) {
        super.onRequestPermissionsResult(requestCode, perms, grants)
        if (requestCode == REQUEST_CODE) {
            if (hasRuntime()) calls?.start()
            askOverlay()
        }
    }

    override fun onDestroy() {
        calls?.stop()
        worker.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val REQUEST_CODE = 4711
        private const val NOTIFY_CODE = 4712

        /** Whether the app is on screen (CallTracker opens it after a kept call otherwise). */
        @Volatile
        var visible = false

        fun ignoresBatteryLimits(ctx: Context): Boolean =
            ctx.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(ctx.packageName) == true
    }
}

/** Translates TelephonyManager call states into ringing / active / ended events. */
private class CallStateWatcher(
    private val activity: FlutterActivity,
    private val emit: (Map<String, Any?>) -> Unit,
) {
    private val tm = activity.getSystemService(TelephonyManager::class.java)
    private var callback: Any? = null
    private var lastState = TelephonyManager.CALL_STATE_IDLE
    private var direction = "outgoing"
    private var outgoingNumber: String? = null

    fun expectOutgoing(number: String) {
        outgoingNumber = number
    }

    fun start() {
        if (callback != null || tm == null) return
        if (activity.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                override fun onCallStateChanged(state: Int) = onState(state)
            }
            tm.registerTelephonyCallback(activity.mainExecutor, cb)
            callback = cb
        } else {
            @Suppress("DEPRECATION")
            val listener = object : PhoneStateListener() {
                @Deprecated("Deprecated in Java")
                override fun onCallStateChanged(state: Int, phoneNumber: String?) = onState(state)
            }
            @Suppress("DEPRECATION")
            tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
            callback = listener
        }
    }

    fun stop() {
        val cb = callback ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && cb is TelephonyCallback) {
            tm?.unregisterTelephonyCallback(cb)
        } else if (cb is PhoneStateListener) {
            @Suppress("DEPRECATION")
            tm?.listen(cb, PhoneStateListener.LISTEN_NONE)
        }
        callback = null
    }

    private fun onState(state: Int) {
        val phase = when (state) {
            TelephonyManager.CALL_STATE_RINGING -> { direction = "incoming"; "ringing" }
            TelephonyManager.CALL_STATE_OFFHOOK -> {
                if (lastState == TelephonyManager.CALL_STATE_IDLE) direction = "outgoing"
                "active"
            }
            else -> if (lastState == TelephonyManager.CALL_STATE_IDLE) null else "ended"
        }
        lastState = state
        if (phase == null) return
        emit(
            mapOf(
                "phase" to phase,
                "direction" to direction,
                // Incoming: known when READ_CALL_LOG is granted (CallReceiver stores it).
                "number" to if (direction == "outgoing") outgoingNumber else CallStore.current(activity)?.number,
                "at" to System.currentTimeMillis(),
            ),
        )
        if (phase == "ended") outgoingNumber = null
    }
}
