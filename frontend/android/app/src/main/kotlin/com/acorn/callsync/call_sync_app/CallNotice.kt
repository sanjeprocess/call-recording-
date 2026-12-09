package com.acorn.callsync.call_sync_app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Pop-up notifications around a call, so the user always sees what happens (also when
 * "Display over other apps" is off or the call screen hides the floating button):
 *
 *  - during the call: "Recording this call"
 *  - after the call:  "Call recording saved", or "No recording found" with the fix
 *    (the phone's own auto call recording is off), checked a few times as the recorder
 *    may still be writing the file.
 *
 * Never shows the number (lock screen) or anything about the audio.
 */
internal object CallNotice {
    private const val CHANNEL = "call_status"
    private const val IN_CALL_ID = 7002
    private const val AFTER_CALL_ID = 7003

    /** Seconds after the call ends at which we look for the recorder's file. */
    private val CHECKS_S = longArrayOf(8, 25, 60, 120, 200)

    private val main = Handler(Looper.getMainLooper())

    private fun canNotify(ctx: Context) =
        Build.VERSION.SDK_INT < 33 ||
            ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun nm(ctx: Context): NotificationManager {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Call recording status", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Shows when a call is recorded and whether the recording was saved"
                    setSound(null, null)
                    enableVibration(false)
                },
            )
        }
        return nm
    }

    private fun build(ctx: Context, title: String, text: String, ongoing: Boolean): Notification {
        val open = PendingIntent.getActivity(
            ctx,
            1,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val b = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(ctx, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(ctx).setPriority(Notification.PRIORITY_HIGH)
        }
        return b.setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setOngoing(ongoing)
            .setAutoCancel(!ongoing)
            .setCategory(Notification.CATEGORY_STATUS)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .build()
    }

    private fun post(ctx: Context, id: Int, title: String, text: String, ongoing: Boolean) {
        if (!canNotify(ctx)) return
        runCatching { nm(ctx).notify(id, build(ctx, title, text, ongoing)) }
            .onFailure { CallStore.note(ctx, "notification failed: ${it.javaClass.simpleName}") }
    }

    /** Ringing or talking. */
    fun inCall(ctx: Context) {
        val app = ctx.applicationContext
        // A new call replaces the result of the previous one.
        runCatching { nm(app).cancel(AFTER_CALL_ID) }
        post(app, IN_CALL_ID, "● Recording this call", "Call Recorder saves and uploads it when the call ends.", ongoing = true)
    }

    fun callEnded(ctx: Context) {
        runCatching { nm(ctx.applicationContext).cancel(IN_CALL_ID) }
    }

    /** A kept call ended: follow its recorder file and tell the user how it went. */
    fun followRecording(ctx: Context, startMs: Long, endMs: Long) {
        val app = ctx.applicationContext
        post(app, AFTER_CALL_ID, "Call ended: checking for the recording…", "Looking for the file your phone's call recorder saved.", ongoing = false)
        check(app, startMs, endMs, 0, found = false)
    }

    private fun check(app: Context, startMs: Long, endMs: Long, step: Int, found: Boolean) {
        if (step >= CHECKS_S.size) {
            // Found but not imported yet: the "found" notice stays (tap opens the app).
            if (found) return
            CallStore.note(app, "no recorder file after ${CHECKS_S.last()} s: phone auto-record off?")
            post(
                app,
                AFTER_CALL_ID,
                "No recording found for the last call",
                "Turn on automatic call recording in your Phone app (Phone > Settings > Call recording > " +
                    "Record all calls). Then open Call Recorder > Recording check.",
                ongoing = false,
            )
            return
        }
        val delay = (CHECKS_S[step] - (if (step == 0) 0 else CHECKS_S[step - 1])) * 1000
        main.postDelayed({
            // A newer call started: its own notices take over.
            if (CallStore.current(app) != null) return@postDelayed
            val state = runCatching { RecordingFinder.state(app, startMs, endMs) }.getOrNull()
            when (state) {
                RecordingFinder.State.IMPORTED -> post(
                    app,
                    AFTER_CALL_ID,
                    "Call recording saved",
                    "It uploads automatically. Open Call Recorder to see it.",
                    ongoing = false,
                )
                RecordingFinder.State.ON_PHONE -> {
                    if (!found) {
                        post(
                            app,
                            AFTER_CALL_ID,
                            "Call recording found",
                            "Tap to open Call Recorder; it saves and uploads the recording.",
                            ongoing = false,
                        )
                    }
                    check(app, startMs, endMs, step + 1, found = true)
                }
                RecordingFinder.State.UNSUPPORTED -> post(
                    app,
                    AFTER_CALL_ID,
                    "Recording can't be uploaded",
                    "Your phone saves call recordings as ${CallStore.unsupportedMime(app) ?: "an unknown type"}, " +
                        "which the server does not accept. Please tell your administrator.",
                    ongoing = false,
                )
                else -> check(app, startMs, endMs, step + 1, found)
            }
        }, delay)
    }
}
