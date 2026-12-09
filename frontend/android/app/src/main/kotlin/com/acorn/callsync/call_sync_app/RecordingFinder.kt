package com.acorn.callsync.call_sync_app

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.CallLog
import android.provider.MediaStore
import android.util.Log
import org.json.JSONArray
import java.io.File
import java.util.UUID
import kotlin.math.abs

/**
 * Finds the audio file the phone's own call recorder saved for each kept call (pending in
 * CallStore) and copies it into the app's private cache, where the Flutter side encrypts it
 * and deletes the copy. Runs on a background thread.
 */
internal object RecordingFinder {
    /** The recorder may still be writing the file; keep looking this long after the call. */
    private const val GIVE_UP_MS = 15 * 60_000L
    private const val BEFORE_START_S = 15L
    private const val AFTER_END_S = 180L

    private class Match(val id: Long, val mime: String, val name: String, val durationMs: Long, val addedS: Long)

    fun collect(ctx: Context): List<Map<String, Any?>> {
        val pending = CallStore.pending(ctx)
        if (pending.length() == 0) return emptyList()
        Log.i(CallTracker.TAG, "collect: pending=${pending.length()} canReadAudio=${canReadAudio(ctx)}")
        val imported = CallStore.importedIds(ctx)
        val stillPending = JSONArray()
        val out = mutableListOf<Map<String, Any?>>()
        val now = System.currentTimeMillis()
        for (i in 0 until pending.length()) {
            val e = pending.getJSONObject(i)
            val start = e.getLong("start")
            val end = e.getLong("end")
            val match = runCatching { find(ctx, start, end, imported) }
                .onFailure { Log.w(CallTracker.TAG, "collect: search failed ${it.javaClass.simpleName}") }
                .getOrNull()
            val copied = match?.let {
                runCatching { copy(ctx, it) }
                    .onFailure { e -> Log.w(CallTracker.TAG, "collect: copy failed ${e.javaClass.simpleName}") }
                    .getOrNull()
            }
            Log.i(
                CallTracker.TAG,
                "collect: found=${match != null} copied=${copied != null} mime=${match?.mime} ageS=${(now - end) / 1000}",
            )
            if (match != null && copied != null) {
                imported.add(match.id)
                val number = (if (e.isNull("number")) null else e.getString("number")) ?: numberFromCallLog(ctx, start, end)
                out.add(
                    mapOf(
                        "path" to copied.path,
                        "mimeType" to mimeOf(match),
                        "direction" to e.getString("direction"),
                        "startMs" to start,
                        "durationSec" to ((if (match.durationMs > 0) match.durationMs else end - start) / 1000).coerceAtLeast(1),
                        "number" to number,
                    ),
                )
            } else if (now - end < GIVE_UP_MS) {
                stillPending.put(e)
            }
        }
        CallStore.setImportedIds(ctx, imported)
        CallStore.setPending(ctx, stillPending)
        return out
    }

    private fun canReadAudio(ctx: Context): Boolean {
        val perm = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE
        return ctx.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED
    }

    private fun find(ctx: Context, startMs: Long, endMs: Long, imported: List<Long>): Match? {
        if (!canReadAudio(ctx)) return null
        val cols = mutableListOf(
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.DISPLAY_NAME,
            MediaStore.Audio.Media.MIME_TYPE,
            MediaStore.Audio.Media.DATE_ADDED,
            MediaStore.Audio.Media.DURATION,
            MediaStore.Audio.Media.RELATIVE_PATH,
        )
        if (Build.VERSION.SDK_INT >= 31) cols.add(MediaStore.Audio.Media.IS_RECORDING)
        val from = startMs / 1000 - BEFORE_START_S
        val to = endMs / 1000 + AFTER_END_S
        var best: Match? = null
        var bestScore = Long.MAX_VALUE
        var seen = 0
        ctx.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            cols.toTypedArray(),
            "${MediaStore.Audio.Media.DATE_ADDED} >= ? AND ${MediaStore.Audio.Media.DATE_ADDED} <= ?",
            arrayOf(from.toString(), to.toString()),
            "${MediaStore.Audio.Media.DATE_ADDED} DESC",
        )?.use { c ->
            val iRec = c.getColumnIndex("is_recording")
            while (c.moveToNext()) {
                seen++
                val id = c.getLong(0)
                if (id in imported) continue
                val name = c.getString(1) ?: ""
                val path = c.getString(5) ?: ""
                val isRecording = iRec >= 0 && c.getInt(iRec) == 1
                val hint = "$path/$name".lowercase()
                if (!isRecording && !hint.contains("call") && !hint.contains("record")) continue
                val added = c.getLong(3)
                // The file appears either when the call is answered or when it ends.
                val score = minOf(abs(added - startMs / 1000), abs(added - endMs / 1000))
                if (score < bestScore) {
                    bestScore = score
                    best = Match(id, c.getString(2) ?: "", name, c.getLong(4), added)
                }
            }
        }
        Log.i(CallTracker.TAG, "collect: audio files in time window=$seen")
        return best
    }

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

    /** The other party's number from the call log, when the broadcast did not carry it. */
    private fun numberFromCallLog(ctx: Context, startMs: Long, endMs: Long): String? {
        if (ctx.checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) return null
        return runCatching {
            ctx.contentResolver.query(
                CallLog.Calls.CONTENT_URI,
                arrayOf(CallLog.Calls.NUMBER),
                "${CallLog.Calls.DATE} >= ? AND ${CallLog.Calls.DATE} <= ?",
                arrayOf((startMs - 120_000).toString(), endMs.toString()),
                "${CallLog.Calls.DATE} DESC",
            )?.use { c -> if (c.moveToFirst()) CallStore.cleanNumber(c.getString(0)) else null }
        }.getOrNull()
    }
}
