package com.earntime.app

import android.Manifest
import android.app.AppOpsManager
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process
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

    /** Unsuspend and unhide anything we may have touched, and restore the normal home screen. */
    fun unblockAll() {
        if (!isDeviceOwner) return
        setSuspended(launchableApps().map { it.first }.toSet(), false)
        suspended = emptySet()
        applyHidden(emptySet())
        applyHome(false)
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
    }

    /** Give up all control so the app can be uninstalled. */
    fun release() {
        unblockAll()
        if (isDeviceOwner) runCatching { dpm.clearDeviceOwnerApp(context.packageName) }
    }

    fun usageAccessIntent() = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    companion object {
        private const val TAG = "EarnTime"
    }
}
