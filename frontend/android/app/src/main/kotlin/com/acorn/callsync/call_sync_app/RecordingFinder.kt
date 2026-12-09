package com.acorn.callsync.call_sync_app

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.media.AudioManager
import android.os.Build
import android.provider.CallLog
import android.provider.MediaStore
import android.provider.Settings
import org.json.JSONArray
import java.io.File
import java.util.UUID
import kotlin.math.abs

/**
 * Finds the audio files the phone's own call recorder saves and copies one into the app's
 * private cache, where the Flutter side encrypts it and deletes the copy. Runs on a
 * background thread.
 *
 *  - collect: automatically, for every kept call (pending in CallStore).
 *  - recent / import: the "Add from phone recordings" screen, where the user picks
 *    recordings by hand (e.g. calls where Record was not pressed).
 */
internal object RecordingFinder {
    /** The recorder may still be writing the file; keep looking this long after the call. */
    private const val GIVE_UP_MS = 15 * 60_000L
    private const val BEFORE_START_S = 15L
    private const val AFTER_END_S = 180L
    private const val RECENT_DAYS = 7L
    private const val RECENT_MAX = 50

    /** The sweep only looks this far back, and imports at most this many files per pass. */
    private const val SWEEP_MAX_AGE_S = 2 * 86_400L
    private const val SWEEP_MAX = 20

    /** The mime types the backend accepts (backend ALLOWED_MIME_TYPES, app kAllowedMimeTypes). */
    private val SUPPORTED = setOf("audio/mp4", "audio/m4a", "audio/amr", "audio/mpeg", "audio/aac", "audio/ogg")

    enum class State { IMPORTED, ON_PHONE, UNSUPPORTED, NONE }

    private class Match(
        val id: Long,
        val mime: String,
        val name: String,
        val relPath: String,
        val durationMs: Long,
        val addedS: Long,
    )

    private val baseCols: Array<String>
        get() = buildList {
            add(MediaStore.Audio.Media._ID)
            add(MediaStore.Audio.Media.DISPLAY_NAME)
            add(MediaStore.Audio.Media.MIME_TYPE)
            add(MediaStore.Audio.Media.DATE_ADDED)
            add(MediaStore.Audio.Media.DURATION)
            add(MediaStore.Audio.Media.RELATIVE_PATH)
            if (Build.VERSION.SDK_INT >= 31) add(MediaStore.Audio.Media.IS_RECORDING)
        }.toTypedArray()

    // ---------------------------------------------------------------- automatic

    fun collect(ctx: Context): List<Map<String, Any?>> {
        val out = collectPending(ctx).toMutableList()
        out.addAll(sweep(ctx))
        return out
    }

    /** Kept calls the receiver reported: the recorder file closest to each call. */
    private fun collectPending(ctx: Context): List<Map<String, Any?>> {
        val pending = CallStore.pending(ctx)
        if (pending.length() == 0) return emptyList()
        val imported = CallStore.importedIds(ctx)
        val done = mutableSetOf<Long>()
        val out = mutableListOf<Map<String, Any?>>()
        val now = System.currentTimeMillis()
        for (i in 0 until pending.length()) {
            val e = pending.getJSONObject(i)
            val start = e.getLong("start")
            val end = e.getLong("end")
            val match = runCatching { find(ctx, start, end, imported) }
                .onFailure { CallStore.note(ctx, "search failed: ${it.javaClass.simpleName}") }
                .getOrNull()
            if (match != null && !supported(match)) {
                // Never upload-able: report it once and stop waiting for this call.
                CallStore.note(ctx, "recorder file type ${match.mime} (.${ext(match)}) is not supported, skipped")
                imported.add(match.id)
                CallStore.setUnsupported(ctx, start, match.mime)
                done.add(start)
                continue
            }
            val copied = match?.let {
                runCatching { copy(ctx, it) }
                    .onFailure { t -> CallStore.note(ctx, "copy failed: ${t.javaClass.simpleName}") }
                    .getOrNull()
            }
            if (match != null && copied != null) {
                CallStore.note(ctx, "recorder file found (${match.mime}), saving")
                imported.add(match.id)
                CallStore.markFound(ctx, start)
                done.add(start)
                val number = (if (e.isNull("number")) null else e.getString("number"))
                    ?: numberFromFolder(match) ?: callLogNear(ctx, start, end)?.first
                out.add(result(copied, match, e.getString("direction"), start, end - start, number))
            } else if (now - end >= GIVE_UP_MS) {
                done.add(start)
                CallStore.note(ctx, "stopped matching a call: its file was auto-added, or the phone's auto-record is off")
            }
        }
        CallStore.setImportedIds(ctx, imported)
        CallStore.removePending(ctx, done)
        return out
    }

