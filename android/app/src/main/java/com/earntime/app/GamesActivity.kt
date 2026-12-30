package com.earntime.app

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.WindowInsets
import android.widget.FrameLayout
import java.util.Locale

/** Shows the games webapp from the server. Stays usable even when other apps are blocked. */
class GamesActivity : Activity() {
    private lateinit var web: WebView
    private var tts: TextToSpeech? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = Prefs(this)
        val server = Uri.parse(prefs.serverUrl)

        // WebView has no speechSynthesis, so games call EarnTimeAndroid.speak() instead
        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) tts?.apply { language = Locale.getDefault(); setSpeechRate(0.85f) }
        }

        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            // Games come from the server; always load the latest version, never an old saved copy
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            clearCache(true)
            addJavascriptInterface(Bridge(), "EarnTimeAndroid")
            webViewClient = object : WebViewClient() {
                // Keep the kid inside the games: ignore links to other sites
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                    request.url.host != server.host
            }
        }
        // Android 15+ draws apps under the status/navigation bars; pad a container
        // (WebView ignores its own padding) so the games stay clear of them
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#F6F3EE"))
            addView(web)
        }
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener { v, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            }
        }
        setContentView(root)
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl("${prefs.serverUrl}/games/#token=${prefs.token}")
    }

    override fun onResume() {
        super.onResume()
        WaitActivity.showIfWaiting(this)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else finish()
    }

    override fun onDestroy() {
        tts?.shutdown()
        web.destroy()
        super.onDestroy()
    }

    inner class Bridge {
        @JavascriptInterface
        fun speak(text: String) {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "earntime")
        }
    }
}
