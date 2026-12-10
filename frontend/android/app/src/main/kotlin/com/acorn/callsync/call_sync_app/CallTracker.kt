package com.acorn.callsync.call_sync_app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.telephony.TelephonyManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * Follows every call, even when the app is closed (PHONE_STATE is a protected system
 * broadcast, so only Android can send it).
 *
 *  - ringing / off-hook: shows the floating "Recording" badge over the phone's call screen
 *  - idle: every answered call becomes a pending import; the Flutter side then picks up
 *    the file the phone's call recorder saved (RecordingFinder) and encrypts it.
 *    When Android did not deliver these events (app stopped by the phone), the sweep in
 *    RecordingFinder still picks up new recorder files the next time the app runs.
 */
class CallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return
        val state = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
        // Only filled in when READ_CALL_LOG is granted (Android then sends the broadcast twice).
        @Suppress("DEPRECATION")
        val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)
        CallTracker.onState(context.applicationContext, state, CallStore.cleanNumber(number))
    }
}

internal object CallTracker {
    /** Diagnostics only: never logs numbers, paths or audio. */
    const val TAG = "CallSync"

    fun onState(ctx: Context, state: String, number: String?) {
        // Signed out: the app does nothing on calls (no button, no pop-up, nothing kept).
        if (!CallStore.signedIn(ctx)) {
            CallOverlay.hide(ctx)
            CallNotice.callEnded(ctx)
            if (CallStore.current(ctx) != null) CallStore.clearCurrent(ctx)
            return
        }
        val now = System.currentTimeMillis()
        val cur = CallStore.current(ctx)
        // Repeated "idle" (the service and the broadcast both report it, and the service
        // reports the current state when it starts): nothing to do.
        if (state == TelephonyManager.EXTRA_STATE_IDLE && cur == null) return
        CallStore.note(
            ctx,
            "call $state tracked=${cur != null} answered=${cur?.answered} record=${cur?.keep} " +
                "number=${number != null} button=${Settings.canDrawOverlays(ctx)}",
        )
        when (state) {
            TelephonyManager.EXTRA_STATE_RINGING -> {
                if (cur == null) {
                    // Every call the phone records is kept (the agency wants all calls).
                    CallStore.begin(ctx, CallStore.Current("incoming", number, now, keep = true, answered = false))
                } else if (cur.number == null && number != null) {
                    CallStore.save(ctx, cur.copy(number = number))
                }
                CallOverlay.show(ctx)
                CallNotice.inCall(ctx)
            }
            TelephonyManager.EXTRA_STATE_OFFHOOK -> {
                if (cur == null) {
                    // Outgoing call (from the in-app dialer or the phone's own).
                    val expected = CallStore.takeExpectedOutgoing(ctx)
                    CallStore.begin(
                        ctx,
                        CallStore.Current("outgoing", expected ?: number, now, keep = true, answered = true),
                    )
                } else if (!cur.answered) {
                    CallStore.save(ctx, cur.copy(answered = true, startedAt = now, number = cur.number ?: number))
                } else if (cur.number == null && number != null) {
                    CallStore.save(ctx, cur.copy(number = number))
                }
                CallOverlay.show(ctx)
                CallNotice.inCall(ctx)
            }
            TelephonyManager.EXTRA_STATE_IDLE -> {
                CallOverlay.hide(ctx)
                CallNotice.callEnded(ctx)
                if (cur == null) return
                CallStore.clearCurrent(ctx)
                if (!cur.answered || !cur.keep) {
                    CallStore.note(ctx, "call ended, NOT kept (answered=${cur.answered} record pressed=${cur.keep})")
                    return
                }
                CallStore.addPending(ctx, cur, endedAt = now)
                CallStore.note(ctx, "call kept: looking for the recorder file (waiting=${CallStore.pending(ctx).length()})")
                CallNotice.followRecording(ctx, cur.startedAt, now)
                // Bring the app up so it imports and uploads the recording straight away.
                // Allowed from the background because the user granted "display over other apps".
                if (!MainActivity.visible && Settings.canDrawOverlays(ctx)) {
                    runCatching {
                        ctx.startActivity(
                            Intent(ctx, MainActivity::class.java)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                        )
                    }
                }
            }
        }
    }

