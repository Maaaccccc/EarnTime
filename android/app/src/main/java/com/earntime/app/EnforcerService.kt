package com.earntime.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.telephony.TelephonyManager
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalTime
import java.time.temporal.ChronoUnit
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.ceil

/**
 * Always-running service: counts screen time, keeps a live connection to the server,
 * and blocks apps when time is up or the phone is locked from the panel.
 */
class EnforcerService : Service() {
    private lateinit var prefs: Prefs
    private lateinit var policy: Policy
    private lateinit var worker: Handler
    private val thread = HandlerThread("earntime")
    private val http = OkHttpClient.Builder().pingInterval(25, TimeUnit.SECONDS).build()

    private var socket: WebSocket? = null
    private var reconnectDelayMs = RECONNECT_MIN_MS
    private var wasBlocked: Boolean? = null
    private var wasLocked = false
    private var lastSentUsed = -1.0
    private var lastSentWaiting = false

    /** While it rings: keep asking until the call screen is on top (the phone app needs a moment to get ready). */
    private val showCall = object : Runnable {
        override fun run() {
            if (prefs.lastState?.waiting() != true) return
            if (WaitActivity.hiddenSince == 0L) policy.showIncomingCall()
            worker.postDelayed(this, CALL_RETRY_MS)
        }
    }