    /**
     * Every new recorder file since auto-import started, even for calls Android did not
     * report to the app (phones that stop background apps). Never during a call, so a file
     * the recorder is still writing is not picked up half-way.
     */
    private fun sweep(ctx: Context): List<Map<String, Any?>> {
        if (!canReadAudio(ctx) || CallStore.current(ctx) != null || inCall(ctx)) return emptyList()
        val since = maxOf(CallStore.autoSince(ctx), System.currentTimeMillis() / 1000 - SWEEP_MAX_AGE_S)
        val imported = CallStore.importedIds(ctx)
        val found = mutableListOf<Match>()
        query(ctx, since, null) { m -> if (m.id !in imported && found.size < SWEEP_MAX) found.add(m) }
        for (m in found.filter { !supported(it) }) {
            CallStore.note(ctx, "recorder file type ${m.mime} (.${ext(m)}) is not supported, skipped")
            imported.add(m.id)
        }
        found.retainAll { supported(it) }
        if (found.isEmpty()) {
            CallStore.setImportedIds(ctx, imported)
            return emptyList()
        }
        val out = mutableListOf<Map<String, Any?>>()
        for (m in found) {
            val copied = runCatching { copy(ctx, m) }
                .onFailure { CallStore.note(ctx, "auto-add copy failed: ${it.javaClass.simpleName}") }
                .getOrNull() ?: continue
            imported.add(m.id)
            val addedMs = m.addedS * 1000
            val log = callLogNear(ctx, addedMs, addedMs)
            out.add(result(copied, m, log?.second ?: "incoming", addedMs, m.durationMs, numberFromFolder(m) ?: log?.first))
        }
        CallStore.setImportedIds(ctx, imported)
        CallStore.note(ctx, "auto-added ${out.size} new phone recording(s)")
        return out
    }

    private fun inCall(ctx: Context): Boolean {
        val mode = ctx.getSystemService(AudioManager::class.java)?.mode
        return mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION
    }

    private fun find(ctx: Context, startMs: Long, endMs: Long, imported: List<Long>, quiet: Boolean = false): Match? {
        if (!canReadAudio(ctx)) {
            if (!quiet) CallStore.note(ctx, "cannot look for the recorder file: no permission for audio files")
            return null
        }
        val from = startMs / 1000 - BEFORE_START_S
        val to = endMs / 1000 + AFTER_END_S
        var best: Match? = null
        var bestScore = Long.MAX_VALUE
        var seen = 0
        query(ctx, from, to) { m ->
            seen++
            if (m.id in imported) return@query
            // The file appears either when the call is answered or when it ends.
            val score = minOf(abs(m.addedS - startMs / 1000), abs(m.addedS - endMs / 1000))
            if (score < bestScore) {
                bestScore = score
                best = m
            }
        }
        if (best == null && !quiet) CallStore.note(ctx, "no recorder file yet (call recordings around that time: $seen)")
        return best
    }

    /**
     * How the recording of a kept call is doing (CallNotice, after the call): the app already
     * imported it, the recorder file is on the phone, or nothing yet. Read-only.
     */
    fun state(ctx: Context, startMs: Long, endMs: Long): State {
        val pending = CallStore.pending(ctx)
        val waiting = (0 until pending.length()).any { pending.getJSONObject(it).optLong("start") == startMs }
        if (!waiting) {
            return when {
                CallStore.unsupportedStart(ctx) == startMs -> State.UNSUPPORTED
                // Only "saved" when the file was really found (not when the call was dropped).
                CallStore.wasFound(ctx, startMs) -> State.IMPORTED
                else -> State.NONE
            }
        }
        val m = find(ctx, startMs, endMs, CallStore.importedIds(ctx), quiet = true) ?: return State.NONE
        return if (supported(m)) State.ON_PHONE else State.UNSUPPORTED
    }

