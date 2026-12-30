package com.earntime.app

import android.content.Context
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Everything the app remembers between restarts. */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("earntime", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("server", "") ?: ""
        set(v) = sp.edit().putString("server", v.trimEnd('/')).apply()

    var token: String
        get() = sp.getString("token", "") ?: ""
        set(v) = sp.edit().putString("token", v).apply()

    var deviceName: String
        get() = sp.getString("name", "") ?: ""
        set(v) = sp.edit().putString("name", v).apply()

    val paired get() = serverUrl.isNotEmpty() && token.isNotEmpty()

    /** Last state pushed by the server, so limits still apply when offline. */
    var lastState: ServerState?
        get() = sp.getString("state", null)?.let { runCatching { ServerState.from(JSONObject(it)) }.getOrNull() }
        set(v) = sp.edit().putString("state", v?.json?.toString()).apply()

    /** Latest numbers computed by the service, shown by MainActivity. */
    var usedMinutes: Double
        get() = sp.getFloat("used", 0f).toDouble()
        set(v) = sp.edit().putFloat("used", v.toFloat()).apply()

    var remainingMinutes: Double
        get() = sp.getFloat("remaining", 0f).toDouble()
        set(v) = sp.edit().putFloat("remaining", v.toFloat()).apply()

    var blocked: Boolean
        get() = sp.getBoolean("blocked", false)
        set(v) = sp.edit().putBoolean("blocked", v).apply()

    var online: Boolean
        get() = sp.getBoolean("online", false)
        set(v) = sp.edit().putBoolean("online", v).apply()

    /** Version we were on when an update install started; -1 when no update is in progress. */
    var updateFromVersion: Long
        get() = sp.getLong("updateFrom", -1)
        set(v) = sp.edit().putLong("updateFrom", v).apply()

    /** Update status ("status|message") waiting to be sent once the server connection is up. */
    var pendingUpdateStatus: String?
        get() = sp.getString("updatePending", null)
        set(v) = sp.edit().putString("updatePending", v).apply()

    /** Warning thresholds already shown today, e.g. "2026-12-26:10". */
    fun warned(key: String) = sp.getBoolean("warn:$key", false)
    fun markWarned(key: String) = sp.edit().putBoolean("warn:$key", true).apply()

    fun clearPairing() {
        sp.edit().clear().apply()
    }
}

data class ServerState(
    val date: String,
    val dailyMinutes: Double,
    val minutesPerGame: Int,
    val limitMinutes: Double,
    val locked: Boolean,
    val openAt: LocalTime?,
    val openedToday: Boolean,
    val bluetooth: Boolean,
    val maxVolume: Int,
    val allowedApps: Set<String>,
    val blockedApps: Set<String>,
    val simpleHome: Boolean,
    val homeApps: List<String>,
    val json: JSONObject,
) {
    /** Today's limit. On a new day without contact we fall back to the daily allowance. */
    fun limitFor(today: LocalDate) = if (date == today.toString()) limitMinutes else dailyMinutes

    /** True from midnight until the opening time, unless the panel opened the phone early today. */
    fun waiting() =
        openAt != null && LocalTime.now() < openAt && !(openedToday && date == LocalDate.now().toString())

    /** The opening time as shown to people, e.g. "3:00 PM". */
    fun openAtText(): String = openAt?.format(DateTimeFormatter.ofPattern("h:mm a", Locale.US)).orEmpty()

    companion object {
        private fun strings(o: JSONObject, key: String): Set<String> {
            val arr = o.optJSONArray(key) ?: return emptySet()
            return (0 until arr.length()).map { arr.getString(it) }.toSet()
        }

        fun from(o: JSONObject): ServerState {
            return ServerState(
                date = o.optString("date"),
                dailyMinutes = o.optDouble("dailyMinutes", 0.0),
                minutesPerGame = o.optInt("minutesPerGame", 0),
                limitMinutes = o.optDouble("limitMinutes", 0.0),
                locked = o.optBoolean("locked", false),
                openAt = runCatching { LocalTime.parse(o.optString("openAt")) }.getOrNull(),
                openedToday = o.optBoolean("openedToday", false),
                bluetooth = o.optBoolean("bluetooth", true),
                maxVolume = o.optInt("maxVolume", 100),
                allowedApps = strings(o, "allowedApps"),
                blockedApps = strings(o, "blockedApps"),
                simpleHome = o.optBoolean("simpleHome", false),
                homeApps = strings(o, "homeApps").toList(),
                json = o,
            )
        }
    }
}
