package com.acorn.callsync.call_sync_app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager

/**
 * Keeps the app following calls while the user is in other apps or the app is closed.
 *
 * Phones like Infinix/Tecno stop background apps, and then Android no longer delivers
 * the PHONE_STATE broadcast to CallReceiver, so calls are missed. A foreground service
 * (with a quiet, permanent notification) is not stopped, and it listens to call state
 * itself. CallTracker ignores the duplicate events when both see the same call.
 */
class CallService : Service() {
    private var callback: Any? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        runCatching { goForeground() }.onFailure {
            CallStore.note(applicationContext, "background service could not start: ${it.javaClass.simpleName}")
            stopSelf()
            return START_NOT_STICKY
        }
        listen()
        return START_STICKY
    }

    private fun goForeground() {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Call Recorder active", NotificationManager.IMPORTANCE_MIN)
                    .apply { setShowBadge(false) },
            )
        }
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val n = builder
            .setSmallIcon(android.R.drawable.ic_menu_call)
            .setContentTitle("Call Recorder is following your calls")
            .setContentText("Calls your phone records are uploaded automatically.")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, n)
        }
    }

    private fun listen() {
        if (callback != null) return
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return
        val tm = getSystemService(TelephonyManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                override fun onCallStateChanged(state: Int) = onState(state)
            }
            tm.registerTelephonyCallback(mainExecutor, cb)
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

    private fun onState(state: Int) {
        val s = when (state) {
            TelephonyManager.CALL_STATE_RINGING -> TelephonyManager.EXTRA_STATE_RINGING
            TelephonyManager.CALL_STATE_OFFHOOK -> TelephonyManager.EXTRA_STATE_OFFHOOK
            else -> TelephonyManager.EXTRA_STATE_IDLE
        }
        // The number comes from CallReceiver or the call log; this listener has none.
        CallTracker.onState(applicationContext, s, null)
    }

    override fun onDestroy() {
        val tm = getSystemService(TelephonyManager::class.java)
        val cb = callback
        // SDK check first: TelephonyCallback does not exist before Android 12.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && cb is TelephonyCallback) {
            tm?.unregisterTelephonyCallback(cb)
        } else if (cb is PhoneStateListener) {
            @Suppress("DEPRECATION")
            tm?.listen(cb, PhoneStateListener.LISTEN_NONE)
        }
        callback = null
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "call_recorder_active"
        private const val NOTIFICATION_ID = 7001
        private const val PREFS = "callsync_service"

        /** Starts the service (from the visible app); it also restarts after a reboot. */
        fun start(ctx: Context) {
            if (!CallStore.signedIn(ctx)) return
            if (ctx.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("on", true).apply()
            runCatching {
                val i = Intent(ctx, CallService::class.java)
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
            }.onFailure { CallStore.note(ctx, "background service not started: ${it.javaClass.simpleName}") }
        }

        fun wasOn(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("on", false)

        /** Signed out: stop following calls and remove the permanent notification. */
        fun stop(ctx: Context) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("on", false).apply()
            runCatching { ctx.stopService(Intent(ctx, CallService::class.java)) }
        }
    }
}

/** Restarts CallService after the phone reboots (or the app is updated). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (CallService.wasOn(context) && CallStore.signedIn(context)) CallService.start(context.applicationContext)
    }
}
