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
import kotlin.math.PI
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.random.Random

/**
 * Bot の動きを見せるカーソル。操作の後もしばらく残り、次の操作では、そこから動いて押す。通った後にキラキラが残る。
 * 触れない窓なので、操作の邪魔はしない。見せられなくても操作は続ける。
 */
class PointerOverlay(private val service: AccessibilityService) {
    private var view: PointerView? = null
    private val hide = Runnable { remove() }

    /** 消えた後も、次は前の場所から動き出す */
    private var lastPosition: UiPoint? = null

    suspend fun show(cue: PointerCue) = safely {
        val view = view ?: attach()
        view.removeCallbacks(hide)
        try {
            when (cue) {
                is PointerCue.Tap -> {
                    glide(view, cue.at)
                    view.ripple()
                    // 着いてから押したと分かるだけの間を置く
                    delay(PRESS_WAIT_MS)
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
        } finally {
            // 途中で止められても、残り続けないようにする
            view.postDelayed(hide, IDLE_MS)
        }
    }

    /** スクリーンショットに写らないようにする。撮り終えたら [reveal] で戻す */
    suspend fun conceal() = safely {
        view?.let {
            it.visibility = View.INVISIBLE
            delay(CONCEAL_WAIT_MS)
        }
    }

    suspend fun reveal() = safely { view?.visibility = View.VISIBLE }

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
        if (from != null && from != to && ValueAnimator.areAnimatorsEnabled()) {
            val distance = hypot((to.x - from.x).toFloat(), (to.y - from.y).toFloat())
            // 遠いほど長くかけ、近くても動いたと分かるようにする
            val duration = (MIN_MOVE_MS + distance * MOVE_MS_PER_PX).coerceAtMost(MAX_MOVE_MS)
            val start = SystemClock.uptimeMillis()
            while (true) {
                val t = ((SystemClock.uptimeMillis() - start) / duration).coerceAtMost(1f)
                val eased = t * t * (3 - 2 * t)
                view.moveTo(from.x + ((to.x - from.x) * eased).toInt(), from.y + ((to.y - from.y) * eased).toInt())
                view.sparkle(SPARKLES_PER_FRAME)
                if (t >= 1f) break
                delay(FRAME_MS)
            }
        }
        view.moveTo(to.x, to.y)
        lastPosition = to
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
        val size = windowManager().maximumWindowMetrics.bounds
        val start = lastPosition?.takeIf { size.contains(it.x, it.y) } ?: UiPoint(size.centerX(), size.centerY())
        created.moveTo(start.x, start.y)
        windowManager().addView(created, params)
        view = created
        return created
    }

    private class PointerView(service: AccessibilityService) : View(service) {
        private class Sparkle(
            val x: Float,
            val y: Float,
            val driftY: Float,
            val size: Float,
            val color: Int,
            val bornAt: Long,
            val lifeMs: Long,
        )

        private val density = resources.displayMetrics.density
        private val sparkles = ArrayList<Sparkle>()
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
        private val glitter = Paint(Paint.ANTI_ALIAS_FLAG)

        /** 半径 1 の、4 つの角を持つ星 */
        private val star = Path().apply {
            moveTo(0f, -1f)
            quadTo(0.12f, -0.12f, 1f, 0f)
            quadTo(0.12f, 0.12f, 0f, 1f)
            quadTo(-0.12f, 0.12f, -1f, 0f)
            quadTo(-0.12f, -0.12f, 0f, -1f)
            close()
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
            invalidate()
        }

        /** 今の位置のまわりに散らす */
        fun sparkle(count: Int) {
            val at = position ?: return
            val now = SystemClock.uptimeMillis()
            repeat(count) {
                if (sparkles.size >= MAX_SPARKLES) return
                sparkles += Sparkle(
                    x = at.x + (Random.nextFloat() - 0.5f) * SPREAD_DP * density,
                    y = at.y + (Random.nextFloat() - 0.5f) * SPREAD_DP * density,
                    driftY = (4 + Random.nextFloat() * 12) * density,
                    size = (2 + Random.nextFloat() * 5) * density,
                    color = SPARKLE_COLORS.random(),
                    bornAt = now,
                    lifeMs = Random.nextLong(SPARKLE_MIN_MS, SPARKLE_MAX_MS),
                )
            }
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
            sparkles.removeAll { now - it.bornAt >= it.lifeMs }

            // 要素の位置は画面全体での座標なので、この窓の位置の分だけずらす
            getLocationOnScreen(origin)
            canvas.save()
            canvas.translate(-origin[0].toFloat(), -origin[1].toFloat())

            for (s in sparkles) {
                val age = (now - s.bornAt).toFloat() / s.lifeMs
                // 消えながら、またたいて、少し落ちる
                val twinkle = 0.6f + 0.4f * sin(age * TWINKLES * 2 * PI.toFloat() + s.x)
                glitter.color = s.color
                glitter.alpha = (255 * (1 - age) * twinkle).toInt().coerceIn(0, 255)
                val size = s.size * (1 - age * 0.5f)
                canvas.save()
                canvas.translate(s.x, s.y + s.driftY * age)
                canvas.scale(size, size)
                canvas.drawPath(star, glitter)
                canvas.restore()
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

            if (sparkles.isNotEmpty() || rippleAge < RIPPLE_MS || frameAge < FRAME_SHOWN_MS) postInvalidateOnAnimation()
        }

        private fun fade(age: Long, life: Long, from: Int): Int =
            (from * (life - age).coerceIn(0L, life) / life).toInt()
    }

    companion object {
        private const val TAG = "PointerOverlay"
        private const val MIN_MOVE_MS = 300f
        private const val MAX_MOVE_MS = 700f
        private const val MOVE_MS_PER_PX = 0.25f
        private const val PRESS_WAIT_MS = 120L
        private const val FRAME_MS = 16L

        /** Bot が次の操作を考えている間も、出したままにする */
        private const val IDLE_MS = 20_000L
        private const val CONCEAL_WAIT_MS = 100L
        private const val SPARKLES_PER_FRAME = 2
        private const val MAX_SPARKLES = 160
        private const val SPREAD_DP = 18
        private const val SPARKLE_MIN_MS = 700L
        private const val SPARKLE_MAX_MS = 1_500L
        private const val TWINKLES = 2
        private const val RIPPLE_MS = 400L
        private const val FRAME_SHOWN_MS = 900L
        private val ACCENT = Color.rgb(0, 190, 230)
        private val SPARKLE_COLORS = intArrayOf(
            Color.rgb(255, 214, 90),
            Color.rgb(120, 225, 255),
            Color.rgb(255, 160, 215),
        )
    }
}
