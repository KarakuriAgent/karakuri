package app.hermes.voiceassistant.accessibility

import android.accessibilityservice.AccessibilityService
import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.WindowManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Bot の動きを見せるカーソルと軌跡。触れない窓なので、操作の邪魔はしない。見せられなくても操作は続ける */
class PointerOverlay(private val service: AccessibilityService) {
    private var view: PointerView? = null
    private val hide = Runnable { remove() }

    suspend fun show(cue: PointerCue) = safely {
        val view = view ?: attach()
        view.removeCallbacks(hide)
        when (cue) {
            is PointerCue.Tap -> {
                glide(view, cue.at)
                view.ripple()
            }
            is PointerCue.Field -> {
                glide(view, cue.bounds.center)
                view.frame(cue.bounds)
            }
            is PointerCue.Stroke -> {
                glide(view, cue.stroke.from)
                glide(view, cue.stroke.to)
            }
        }
        view.postDelayed(hide, IDLE_MS)
    }

    /** スクリーンショットに写らないようにする */
    suspend fun hideNow() = safely {
        if (view != null) {
            remove()
            delay(REMOVE_WAIT_MS)
        }
    }

    fun remove() {
        val current = view ?: return
        view = null
        current.removeCallbacks(hide)
        runCatching { windowManager().removeView(current) }
    }

    private suspend fun safely(block: suspend () -> Unit) = withContext(Dispatchers.Main) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "pointer not shown", e)
        }
    }

    private suspend fun glide(view: PointerView, to: UiPoint) {
        val from = view.position
        // 端末のアニメーションを切っている人には、動かさずに出す
        if (from != null && ValueAnimator.areAnimatorsEnabled()) {
            val start = SystemClock.uptimeMillis()
            while (true) {
                val t = ((SystemClock.uptimeMillis() - start).toFloat() / MOVE_MS).coerceAtMost(1f)
                val eased = t * t * (3 - 2 * t)
                view.moveTo(from.x + ((to.x - from.x) * eased).toInt(), from.y + ((to.y - from.y) * eased).toInt())
                if (t >= 1f) break
                delay(FRAME_MS)
            }
        }
        view.moveTo(to.x, to.y)
    }

    private fun windowManager() = service.getSystemService(WindowManager::class.java)

    private fun attach(): PointerView {
        val created = PointerView(service)
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        )
        params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        windowManager().addView(created, params)
        view = created
        return created
    }

    private class PointerView(service: AccessibilityService) : View(service) {
        private class Mark(val x: Int, val y: Int, val at: Long)

        private val density = resources.displayMetrics.density
        private val trail = ArrayDeque<Mark>()
        private var rippleAt = 0L
        private var frame: UiBounds? = null
        private var frameAt = 0L
        private val origin = IntArray(2)

        private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
        private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            color = ACCENT
        }

        /** 矢印の先が (0, 0) */
        private val arrow = Path().apply {
            moveTo(0f, 0f)
            lineTo(0f, 20f)
            lineTo(5.5f, 15.5f)
            lineTo(9f, 23f)
            lineTo(12.5f, 21.5f)
            lineTo(9f, 14f)
            lineTo(16f, 14f)
            close()
        }

        var position: UiPoint? = null
            private set

        fun moveTo(x: Int, y: Int) {
            position = UiPoint(x, y)
            trail.addLast(Mark(x, y, SystemClock.uptimeMillis()))
            invalidate()
        }

        fun ripple() {
            rippleAt = SystemClock.uptimeMillis()
            invalidate()
        }

        fun frame(bounds: UiBounds) {
            frame = bounds
            frameAt = SystemClock.uptimeMillis()
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val at = position ?: return
            val now = SystemClock.uptimeMillis()
            while (trail.isNotEmpty() && now - trail.first().at > TRAIL_MS) trail.removeFirst()

            // 要素の位置は画面全体での座標なので、この窓の位置の分だけずらす
            getLocationOnScreen(origin)
            canvas.save()
            canvas.translate(-origin[0].toFloat(), -origin[1].toFloat())

            line.strokeWidth = 4 * density
            for (i in 1 until trail.size) {
                val a = trail[i - 1]
                val b = trail[i]
                line.alpha = fade(now - b.at, TRAIL_MS, 150)
                canvas.drawLine(a.x.toFloat(), a.y.toFloat(), b.x.toFloat(), b.y.toFloat(), line)
            }

            line.strokeWidth = 3 * density
            val rippleAge = now - rippleAt
            if (rippleAge < RIPPLE_MS) {
                line.alpha = fade(rippleAge, RIPPLE_MS, 230)
                val radius = (8 + 24f * rippleAge / RIPPLE_MS) * density
                canvas.drawCircle(at.x.toFloat(), at.y.toFloat(), radius, line)
            }
            val frameAge = now - frameAt
            frame?.takeIf { frameAge < FRAME_SHOWN_MS }?.let {
                line.alpha = fade(frameAge, FRAME_SHOWN_MS, 255)
                val rect = RectF(it.left.toFloat(), it.top.toFloat(), it.right.toFloat(), it.bottom.toFloat())
                canvas.drawRoundRect(rect, 6 * density, 6 * density, line)
            }

            canvas.translate(at.x.toFloat(), at.y.toFloat())
            canvas.scale(density, density)
            canvas.drawPath(arrow, fill)
            line.strokeWidth = 1.5f
            line.alpha = 255
            canvas.drawPath(arrow, line)
            canvas.restore()

            if (trail.isNotEmpty() || rippleAge < RIPPLE_MS || frameAge < FRAME_SHOWN_MS) postInvalidateOnAnimation()
        }

        private fun fade(age: Long, life: Long, from: Int): Int =
            (from * (life - age).coerceIn(0L, life) / life).toInt()
    }

    companion object {
        private const val TAG = "PointerOverlay"
        private const val MOVE_MS = 250L
        private const val FRAME_MS = 16L
        private const val IDLE_MS = 3_000L
        private const val REMOVE_WAIT_MS = 100L
        private const val TRAIL_MS = 600L
        private const val RIPPLE_MS = 400L
        private const val FRAME_SHOWN_MS = 900L
        private val ACCENT = Color.rgb(0, 190, 230)
    }
}
