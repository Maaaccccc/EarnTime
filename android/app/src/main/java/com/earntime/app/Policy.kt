package com.earntime.app

import android.Manifest
import android.app.ActivityManager
import android.app.ActivityOptions
import android.app.AppOpsManager
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.telecom.TelecomManager
import android.util.Log

class AdminReceiver : DeviceAdminReceiver() {
    override fun onEnabled(context: Context, intent: Intent) {
        Policy(context).grantOwnPermissions()
        EnforcerService.start(context)
    }
}

/** Wraps the Device Owner calls that actually block and unblock apps. */
class Policy(private val context: Context) {
    private val dpm = context.getSystemService(DevicePolicyManager::class.java)
    private val pm = context.packageManager
    private val admin = ComponentName(context, AdminReceiver::class.java)

    val isDeviceOwner get() = dpm.isDeviceOwnerApp(context.packageName)

    val hasUsageAccess: Boolean
        get() {
            val ops = context.getSystemService(AppOpsManager::class.java)
            val mode = ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
            return mode == AppOpsManager.MODE_ALLOWED
        }

    /** Apps that are never blocked and whose time never counts. */
    fun exemptPackages(): Set<String> {
        val set = mutableSetOf(context.packageName, "com.android.settings", "com.android.systemui")
        homePackages().forEach { set += it }
        context.getSystemService(TelecomManager::class.java)?.defaultDialerPackage?.let { set += it }
        return set
    }

    private fun homePackages(): List<String> {
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        return pm.queryIntentActivities(home, PackageManager.MATCH_DEFAULT_ONLY).map { it.activityInfo.packageName }
    }

    /** Apps with a launcher icon, as (package, label). Includes apps we hid, so they can be unhidden. */
    fun launchableApps(): List<Pair<String, String>> {
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val flags = PackageManager.MATCH_DISABLED_COMPONENTS or PackageManager.MATCH_UNINSTALLED_PACKAGES
        return pm.queryIntentActivities(launcher, flags)
            .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
            .distinctBy { it.first }
    }

    /** What we suspended last time; null = unknown (fresh start), so sync everything once. */
    private var suspended: Set<String>? = null

    /**
     * Suspend every launchable app except the exempt and allowed ones (blocked = true),
     * or lift all suspensions (blocked = false). Suspended apps show a system "paused" dialog.
     */
    fun applyBlock(blocked: Boolean, allowed: Set<String>) {
        if (!isDeviceOwner) return
        val target = if (blocked) {
            val keep = exemptPackages() + allowed
            launchableApps().map { it.first }.filter { it !in keep }.toSet()
        } else emptySet()
        val current = suspended
        if (target == current) return

        val toUnsuspend = (current ?: launchableApps().map { it.first }.toSet()) - target
        if (toUnsuspend.isNotEmpty()) setSuspended(toUnsuspend, false)
        // Re-suspending everything in target is cheap and also covers newly installed apps
        val failed = if (target.isNotEmpty()) setSuspended(target, true) else emptySet()
        suspended = target - failed
    }

    /** What we hid last time; null = unknown (fresh start), so check every app once. */
    private var hidden: Set<String>? = null

    /** Hide the always-blocked apps completely (like uninstalled) and unhide everything else. */
    fun applyHidden(blocked: Set<String>) {
        if (!isDeviceOwner) return
        val target = blocked - exemptPackages()
        if (target == hidden) return
        for (pkg in launchableApps().map { it.first }.toSet() + target) {
            val want = pkg in target
            runCatching {
                if (dpm.isApplicationHidden(admin, pkg) != want) dpm.setApplicationHidden(admin, pkg, want)
            }.onFailure { Log.w(TAG, "setApplicationHidden($pkg, $want) failed", it) }
        }
        hidden = target
    }

    /** Whether our simple home screen is in charge; null = unknown (fresh start). */
    private var simpleHome: Boolean? = null

