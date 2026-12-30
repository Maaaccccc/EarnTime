package com.earntime.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Two faces: a setup screen (server + pairing code) until paired, then a big, simple
 * "time left" screen with a Games button. Long-press the title for parent info.
 */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var policy: Policy
    private val ui = Handler(Looper.getMainLooper())
    private var refresher: Runnable? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        policy = Policy(this)
    }

    override fun onResume() {
        super.onResume()
        if (WaitActivity.showIfWaiting(this)) return
        if (prefs.paired) {
            EnforcerService.refresh(this)
            showStatus()
        } else {
            showSetup()
        }
    }

    override fun onPause() {
        refresher?.let { ui.removeCallbacks(it) }
        super.onPause()
    }

    // ---------- status screen (what the kid sees) ----------
    private fun showStatus() {
        val title = text("EarnTime", 22f, bold = true, color = MUTED)
        val label = text("", 26f)
        val time = text("", 64f, bold = true)
        val hint = text("", 22f, color = MUTED)
        val games = bigButton("🎮  Play games") { startActivity(Intent(this, GamesActivity::class.java)) }

        title.setOnLongClickListener { showParentInfo(); true }

        setContentView(column(title, space(48), label, time, space(16), hint, space(48), games))

        refresher = object : Runnable {
            override fun run() {
                val state = prefs.lastState
                val remaining = prefs.remainingMinutes
                when {
                    state == null -> { label.text = "Getting ready…"; time.text = ""; hint.text = "Connecting to the server." }
                    state.locked -> { label.text = "Phone is locked"; time.text = "🔒"; hint.text = "Ask for more time." }
                    remaining <= 0 -> {
                        label.text = "Time's up!"; time.text = "⏰"
                        hint.text = "Play a game to earn ${state.minutesPerGame} more minutes."
                    }
                    else -> {
                        label.text = "Time left today"; time.text = formatMinutes(remaining)
                        hint.text = "Each game gives you ${state.minutesPerGame} more minutes."
                    }
                }
                time.setTextColor(if (prefs.blocked) RED else INK)
                ui.postDelayed(this, 2_000)
            }
        }.also { it.run() }
    }

    private fun showParentInfo() {
        val msg = buildString {
            appendLine("Name: ${prefs.deviceName}")
            appendLine("Server: ${prefs.serverUrl}")
            appendLine("Connected: ${if (prefs.online) "yes" else "no"}")
            appendLine("Device Owner: ${if (policy.isDeviceOwner) "yes" else "NO (can't block apps)"}")
            appendLine("Usage access: ${if (policy.hasUsageAccess) "yes" else "NO (time isn't counted)"}")
            appendLine("Used today: ${formatMinutes(prefs.usedMinutes)}")
        }
        val dialog = AlertDialog.Builder(this).setTitle("Parent info").setMessage(msg).setPositiveButton("Close", null)
        if (!policy.hasUsageAccess) dialog.setNeutralButton("Usage access") { _, _ -> startActivity(policy.usageAccessIntent()) }
        dialog.show()
    }

    // ---------- setup screen (for the parent, once) ----------
    private fun showSetup() {
        val server = input("Server address, e.g. https://earntime.example.com", InputType.TYPE_TEXT_VARIATION_URI)
        val code = input("6-digit code from the control panel", InputType.TYPE_CLASS_NUMBER)
        val status = text("", 16f, color = MUTED)
        status.text = buildString {
            appendLine(if (policy.isDeviceOwner) "✅ Device Owner" else "⚠️ Not Device Owner: apps can't be blocked. See README.")
            append(if (policy.hasUsageAccess) "✅ Usage access" else "⚠️ No usage access: time can't be counted.")
        }
        val pair = bigButton("Pair this phone") {}
        pair.setOnClickListener {
            val url = server.text.toString().trim().trimEnd('/')
            val c = code.text.toString().filter(Char::isDigit)
            if (!url.startsWith("http")) return@setOnClickListener toast("Server address must start with http:// or https://")
            if (c.length != 6) return@setOnClickListener toast("Enter the 6-digit code")
            pair.isEnabled = false
            pairDevice(url, c) { ok, error ->
                pair.isEnabled = true
                if (ok) { toast("Paired!"); onResume() } else toast(error ?: "Pairing failed")
            }
        }
        val usage = Button(this).apply {
            text = "Open usage access settings"
            visibility = if (policy.hasUsageAccess) View.GONE else View.VISIBLE
            setOnClickListener { startActivity(policy.usageAccessIntent()) }
        }
        setContentView(ScrollView(this).apply {
            addView(column(text("Set up EarnTime", 30f, bold = true), space(24), server, space(12), code,
                space(24), pair, space(24), status, space(8), usage))
        })
    }

    private fun pairDevice(url: String, code: String, done: (Boolean, String?) -> Unit) = thread {
        val result = runCatching {
            val body = JSONObject().put("code", code).toString().toRequestBody("application/json".toMediaType())
            OkHttpClient().newCall(Request.Builder().url("$url/api/device/pair").post(body).build()).execute().use { res ->
                val json = JSONObject(res.body?.string().orEmpty())
                if (!res.isSuccessful) error(json.optString("error", "HTTP ${res.code}"))
                json
            }
        }
        ui.post {
            result.onSuccess {
                prefs.serverUrl = url
                prefs.token = it.getString("token")
                prefs.deviceName = it.optString("name")
                EnforcerService.start(this)
                done(true, null)
            }.onFailure { done(false, it.message) }
        }
    }

    // ---------- tiny view helpers ----------
    private fun column(vararg views: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(dp(24), dp(48), dp(24), dp(24))
        setBackgroundColor(BG)
        views.forEach { addView(it, it.layoutParams ?: LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)) }
    }

    private fun text(s: String, sp: Float, bold: Boolean = false, color: Int = INK) = TextView(this).apply {
        text = s
        textSize = sp
        gravity = Gravity.CENTER
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun bigButton(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        textSize = 26f
        isAllCaps = false
        setTextColor(Color.WHITE)
        minHeight = dp(88)
        background = GradientDrawable().apply { setColor(BRAND); cornerRadius = dp(24).toFloat() }
        setOnClickListener { onClick() }
    }

    private fun input(hint: String, type: Int) = EditText(this).apply {
        this.hint = hint
        inputType = type
        textSize = 18f
    }

    private fun space(h: Int) = View(this).apply { layoutParams = LinearLayout.LayoutParams(1, dp(h)) }
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()

    companion object {
        private val BG = Color.parseColor("#F6F3EE")
        private val INK = Color.parseColor("#1F2430")
        private val MUTED = Color.parseColor("#5B6272")
        private val RED = Color.parseColor("#D4513B")
        private val BRAND = Color.parseColor("#2F6FDE")
    }
}
