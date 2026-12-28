package com.earntime.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.PowerManager
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Downloads the APK from the server and installs it silently (allowed because we're Device Owner).
 * Refuses anything that isn't EarnTime, isn't newer, or doesn't match the server's SHA-256.
 * Android itself also refuses an APK signed with a different key.
 */
object Updater {
    private const val TAG = "EarnTime"
    // callTimeout caps the whole download (including DNS), so a stalled network can't hang it forever
    private val http = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(1, TimeUnit.MINUTES)
        .callTimeout(5, TimeUnit.MINUTES)
        .build()

    fun run(context: Context, expectedSha256: String, report: (status: String, message: String) -> Unit) {
        val prefs = Prefs(context)
        val apk = File(context.cacheDir, "update.apk")
        // Keep the CPU awake while updating, even with the screen off
        val wake = context.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "EarnTime:update")
        wake.acquire(6 * 60 * 1000L)
        try {
            report("downloading", "")
            val req = Request.Builder().url("${prefs.serverUrl}/api/device/update.apk")
                .header("Authorization", "Bearer ${prefs.token}").build()
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) error("download failed (HTTP ${res.code})")
                apk.outputStream().use { out -> res.body!!.byteStream().copyTo(out) }
            }

            val sha = sha256(apk)
            if (!sha.equals(expectedSha256, ignoreCase = true)) error("download corrupted (hash mismatch)")

            val pm = context.packageManager
            val info = pm.getPackageArchiveInfo(apk.path, 0) ?: error("not a valid APK")
            if (info.packageName != context.packageName) error("APK is ${info.packageName}, not EarnTime")
            val current = pm.getPackageInfo(context.packageName, 0)
            if (info.longVersionCode <= current.longVersionCode) {
                error("APK is v${info.versionName} (${info.longVersionCode}), phone already has v${current.versionName} (${current.longVersionCode})")
            }

            report("installing", "v${current.versionName} → v${info.versionName}")
            prefs.updateFromVersion = current.longVersionCode
            install(context, apk)
        } catch (e: Exception) {
            Log.w(TAG, "update failed", e)
            apk.delete()
            report("failed", e.message ?: e.javaClass.simpleName)
        } finally {
            if (wake.isHeld) wake.release()
        }
    }

    private fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            session.openWrite("earntime.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val intent = Intent(context, UpdateResultReceiver::class.java)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            session.commit(PendingIntent.getBroadcast(context, sessionId, intent, flags).intentSender)
        }
        // On success Android replaces the app and restarts it (MY_PACKAGE_REPLACED -> BootReceiver)
    }

    private fun sha256(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}

/** Receives the install result. Success usually isn't seen here: the app gets restarted instead. */
class UpdateResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = Prefs(context)
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                // Only happens if we're not Device Owner: show Android's install prompt
                @Suppress("DEPRECATION")
                (intent.getParcelableExtra(Intent.EXTRA_INTENT) as? Intent)?.let {
                    context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
            else -> {
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "install failed ($status)"
                prefs.updateFromVersion = -1
                prefs.pendingUpdateStatus = "failed|$msg"
                EnforcerService.refresh(context)
            }
        }
    }
}
