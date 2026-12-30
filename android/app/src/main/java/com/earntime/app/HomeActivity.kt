package com.earntime.app

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * Optional simple home screen (enabled from the panel). Replaces the phone's launcher with
 * big buttons for the chosen apps plus Games, and the time left. Long-press the time for EarnTime.
 */
class HomeActivity : Activity() {
    private lateinit var prefs: Prefs
    private val ui = Handler(Looper.getMainLooper())
    private var refresher: Runnable? = null
    private var shownApps: List<String>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
    }

    override fun onResume() {
        super.onResume()
        if (WaitActivity.showIfWaiting(this)) return
        shownApps = null
        refresher = object : Runnable {
            override fun run() {
                render()
                ui.postDelayed(this, 2_000)
            }
        }.also { it.run() }
    }

    override fun onPause() {
        refresher?.let { ui.removeCallbacks(it) }
        super.onPause()
    }

    // This is the home screen: Back has nowhere to go
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {}

    private lateinit var timeLabel: TextView
    private lateinit var timeValue: TextView
    private lateinit var tiles: LinearLayout

    private fun render() {
        val state = prefs.lastState
        val apps = (state?.homeApps ?: emptyList())
            .filter { packageManager.getLaunchIntentForPackage(it) != null }
        if (apps != shownApps) build(apps)

        val remaining = prefs.remainingMinutes
        when {
            state == null -> { timeLabel.text = "Getting ready…"; timeValue.text = "" }
            state.locked -> { timeLabel.text = "Phone is locked"; timeValue.text = "🔒" }
            remaining <= 0 -> { timeLabel.text = "Time's up! Play a game"; timeValue.text = "⏰" }
            else -> { timeLabel.text = "Time left today"; timeValue.text = formatMinutes(remaining) }
        }
        timeValue.setTextColor(if (prefs.blocked) RED else INK)
        val allowed = state?.allowedApps ?: emptySet()
        for (i in 0 until tiles.childCount) {
            val tile = tiles.getChildAt(i)
            val pkg = tile.tag as? String ?: continue
            tile.alpha = if (prefs.blocked && pkg !in allowed) 0.4f else 1f
        }
    }

    private fun build(apps: List<String>) {
        shownApps = apps
        timeLabel = text("", 22f, color = MUTED)
        timeValue = text("", 52f, bold = true)
        timeValue.setOnLongClickListener { startActivity(Intent(this, MainActivity::class.java)); true }

        tiles = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        for (pkg in apps) {
            val label = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
            val icon = runCatching { packageManager.getApplicationIcon(pkg) }.getOrNull()
            tiles.addView(tile(label, icon, WHITE, INK) {
                // Paused apps would only show a system dialog; show our own screen instead
                val paused = prefs.blocked && pkg !in (prefs.lastState?.allowedApps ?: emptySet())
                if (paused) startActivity(Intent(this, MainActivity::class.java))
                else packageManager.getLaunchIntentForPackage(pkg)?.let { startActivity(it) }
            }.apply { tag = pkg })
        }
        tiles.addView(tile("🎮  Games", null, BRAND, Color.WHITE) {
            startActivity(Intent(this, GamesActivity::class.java))
        })

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(56), dp(24), dp(24))
            addView(timeLabel)
            addView(timeValue)
            addView(View(this@HomeActivity), LinearLayout.LayoutParams(1, dp(32)))
            addView(tiles, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        setContentView(ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(BG)
            addView(column)
        })
    }

    private fun tile(label: String, icon: android.graphics.drawable.Drawable?, bg: Int, fg: Int, onClick: () -> Unit) =
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            minimumHeight = dp(110)
            setPadding(dp(20), dp(16), dp(20), dp(16))
            background = GradientDrawable().apply { setColor(bg); cornerRadius = dp(28).toFloat(); setStroke(dp(2), LINE) }
            if (icon != null) addView(ImageView(context).apply { setImageDrawable(icon) }, LinearLayout.LayoutParams(dp(64), dp(64)).apply { marginEnd = dp(16) })
            addView(TextView(context).apply { text = label; textSize = 30f; setTextColor(fg); typeface = Typeface.DEFAULT_BOLD })
            isClickable = true
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(16) }
        }

    private fun text(s: String, sp: Float, bold: Boolean = false, color: Int = INK) = TextView(this).apply {
        text = s
        textSize = sp
        gravity = Gravity.CENTER
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    companion object {
        private val BG = Color.parseColor("#F6F3EE")
        private val WHITE = Color.WHITE
        private val INK = Color.parseColor("#1F2430")
        private val MUTED = Color.parseColor("#5B6272")
        private val RED = Color.parseColor("#D4513B")
        private val BRAND = Color.parseColor("#2F6FDE")
        private val LINE = Color.parseColor("#E3DDD3")
    }
}