    /** Check right away when the screen turns on or the clock changes, and show calls on top of the waiting screen. */
    private val wakeReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == TelephonyManager.ACTION_PHONE_STATE_CHANGED) {
                worker.removeCallbacks(showCall)
                if (intent.getStringExtra(TelephonyManager.EXTRA_STATE) == TelephonyManager.EXTRA_STATE_RINGING) worker.postDelayed(showCall, CALL_RETRY_MS)
            } else worker.post { tick() }
        }
    }

    /** Volume buttons were used, or the sound moved to other speakers or earphones, which have their own volume. */
    private val volumeReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = limitVolume()
    }

    private fun limitVolume() {
        runCatching { prefs.lastState?.let { policy.applyMaxVolume(it.maxVolume) } }
            .onFailure { Log.w(TAG, "limitVolume failed", it) }
    }

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        policy = Policy(this)
        createChannels()
        startForegroundCompat(statusNotification("Starting…"))
        thread.start()
        worker = Handler(thread.looper)
        registerReceiver(wakeReceiver, IntentFilter(Intent.ACTION_SCREEN_ON).apply {
            addAction(Intent.ACTION_TIME_CHANGED)
            addAction(Intent.ACTION_TIMEZONE_CHANGED)
            addAction(TelephonyManager.ACTION_PHONE_STATE_CHANGED)
        })
        registerReceiver(volumeReceiver, IntentFilter("android.media.VOLUME_CHANGED_ACTION").apply {
            addAction("android.media.STREAM_DEVICES_CHANGED_ACTION")
        }, null, worker)
        worker.post { policy.grantOwnPermissions(); connect(); tick() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_REFRESH) worker.post { tick() }
        return START_STICKY
    }

    override fun onDestroy() {
        unregisterReceiver(wakeReceiver)
        unregisterReceiver(volumeReceiver)
        worker.removeCallbacksAndMessages(null)
        socket?.close(1000, null)
        thread.quitSafely()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // ---------- main loop ----------
    private val tickRunnable = Runnable { tick() }

    private fun tick() {
        worker.removeCallbacks(tickRunnable)
        if (!prefs.paired) {
            stopSelf()
            return
        }
        try {
            val today = LocalDate.now()
            val state = prefs.lastState
            val allowed = state?.allowedApps ?: emptySet()
            val used = if (policy.hasUsageAccess) Usage.minutesToday(this, policy.exemptPackages() + allowed, today) else 0.0
            val limit = state?.limitFor(today) ?: Double.MAX_VALUE
            val remaining = (limit - used).coerceAtLeast(0.0)
            val locked = state?.locked == true
            val waiting = state?.waiting() == true
            val blocked = waiting || locked || (state != null && remaining <= 0.0)

            prefs.usedMinutes = used
            prefs.remainingMinutes = remaining
            prefs.blocked = blocked

            policy.applyHidden(state?.blockedApps ?: emptySet())
            if (state != null && policy.applyHome(state.simpleHome)) goHome()
            policy.applyBlock(blocked, allowed)
            policy.applyWaitScreen(waiting)
            policy.applyBluetooth(state?.bluetooth != false)
            limitVolume()
            if (locked && !wasLocked) policy.lockScreen()
            if (blocked && !waiting && wasBlocked == false) showMainScreen()
            wasBlocked = blocked
            wasLocked = locked

            warnIfLow(today, remaining, blocked)
            sendUsage(today, used, waiting)
            sendApps()
            if (socket != null && prefs.pendingUpdateStatus != null) reportFinishedUpdate()
            notify(NOTIF_STATUS, statusNotification(statusText(state, remaining, locked, waiting)))
        } catch (e: Exception) {
            Log.e(TAG, "tick failed", e)
        }
        worker.postDelayed(tickRunnable, nextTickMs())
    }

    /** Every 20 seconds, but right on time when the phone opens or a new day starts. */
    private fun nextTickMs(): Long {
        val now = LocalTime.now()
        val untilMidnight = ChronoUnit.MILLIS.between(now, LocalTime.MAX) + 1
        val untilOpen = prefs.lastState?.openAt?.let { ChronoUnit.MILLIS.between(now, it) + 1 }?.takeIf { it > 0 }
        return listOfNotNull(TICK_MS, untilMidnight, untilOpen).min()
    }

    private fun statusText(state: ServerState?, remaining: Double, locked: Boolean, waiting: Boolean) = when {
        state == null -> "Connecting to server…"
        waiting -> "Phone is locked until ${state.openAtText()}"
        locked -> "Phone is locked"
        remaining <= 0 -> "Time's up! Play a game to earn more."
        else -> "${formatMinutes(remaining)} left today"
    }

    private fun warnIfLow(today: LocalDate, remaining: Double, blocked: Boolean) {
        if (blocked) return
        for (mark in WARN_AT_MINUTES) {
            val key = "$today:$mark"
            if (remaining <= mark && !prefs.warned(key)) {
                prefs.markWarned(key)
                notify(NOTIF_WARN, Notification.Builder(this, CH_WARN)
                    .setSmallIcon(R.drawable.ic_stat)
                    .setContentTitle("$mark minutes left")
                    .setContentText("Your phone time is almost up.")
                    .setContentIntent(openMainIntent())
                    .setAutoCancel(true)
                    .build())
                break
            }
        }
    }

    /** After switching home screens, show the new one right away. */
    private fun goHome() {
        runCatching {
            startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    private fun showMainScreen() {
        // Allowed for Device Owner apps even from the background
        runCatching { startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    // ---------- server connection ----------
    private fun connect() {
        if (!prefs.paired) return
        val wsUrl = prefs.serverUrl.replaceFirst(Regex("^http"), "ws") + "/ws/device?token=" + prefs.token
        socket = http.newWebSocket(Request.Builder().url(wsUrl).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                reconnectDelayMs = RECONNECT_MIN_MS
                prefs.online = true
                lastSentUsed = -1.0
                webSocket.send(JSONObject()
                    .put("type", "hello")
                    .put("appVersion", BuildConfigCompat.versionName(this@EnforcerService))
                    .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
                    .put("android", Build.VERSION.RELEASE)
                    .put("deviceOwner", policy.isDeviceOwner)
                    .put("usageAccess", policy.hasUsageAccess)
                    .toString())
                sentAppsKey = null
                sendApps()
                reportFinishedUpdate()
                worker.post { tick() }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (msg.optString("type")) {
                    "state" -> {
                        prefs.lastState = ServerState.from(msg)
                        worker.post { tick() }
                    }
                    "command" -> when (msg.optString("command")) {
                        "release" -> worker.post { release() }
                        "update" -> startUpdate(msg.optString("sha256"))
                    }
                }
            }

            // onClosed only comes after we close our side too
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = disconnected(code)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = disconnected(null)
        })
    }

    private fun disconnected(code: Int?) {
        prefs.online = false
        socket = null
        if (code == CLOSE_UNKNOWN_DEVICE) {
            // Removed from the panel: stop enforcing so the phone isn't stuck
            Log.w(TAG, "server no longer knows this device")
            worker.post { policy.unblockAll(); prefs.clearPairing(); stopSelf() }
            return
        }
        worker.postDelayed({ connect() }, reconnectDelayMs)
        reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(RECONNECT_MAX_MS)
    }

    /** Last app list sent to the panel; re-sent when apps are installed or removed. */
    @Volatile private var sentAppsKey: String? = null

    private fun sendApps() {
        val ws = socket ?: return
        val list = policy.launchableApps().filter { it.first != packageName }.sortedBy { it.first }
        val key = list.joinToString(",") { it.first }
        if (key == sentAppsKey) return
        val apps = JSONArray()
        list.forEach { apps.put(JSONObject().put("pkg", it.first).put("label", it.second)) }
        if (ws.send(JSONObject().put("type", "apps").put("apps", apps).toString())) sentAppsKey = key
    }

    private fun sendUsage(today: LocalDate, used: Double, waiting: Boolean) {
        val ws = socket ?: return
        if (used == lastSentUsed && waiting == lastSentWaiting) return
        if (ws.send(JSONObject().put("type", "usage").put("date", today.toString()).put("usedMinutes", used).put("waiting", waiting).toString())) {
            lastSentUsed = used
            lastSentWaiting = waiting
        }
    }

    // ---------- app updates ----------
    /** When the running update started (0 = none). A stuck attempt stops blocking new ones after 6 minutes. */
    @Volatile private var updateStartedAt = 0L

    private fun startUpdate(sha256: String) {
        val now = System.currentTimeMillis()
        if (updateStartedAt != 0L && now - updateStartedAt < 6 * 60 * 1000L) return
        updateStartedAt = now
        thread(name = "earntime-update") {
            try { Updater.run(this, sha256) { status, message -> reportUpdate(status, message) } }
            finally { if (updateStartedAt == now) updateStartedAt = 0L }
        }
    }

    private fun reportUpdate(status: String, message: String) {
        val sent = socket?.send(JSONObject().put("type", "update_status").put("status", status).put("message", message).toString()) == true
        if (!sent) prefs.pendingUpdateStatus = "$status|$message"
    }

    /** After a restart: tell the server how the last update went. */
    private fun reportFinishedUpdate() {
        val from = prefs.updateFromVersion
        val info = packageManager.getPackageInfo(packageName, 0)
        if (from >= 0 && info.longVersionCode > from) {
            prefs.updateFromVersion = -1
            prefs.pendingUpdateStatus = null
            reportUpdate("done", "now v${info.versionName}")
            return
        }
        prefs.pendingUpdateStatus?.let {
            prefs.pendingUpdateStatus = null
            reportUpdate(it.substringBefore('|'), it.substringAfter('|', ""))
        }
    }

    private fun release() {
        policy.release()
        prefs.clearPairing()
        socket?.close(1000, "released")
        stopSelf()
    }

    // ---------- notifications ----------
    private fun createChannels() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_STATUS, "Time left", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CH_WARN, "Time warnings", NotificationManager.IMPORTANCE_HIGH))
    }

    private fun openMainIntent() = PendingIntent.getActivity(
        this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun statusNotification(text: String) = Notification.Builder(this, CH_STATUS)
        .setSmallIcon(R.drawable.ic_stat)
        .setContentTitle("EarnTime")
        .setContentText(text)
        .setContentIntent(openMainIntent())
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .build()

    private fun notify(id: Int, n: Notification) = getSystemService(NotificationManager::class.java).notify(id, n)

    private fun startForegroundCompat(n: Notification) {
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIF_STATUS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(NOTIF_STATUS, n)
    }

    companion object {
        private const val TAG = "EarnTime"
        private const val CALL_RETRY_MS = 1_000L
        private const val TICK_MS = 20_000L
        private const val RECONNECT_MIN_MS = 2_000L
        private const val RECONNECT_MAX_MS = 60_000L
        private const val CLOSE_UNKNOWN_DEVICE = 4001
        private val WARN_AT_MINUTES = listOf(5, 10)
        private const val CH_STATUS = "status"
        private const val CH_WARN = "warnings"
        private const val NOTIF_STATUS = 1
        private const val NOTIF_WARN = 2
        const val ACTION_REFRESH = "com.earntime.app.REFRESH"

        fun start(context: Context) {
            if (!Prefs(context).paired) return
            context.startForegroundService(Intent(context, EnforcerService::class.java))
        }

        fun refresh(context: Context) {
            if (!Prefs(context).paired) return
            context.startForegroundService(Intent(context, EnforcerService::class.java).setAction(ACTION_REFRESH))
        }
    }
}

fun formatMinutes(minutes: Double): String {
    val m = ceil(minutes).toInt()
    val h = m / 60
    return if (h > 0) "$h h ${m % 60} min" else "$m min"
}

object BuildConfigCompat {
    fun versionName(context: Context): String =
        runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }.getOrNull() ?: "?"
}