    /** Record pressed (floating button or in-app screen). */
    fun keep(ctx: Context) {
        val cur = CallStore.current(ctx) ?: return
        if (!cur.keep) CallStore.save(ctx, cur.copy(keep = true))
        CallStore.note(ctx, "Record pressed")
        CallOverlay.refresh(ctx)
    }
}

/** Call state shared by the receiver, the overlay and the Flutter bridge (app-private, never backed up). */
internal object CallStore {
    private const val PREFS = "callsync_calls"
    private const val PENDING_MAX = 50
    private const val EXPECT_WINDOW_MS = 60_000L
    private const val EVENTS_MAX = 40
    private const val STALE_CALL_MS = 4 * 3_600_000L
    private const val IMPORTED_MAX = 500

    data class Current(
        val direction: String,
        val number: String?,
        val startedAt: Long,
        val keep: Boolean,
        val answered: Boolean,
    )

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun cleanNumber(raw: String?): String? {
        val n = raw?.filter { it.isDigit() || it == '+' } ?: return null
        return n.takeIf { Regex("^\\+?[0-9]{3,20}$").matches(it) }
    }

    fun current(c: Context): Current? {
        val p = prefs(c)
        if (!p.contains("cur_start")) return null
        // A call whose end Android never reported (app stopped mid-call) must not block
        // later calls or the recorder-file sweep forever.
        if (System.currentTimeMillis() - p.getLong("cur_start", 0) > STALE_CALL_MS) {
            clearCurrent(c)
            return null
        }
        return Current(
            direction = p.getString("cur_dir", "incoming") ?: "incoming",
            number = p.getString("cur_number", null),
            startedAt = p.getLong("cur_start", 0),
            keep = p.getBoolean("cur_keep", false),
            answered = p.getBoolean("cur_answered", false),
        )
    }

    fun begin(c: Context, cur: Current) = save(c, cur)

    /**
     * Whether someone is signed in to the app (set by the Flutter side). Missing = true, so an
     * update keeps following calls until the app next opens and reports its real state.
     */
    fun signedIn(c: Context): Boolean = prefs(c).getBoolean("signed_in", true)

    /**
     * Sign-out forgets the current and waiting calls. Signing in again starts automatic
     * import from that moment: calls made while signed out are never uploaded by themselves.
     */
    fun setSignedIn(c: Context, on: Boolean) {
        val p = prefs(c)
        val was = p.getBoolean("signed_in", true) && p.contains("signed_in")
        val e = p.edit().putBoolean("signed_in", on)
        if (!on) {
            e.remove("cur_dir").remove("cur_number").remove("cur_start")
                .remove("cur_keep").remove("cur_answered").putString("pending", "[]")
        } else if (!was && p.contains("signed_in")) {
            e.putLong("auto_since", System.currentTimeMillis() / 1000)
        }
        e.commit()
    }

    // commit(), not apply(): the receiver's process may be stopped right after onReceive.
    fun save(c: Context, cur: Current) {
        prefs(c).edit()
            .putString("cur_dir", cur.direction)
            .putString("cur_number", cur.number)
            .putLong("cur_start", cur.startedAt)
            .putBoolean("cur_keep", cur.keep)
            .putBoolean("cur_answered", cur.answered)
            .commit()
    }

    fun clearCurrent(c: Context) {
        prefs(c).edit()
            .remove("cur_dir").remove("cur_number").remove("cur_start")
            .remove("cur_keep").remove("cur_answered")
            .commit()
    }

    fun expectOutgoing(c: Context, number: String) {
        prefs(c).edit().putString("expect_number", number).putLong("expect_at", System.currentTimeMillis()).commit()
    }

    fun takeExpectedOutgoing(c: Context): String? {
        val p = prefs(c)
        val n = p.getString("expect_number", null)
        val fresh = System.currentTimeMillis() - p.getLong("expect_at", 0) < EXPECT_WINDOW_MS
        p.edit().remove("expect_number").remove("expect_at").commit()
        return if (fresh) n else null
    }