    // ---------------------------------------------------------------- by hand

    /** The phone's call recordings of the last days that were not imported yet, newest first. */
    fun recent(ctx: Context): List<Map<String, Any?>> {
        if (!canReadAudio(ctx)) return emptyList()
        val imported = CallStore.importedIds(ctx)
        val out = mutableListOf<Map<String, Any?>>()
        val from = System.currentTimeMillis() / 1000 - RECENT_DAYS * 86_400
        query(ctx, from, null) { m ->
            if (m.id in imported || out.size >= RECENT_MAX) return@query
            out.add(
                mapOf(
                    "id" to m.id,
                    "addedMs" to m.addedS * 1000,
                    "durationSec" to (m.durationMs / 1000),
                    "number" to (numberFromFolder(m) ?: callLogNear(ctx, m.addedS * 1000, m.addedS * 1000)?.first),
                ),
            )
        }
        return out
    }

    /** Copies one recording the user picked; null if it is gone or was already imported. */
    fun importOne(ctx: Context, id: Long): Map<String, Any?>? {
        val imported = CallStore.importedIds(ctx)
        if (id in imported || !canReadAudio(ctx)) return null
        var match: Match? = null
        ctx.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            baseCols,
            "${MediaStore.Audio.Media._ID} = ?",
            arrayOf(id.toString()),
            null,
        )?.use { c -> if (c.moveToFirst()) match = read(c) }
        val m = match ?: return null
        if (!supported(m)) {
            CallStore.note(ctx, "recorder file type ${m.mime} (.${ext(m)}) is not supported")
            return null
        }
        val copied = copy(ctx, m)
        imported.add(m.id)
        CallStore.setImportedIds(ctx, imported)
        val addedMs = m.addedS * 1000
        val log = callLogNear(ctx, addedMs, addedMs)
        CallStore.note(ctx, "recording added by hand (${m.mime})")
        return result(copied, m, log?.second ?: "incoming", addedMs, m.durationMs, numberFromFolder(m) ?: log?.first)
    }

    /** Permission checks and recent events for the "Recording check" screen. */
    fun check(ctx: Context): Map<String, Any?> {
        fun has(p: String) = ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED
        var recentCount = 0
        if (canReadAudio(ctx)) {
            runCatching {
                query(ctx, System.currentTimeMillis() / 1000 - RECENT_DAYS * 86_400, null) { recentCount++ }
            }
        }
        val events = CallStore.events(ctx)
        return mapOf(
            "phoneState" to has(Manifest.permission.READ_PHONE_STATE),
            "callLog" to has(Manifest.permission.READ_CALL_LOG),
            "audioFiles" to canReadAudio(ctx),
            "overlay" to Settings.canDrawOverlays(ctx),
            "battery" to MainActivity.ignoresBatteryLimits(ctx),
            "notifications" to (Build.VERSION.SDK_INT < 33 || has(Manifest.permission.POST_NOTIFICATIONS)),
            "recorderFiles" to recentCount,
            "waiting" to CallStore.pending(ctx).length(),
            "events" to List(events.length()) { events.getString(it) },
        )
    }

    // ---------------------------------------------------------------- helpers

    private fun supported(m: Match) = mimeOf(m) in SUPPORTED

    private fun ext(m: Match) = m.name.substringAfterLast('.', "").filter { it.isLetterOrDigit() }.take(5).lowercase()

    private fun canReadAudio(ctx: Context): Boolean {
        val perm = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE
        return ctx.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED
    }

    /** Every call recording added in [fromS, toS] (seconds), newest first. */
    private fun query(ctx: Context, fromS: Long, toS: Long?, each: (Match) -> Unit) {
        val sel = StringBuilder("${MediaStore.Audio.Media.DATE_ADDED} >= ?")
        val args = mutableListOf(fromS.toString())
        if (toS != null) {
            sel.append(" AND ${MediaStore.Audio.Media.DATE_ADDED} <= ?")
            args.add(toS.toString())
        }
        ctx.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            baseCols,
            sel.toString(),
            args.toTypedArray(),
            "${MediaStore.Audio.Media.DATE_ADDED} DESC",
        )?.use { c ->
            while (c.moveToNext()) {
                val m = read(c)
                if (isCallRecording(c, m)) each(m)
            }
        }
    }

    private fun read(c: Cursor) = Match(
        id = c.getLong(0),
        name = c.getString(1) ?: "",
        mime = c.getString(2) ?: "",
        addedS = c.getLong(3),
        durationMs = c.getLong(4),
        relPath = c.getString(5) ?: "",
    )

    /** Recorder files: flagged as recordings, or saved in a call/record folder or name. */
    private fun isCallRecording(c: Cursor, m: Match): Boolean {
        val iRec = c.getColumnIndex("is_recording")
        if (iRec >= 0 && c.getInt(iRec) == 1) return true
        val hint = "${m.relPath}/${m.name}".lowercase()
        return hint.contains("call") || hint.contains("record")
    }

    private fun result(file: File, m: Match, direction: String, startMs: Long, fallbackMs: Long, number: String?) = mapOf(
        "path" to file.path,
        "mimeType" to mimeOf(m),
        "direction" to direction,
        "startMs" to startMs,
        "durationSec" to ((if (m.durationMs > 0) m.durationMs else fallbackMs) / 1000).coerceAtLeast(1),
        "number" to number,
    )

    private fun mimeOf(m: Match): String {
        val ext = m.name.substringAfterLast('.', "").lowercase()
        return when {
            ext == "m4a" || ext == "mp4" || m.mime == "audio/x-m4a" || m.mime == "audio/mp4a-latm" -> "audio/mp4"
            ext == "mp3" || m.mime == "audio/mpeg" -> "audio/mpeg"
            ext == "amr" || m.mime.startsWith("audio/amr") -> "audio/amr"
            ext == "aac" || m.mime.startsWith("audio/aac") -> "audio/aac"
            ext == "ogg" || ext == "opus" || m.mime == "audio/ogg" -> "audio/ogg"
            else -> m.mime
        }
    }

    private fun copy(ctx: Context, m: Match): File {
        val dir = File(ctx.cacheDir, "capture").apply { mkdirs() }
        val ext = m.name.substringAfterLast('.', "audio").filter { it.isLetterOrDigit() }.take(5)
        val dst = File(dir, "${UUID.randomUUID()}.$ext")
        val uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, m.id)
        val input = ctx.contentResolver.openInputStream(uri) ?: error("cannot open recording")
        try {
            input.use { src -> dst.outputStream().use { src.copyTo(it) } }
        } catch (t: Throwable) {
            dst.delete()
            throw t
        }
        if (dst.length() == 0L) {
            dst.delete()
            error("empty recording")
        }
        return dst
    }

    /** Some recorders save into a folder named after the number (e.g. PhoneRecord/0771234567/). */
    private fun numberFromFolder(m: Match): String? =
        CallStore.cleanNumber(m.relPath.trimEnd('/').substringAfterLast('/'))

    /**
     * The call-log entry closest to [startMs]..[endMs]: (number, "incoming"|"outgoing").
     * The log's DATE is when the call started; recorders add the file at answer or hang-up.
     */
    private fun callLogNear(ctx: Context, startMs: Long, endMs: Long): Pair<String?, String>? {
        if (ctx.checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) return null
        return runCatching {
            ctx.contentResolver.query(
                CallLog.Calls.CONTENT_URI,
                arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.TYPE, CallLog.Calls.DATE),
                "${CallLog.Calls.DATE} >= ? AND ${CallLog.Calls.DATE} <= ?",
                arrayOf((startMs - 600_000).toString(), (endMs + 60_000).toString()),
                "${CallLog.Calls.DATE} DESC",
            )?.use { c ->
                var best: Pair<String?, String>? = null
                var bestGap = Long.MAX_VALUE
                while (c.moveToNext()) {
                    val gap = abs(c.getLong(2) - startMs)
                    if (gap < bestGap) {
                        bestGap = gap
                        val dir = if (c.getInt(1) == CallLog.Calls.OUTGOING_TYPE) "outgoing" else "incoming"
                        best = CallStore.cleanNumber(c.getString(0)) to dir
                    }
                }
                best
            }
        }.getOrNull()
    }
}
