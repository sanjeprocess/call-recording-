package com.acorn.callsync.call_sync_app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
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
 *  callsync/native (methods): deviceModel, placeCall, hasPermissions, requestPermissions
 *  callsync/calls  (events):  {phase: ringing|active|ended, direction, number?, at}
 *
 * Android 10+ does not let ordinary apps capture call audio. Calls are placed through the
 * phone's own dialer, which records them when its auto-record setting is on; the
 * recorder-folder watcher (PLAN phase 5) then picks up the file.
 */
class MainActivity : FlutterActivity() {
    private val permissions = arrayOf(Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE)
    private var pendingPermissionResult: MethodChannel.Result? = null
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
                    calls?.keepCurrentCall()
                    result.success(null)
                }
                "hasPermissions" -> result.success(hasAll())
                "requestPermissions" -> {
                    if (hasAll()) {
                        result.success(true)
                    } else {
                        pendingPermissionResult = result
                        requestPermissions(permissions, REQUEST_CODE)
                    }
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

    private fun hasAll() = permissions.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun placeCall(number: String) {
        calls?.expectOutgoing(number)
        val uri = Uri.fromParts("tel", number, null)
        val canCall = checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
        // Without CALL_PHONE, open the dialer pre-filled and let the user press call.
        startActivity(Intent(if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL, uri))
    }

    override fun onRequestPermissionsResult(requestCode: Int, perms: Array<out String>, grants: IntArray) {
        super.onRequestPermissionsResult(requestCode, perms, grants)
        if (requestCode == REQUEST_CODE) {
            pendingPermissionResult?.success(hasAll())
            pendingPermissionResult = null
            if (hasAll()) calls?.start()
        }
    }

    override fun onDestroy() {
        calls?.stop()
        super.onDestroy()
    }

    companion object {
        private const val REQUEST_CODE = 4711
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

    /** Record was pressed during the current incoming call. */
    private var keep = false

    fun keepCurrentCall() {
        keep = true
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
                // The other party's number is only known for calls placed from this app.
                "number" to if (direction == "outgoing") outgoingNumber else null,
                "at" to System.currentTimeMillis(),
                // Outgoing calls are always kept; incoming ones only after Record.
                "keep" to (direction == "outgoing" || keep),
            ),
        )
        if (phase == "ended") {
            outgoingNumber = null
            keep = false
        }
    }
}