    /**
     * Make EarnTime's HomeActivity the phone's home screen (or give it back to the original launcher).
     * Returns true if it changed.
     */
    fun applyHome(enabled: Boolean): Boolean {
        if (!isDeviceOwner || simpleHome == enabled) return false
        val home = ComponentName(context, HomeActivity::class.java)
        if (enabled) {
            pm.setComponentEnabledSetting(home, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
            val filter = IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            }
            dpm.addPersistentPreferredActivity(admin, filter, home)
        } else {
            dpm.clearPackagePersistentPreferredActivities(admin, context.packageName)
            pm.setComponentEnabledSetting(home, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
        }
        val changed = simpleHome != null
        simpleHome = enabled
        return changed
    }

    /** Whether the black waiting screen is in charge; null = unknown (fresh start). */
    private var waitScreen: Boolean? = null

    /**
     * Lock the whole phone to WaitActivity: no home button, no other apps, no notifications.
     * Only the packages that handle calls may come on top of it. Turning it off closes the screen.
     */
    fun applyWaitScreen(enabled: Boolean) {
        if (!isDeviceOwner) return
        if (!enabled) {
            if (waitScreen != false) dpm.setLockTaskPackages(admin, emptyArray())
            waitScreen = false
            return
        }
        val inCharge = context.getSystemService(ActivityManager::class.java).lockTaskModeState == ActivityManager.LOCK_TASK_MODE_LOCKED
        if (waitScreen != true || !inCharge) {
            // The power menu stays, so the phone can be turned off
            dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS)
            // After a restart Android forgets the list but ignores setting the same one again, so clear it first
            if (!inCharge) dpm.setLockTaskPackages(admin, emptyArray())
            dpm.setLockTaskPackages(admin, (callPackages() + context.packageName).toTypedArray())
            waitScreen = true
        }
        // The call app may have been left open after a call; come back once no call is going on
        val awayTooLong = WaitActivity.hiddenSince.let { it != 0L && SystemClock.elapsedRealtime() - it > AWAY_LIMIT_MS } &&
            context.getSystemService(AudioManager::class.java).mode == AudioManager.MODE_NORMAL
        if (!inCharge || awayTooLong) {
            context.startActivity(
                Intent(context, WaitActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                ActivityOptions.makeBasic().setLockTaskEnabled(true).toBundle())
        }
    }

    /** The waiting screen hides call notifications, so bring up the full call screen instead. */
    fun showIncomingCall() {
        runCatching { context.getSystemService(TelecomManager::class.java)?.showInCallScreen(false) }
            .onFailure { Log.w(TAG, "showInCallScreen failed", it) }
    }

    /** System apps that show the call screen and the emergency dialer. */
    private fun callPackages(): Set<String> {
        val inCall = pm.queryIntentServices(Intent("android.telecom.InCallService"), PackageManager.MATCH_SYSTEM_ONLY)
            .map { it.serviceInfo.packageName }
        val dialer = context.getSystemService(TelecomManager::class.java)?.defaultDialerPackage
        return (inCall + listOfNotNull(dialer) + listOf("com.android.phone", "com.android.server.telecom")).toSet()
    }

    /** Whether Bluetooth may be used; null = unknown (fresh start). */
    private var bluetooth: Boolean? = null

    /** Not allowed: Android turns Bluetooth off and nobody can turn it on from the phone. */
    fun applyBluetooth(allowed: Boolean) {
        if (!isDeviceOwner || bluetooth == allowed) return
        if (allowed) dpm.clearUserRestriction(admin, UserManager.DISALLOW_BLUETOOTH)
        else dpm.addUserRestriction(admin, UserManager.DISALLOW_BLUETOOTH)
        bluetooth = allowed
    }

    /** Android has no volume limit, so turn the media volume back down when it is above the maximum. */
    fun applyMaxVolume(percent: Int) {
        if (percent >= 100) return
        val audio = context.getSystemService(AudioManager::class.java)
        val max = (audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) * percent / 100).coerceAtLeast(1)
        if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) > max) audio.setStreamVolume(AudioManager.STREAM_MUSIC, max, 0)
    }

    /** Unsuspend and unhide anything we may have touched, and restore the normal home screen. */
    fun unblockAll() {
        if (!isDeviceOwner) return
        setSuspended(launchableApps().map { it.first }.toSet(), false)
        suspended = emptySet()
        applyHidden(emptySet())
        applyHome(false)
        applyWaitScreen(false)
        applyBluetooth(true)
    }

    private fun setSuspended(pkgs: Set<String>, value: Boolean): Set<String> = try {
        dpm.setPackagesSuspended(admin, pkgs.toTypedArray(), value).toSet()
    } catch (e: Exception) {
        Log.w(TAG, "setPackagesSuspended($value) failed", e)
        pkgs
    }

    fun lockScreen() {
        if (isDeviceOwner) runCatching { dpm.lockNow() }
    }

    /** Device Owner can grant its own runtime permissions; usage access still needs adb or Settings. */
    fun grantOwnPermissions() {
        if (!isDeviceOwner) return
        if (Build.VERSION.SDK_INT >= 33) {
            dpm.setPermissionGrantState(admin, context.packageName, Manifest.permission.POST_NOTIFICATIONS,
                DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
        }
        // To notice incoming calls while the waiting screen is up
        dpm.setPermissionGrantState(admin, context.packageName, Manifest.permission.READ_PHONE_STATE,
            DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
    }

    /** Give up all control so the app can be uninstalled. */
    fun release() {
        unblockAll()
        if (isDeviceOwner) runCatching { dpm.clearDeviceOwnerApp(context.packageName) }
    }

    fun usageAccessIntent() = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    companion object {
        private const val TAG = "EarnTime"
        private const val AWAY_LIMIT_MS = 60_000L
    }
}
