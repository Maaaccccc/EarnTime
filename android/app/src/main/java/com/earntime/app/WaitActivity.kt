package com.earntime.app

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Black "Phone is locked until 3:00 PM" screen. Policy.applyWaitScreen pins the phone to it and
 * closes it at the opening time.
 */
class WaitActivity : Activity() {
    private lateinit var message: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        message = text("", 34f, Color.WHITE).apply { typeface = Typeface.DEFAULT_BOLD }
        val emergency = text("Emergency call", 18f, GRAY).apply {
            setPadding(dp(24), dp(20), dp(24), dp(20))
            setOnClickListener { runCatching { startActivity(Intent("com.android.phone.EmergencyDialer.DIAL")) } }
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.BLACK)
            setPadding(dp(24), dp(24), dp(24), dp(32))
            addView(View(context), LinearLayout.LayoutParams(1, 0, 1f))
            addView(text("🔒", 64f, Color.WHITE))
            addView(message)
            addView(text("Please wait", 26f, GRAY).apply { setPadding(0, dp(16), 0, 0) })
            addView(View(context), LinearLayout.LayoutParams(1, 0, 1f))
            addView(emergency)
        })
    }

    override fun onResume() {
        super.onResume()
        hiddenSince = 0L
        // No opening time any more (for example after an unpair): nothing to wait for
        val state = Prefs(this).lastState?.takeIf { it.openAt != null } ?: return finish()
        message.text = "Phone is locked until\n${state.openAtText()}"
        // Usually already locked by the service; this covers a screen that was open before (after a restart)
        val locked = getSystemService(ActivityManager::class.java).lockTaskModeState == ActivityManager.LOCK_TASK_MODE_LOCKED
        if (!locked && getSystemService(DevicePolicyManager::class.java).isLockTaskPermitted(packageName)) {
            runCatching { startLockTask() } // refused while a call covers this screen; the service tries again
        }
    }

    override fun onPause() {
        hiddenSince = SystemClock.elapsedRealtime()
        super.onPause()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {}

    private fun text(s: String, sp: Float, color: Int) = TextView(this).apply {
        text = s
        textSize = sp
        gravity = Gravity.CENTER
        setTextColor(color)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    companion object {
        /** For EarnTime's other screens: go back to this one while the phone is waiting. */
        fun showIfWaiting(activity: Activity): Boolean {
            if (Prefs(activity).lastState?.waiting() != true) return false
            activity.startActivity(Intent(activity, WaitActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            EnforcerService.refresh(activity)
            return true
        }

        /** When something else (a call, screen off) covered this screen; 0 = showing. */
        @Volatile var hiddenSince = 0L
            private set

        private val GRAY = Color.parseColor("#B8BDC9")
    }
}
