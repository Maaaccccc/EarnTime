package com.earntime.app

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.PowerManager
import java.time.LocalDate
import java.time.ZoneId

/** Counts today's screen time from the system's usage events. */
object Usage {
    /**
     * Minutes spent today in apps that are not [skip]ped. Only time with an app in the
     * foreground counts; screen off or the lock screen ends the current session.
     */
    fun minutesToday(context: Context, skip: Set<String>, today: LocalDate = LocalDate.now()): Double {
        val usm = context.getSystemService(UsageStatsManager::class.java)
        val start = today.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val now = System.currentTimeMillis()
        val events = usm.queryEvents(start, now)
        val e = UsageEvents.Event()

        var fgPkg: String? = null
        var fgClass: String? = null
        var fgStart = 0L
        var total = 0L
        fun close(at: Long) {
            val pkg = fgPkg ?: return
            if (pkg !in skip) total += (at - fgStart).coerceAtLeast(0)
            fgPkg = null
        }

        while (events.hasNextEvent()) {
            events.getNextEvent(e)
            when (e.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> {
                    if (e.packageName != fgPkg) {
                        close(e.timeStamp)
                        fgPkg = e.packageName
                        fgStart = e.timeStamp
                    }
                    fgClass = e.className
                }
                // Only the screen that is in front can end the session. ACTIVITY_STOPPED is ignored on
                // purpose: when an app moves from one screen to another (splash -> main), the old screen's
                // STOPPED arrives after the new one's RESUMED and would stop the count while the app is open.
                UsageEvents.Event.ACTIVITY_PAUSED ->
                    if (e.packageName == fgPkg && e.className == fgClass) close(e.timeStamp)
                UsageEvents.Event.SCREEN_NON_INTERACTIVE,
                UsageEvents.Event.KEYGUARD_SHOWN,
                UsageEvents.Event.DEVICE_SHUTDOWN -> close(e.timeStamp)
            }
        }
        val interactive = context.getSystemService(PowerManager::class.java).isInteractive
        if (interactive) close(now)
        return total / 60_000.0
    }
}