    /**
     * The pending list is changed from the main thread (call ended) and the finder's worker
     * thread at the same moment; every read-modify-write holds this lock so no call is lost.
     */
    private val pendingLock = Any()

    fun addPending(c: Context, cur: Current, endedAt: Long) = synchronized(pendingLock) {
        val list = pending(c)
        list.put(
            JSONObject()
                .put("direction", cur.direction)
                .put("number", cur.number ?: JSONObject.NULL)
                .put("start", cur.startedAt)
                .put("end", endedAt),
        )
        while (list.length() > PENDING_MAX) list.remove(0)
        setPending(c, list)
    }

    fun pending(c: Context): JSONArray =
        runCatching { JSONArray(prefs(c).getString("pending", "[]")) }.getOrElse { JSONArray() }

    private fun setPending(c: Context, list: JSONArray) {
        prefs(c).edit().putString("pending", list.toString()).commit()
    }

    /** Removes the calls with these start times, keeping any call added meanwhile. */
    fun removePending(c: Context, starts: Set<Long>) = synchronized(pendingLock) {
        if (starts.isEmpty()) return@synchronized
        val now = pending(c)
        val keep = JSONArray()
        for (i in 0 until now.length()) {
            val e = now.getJSONObject(i)
            if (e.optLong("start") !in starts) keep.put(e)
        }
        setPending(c, keep)
    }

    /** Start times of kept calls whose recorder file was really found (last 20). */
    fun markFound(c: Context, start: Long) {
        val arr = runCatching { JSONArray(prefs(c).getString("found", "[]")) }.getOrElse { JSONArray() }
        arr.put(start)
        while (arr.length() > 20) arr.remove(0)
        prefs(c).edit().putString("found", arr.toString()).commit()
    }

    fun wasFound(c: Context, start: Long): Boolean {
        val arr = runCatching { JSONArray(prefs(c).getString("found", "[]")) }.getOrElse { JSONArray() }
        return (0 until arr.length()).any { arr.optLong(it) == start }
    }

    /**
     * Recent events for the in-app "Recording check" screen (newest last, max 40).
     * Diagnostics only: never numbers, paths or audio.
     */
    fun note(c: Context, msg: String) {
        Log.i(CallTracker.TAG, msg)
        val list = events(c)
        val t = java.text.SimpleDateFormat("dd/MM HH:mm:ss", java.util.Locale.US).format(java.util.Date())
        list.put("$t  $msg")
        while (list.length() > EVENTS_MAX) list.remove(0)
        prefs(c).edit().putString("events", list.toString()).commit()
    }

    fun events(c: Context): JSONArray =
        runCatching { JSONArray(prefs(c).getString("events", "[]")) }.getOrElse { JSONArray() }

    /** The last kept call whose recorder file has a type the server does not accept. */
    fun setUnsupported(c: Context, start: Long, mime: String) {
        prefs(c).edit().putLong("unsupported_start", start).putString("unsupported_mime", mime).commit()
    }

    fun unsupportedStart(c: Context): Long = prefs(c).getLong("unsupported_start", -1)

    fun unsupportedMime(c: Context): String? = prefs(c).getString("unsupported_mime", null)

    /** MediaStore ids already imported, so one file is never imported twice. */
    fun importedIds(c: Context): MutableList<Long> {
        val arr = runCatching { JSONArray(prefs(c).getString("imported", "[]")) }.getOrElse { JSONArray() }
        return MutableList(arr.length()) { arr.getLong(it) }
    }

    fun setImportedIds(c: Context, ids: List<Long>) {
        prefs(c).edit().putString("imported", JSONArray(ids.takeLast(IMPORTED_MAX)).toString()).commit()
    }

    /**
     * Unix seconds from which new recorder files are imported automatically: the first time
     * this runs (after install or update), so older recordings are only added by hand.
     */
    fun autoSince(c: Context): Long {
        val p = prefs(c)
        if (!p.contains("auto_since")) p.edit().putLong("auto_since", System.currentTimeMillis() / 1000).commit()
        return p.getLong("auto_since", 0)
    }
}
