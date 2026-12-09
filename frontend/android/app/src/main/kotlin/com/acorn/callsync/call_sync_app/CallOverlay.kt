package com.acorn.callsync.call_sync_app

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.WindowManager
import android.widget.TextView
import kotlin.math.abs

/**
 * The floating Record button shown over the phone's own call screen while a call rings or
 * is active. It needs "Display over other apps". Drag it up or down if it covers something.
 * Tapping it marks the call to be kept; the phone's call recorder makes the audio file.
 */
internal object CallOverlay {
    private var view: TextView? = null
    private var params: WindowManager.LayoutParams? = null
    private var createdAt = 0L

    private fun dp(ctx: Context, v: Float) =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.resources.displayMetrics).toInt()

    fun show(ctx: Context) {
        val app = ctx.applicationContext
        if (!Settings.canDrawOverlays(app)) {
            CallStore.note(app, "floating button not shown: \"Display over other apps\" is off")
            return
        }
        // The system can drop the window (screen off, lock screen, app switch): add it again.
        // (A new window attaches on the next frame, so only check after a moment.)
        val v = view
        if (v != null && !v.isAttachedToWindow && System.currentTimeMillis() - createdAt > 1_500) {
            runCatching { app.getSystemService(WindowManager::class.java).removeView(v) }
            view = null
            params = null
            CallStore.note(app, "floating button was removed by the system; showing it again")
        }
        if (view == null) {
            runCatching { create(app) }
                .onFailure { CallStore.note(app, "floating button failed: ${it.javaClass.simpleName}") }
        }
        refresh(app)
    }

    fun hide(ctx: Context) {
        val v = view ?: return
        val wm = ctx.applicationContext.getSystemService(WindowManager::class.java)
        runCatching { wm.removeView(v) }
        view = null
        params = null
    }

    fun refresh(ctx: Context) {
        val v = view ?: return
        val keep = CallStore.current(ctx)?.keep == true
        v.text = if (keep) "●  Recording" else "●  Record"
        (v.background as GradientDrawable).setColor(if (keep) 0xFF2E7D32.toInt() else 0xFFD32F2F.toInt())
        v.contentDescription = if (keep) "This call is being recorded" else "Record this call"
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun create(app: Context) {
        val wm = app.getSystemService(WindowManager::class.java)
        val v = TextView(app).apply {
            setTextColor(0xFFFFFFFF.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(app, 22f), dp(app, 14f), dp(app, 22f), dp(app, 14f))
            background = GradientDrawable().apply { cornerRadius = dp(app, 30f).toFloat() }
            elevation = dp(app, 8f).toFloat()
        }
        val p = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            // SHOW_WHEN_LOCKED: an incoming call with the screen off shows the call screen on
            // top of the lock screen; without this flag the button stays hidden behind it.
            @Suppress("DEPRECATION")
            (
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
            ),
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = dp(app, 16f)
            y = (app.resources.displayMetrics.heightPixels * 0.32).toInt()
        }

        // Drag vertically; a tap (little movement) presses Record.
        var downY = 0f
        var startY = 0
        var moved = false
        v.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downY = e.rawY
                    startY = p.y
                    moved = false
                }
                MotionEvent.ACTION_MOVE -> {
                    val dy = e.rawY - downY
                    if (abs(dy) > dp(app, 8f)) moved = true
                    if (moved) {
                        p.y = (startY + dy).toInt().coerceAtLeast(0)
                        runCatching { wm.updateViewLayout(v, p) }
                    }
                }
                MotionEvent.ACTION_UP -> if (!moved) CallTracker.keep(app)
            }
            true
        }
        wm.addView(v, p)
        createdAt = System.currentTimeMillis()
        view = v
        params = p
    }
}
