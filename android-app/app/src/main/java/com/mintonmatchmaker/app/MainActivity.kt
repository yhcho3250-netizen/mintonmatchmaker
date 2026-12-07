package com.mintonmatchmaker.app

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.Locale

class MainActivity : AppCompatActivity() {

    companion object {
        private const val THEME_PREFS = "minton_theme_prefs"
        private const val KEY_THEME_MODE = "theme_mode"
        private const val KEY_STATUS_BAR_COLOR = "status_bar_color"
        private const val KEY_NAV_BAR_COLOR = "nav_bar_color"
        private const val KEY_IS_LIGHT_BARS = "is_light_bars"

        private const val DARK_BAR_HEX = "#020617"
        private const val DARK_PAGE_HEX = "#020617"
        private const val NIGHT_BAR_HEX = "#f8fafc"
        private const val NIGHT_PAGE_HEX = "#f1f5f9"
        private const val NIGHT_SPLASH_HEX = "#ffffff"

        private const val SPLASH_FAILSAFE_MS = 4500L
        private const val SPLASH_PAGE_FINISH_FALLBACK_MS = 1600L
        private const val SPLASH_FADE_MS = 220L
    }

    private lateinit var rootLayout: FrameLayout
    private lateinit var splashOverlay: FrameLayout
    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var lastBackPressedAt: Long = 0L
    private var exitToast: Toast? = null
    private var isSplashDismissed: Boolean = false
    private var isPageLoaded: Boolean = false
    private val mainHandler = Handler(Looper.getMainLooper())
    private val splashFailsafeRunnable = Runnable { dismissSplashOverlay() }

    private var currentStatusBarColor: Int = Color.parseColor(DARK_BAR_HEX)
    private var currentNavBarColor: Int = Color.parseColor(DARK_BAR_HEX)
    private var currentIsLightBars: Boolean = false

    @Volatile private var insetTopCss: Float = 0f
    @Volatile private var insetBottomCss: Float = 0f
    @Volatile private var insetLeftCss: Float = 0f
    @Volatile private var insetRightCss: Float = 0f
    @Volatile private var imeBottomCss: Float = 0f

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            filePathCallback?.onReceiveValue(uris)
            filePathCallback = null
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        val splashScreen = installSplashScreen()
        splashScreen.setKeepOnScreenCondition { false }
        splashScreen.setOnExitAnimationListener { splashScreenView ->
            // Instant 0ms handoff to MainActivity's identical full-screen loading overlay (no double splash)
            splashScreenView.remove()
        }
        super.onCreate(savedInstanceState)

        // True edge-to-edge across Android 7..15+ (content flows smoothly behind transparent status & nav bars)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        val prefs = getSharedPreferences(THEME_PREFS, Context.MODE_PRIVATE)
        val savedMode = prefs.getString(KEY_THEME_MODE, "dark") ?: "dark"
        val defaultBarHex = if (savedMode == "night") NIGHT_BAR_HEX else DARK_BAR_HEX
        val savedStatusHex = prefs.getString(KEY_STATUS_BAR_COLOR, defaultBarHex) ?: defaultBarHex
        val savedNavHex = prefs.getString(KEY_NAV_BAR_COLOR, defaultBarHex) ?: defaultBarHex
        val savedIsLight = prefs.getBoolean(KEY_IS_LIGHT_BARS, savedMode == "night")

        window.setBackgroundDrawableResource(
            if (savedIsLight) R.drawable.splash_window_bg_light else R.drawable.splash_window_bg_dark
        )

        val initialSplashBgColor = Color.parseColor(if (savedIsLight) NIGHT_SPLASH_HEX else DARK_PAGE_HEX)

        rootLayout = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(initialSplashBgColor)
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(initialSplashBgColor)
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.setSupportMultipleWindows(false)
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.userAgentString = "${settings.userAgentString} MintonMatchMakerApp/1.0"

            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
            syncThemeCookie(isNightMode = savedIsLight)

            addJavascriptInterface(AndroidAppBridge(), "AndroidBridge")

            webViewClient = object : WebViewClient() {
                override fun onPageStarted(
                    view: WebView,
                    url: String?,
                    favicon: android.graphics.Bitmap?
                ) {
                    super.onPageStarted(view, url, favicon)
                    isPageLoaded = false
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    super.onPageFinished(view, url)
                    isPageLoaded = true
                    pushSystemInsetsToWebView()
                    view.evaluateJavascript(
                        "window.__syncAndroidSystemBars && window.__syncAndroidSystemBars();",
                        null
                    )
                    mainHandler.postDelayed({ dismissSplashOverlay() }, SPLASH_PAGE_FINISH_FALLBACK_MS)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val uri = request.url
                    val urlString = uri.toString()

                    if (urlString.startsWith("intent://")) {
                        return handleIntentUri(urlString)
                    }

                    if (
                        urlString.contains("apk_google_auth=") ||
                        urlString.contains("/api/backup-browser-save/")
                    ) {
                        openInCustomTabOrBrowser(uri)
                        return true
                    }

                    val baseHost = Uri.parse(BuildConfig.APP_BASE_URL).host
                    if (uri.host == baseHost) {
                        return false
                    }

                    if (uri.scheme == "https" || uri.scheme == "http") {
                        openInCustomTabOrBrowser(uri)
                        return true
                    }

                    return false
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onCloseWindow(window: WebView?) {
                    performAppExit()
                }

                override fun onShowFileChooser(
                    webView: WebView,
                    filePathCallback: ValueCallback<Array<Uri>>,
                    fileChooserParams: FileChooserParams
                ): Boolean {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = filePathCallback
                    return try {
                        fileChooserLauncher.launch(fileChooserParams.createIntent())
                        true
                    } catch (_: ActivityNotFoundException) {
                        this@MainActivity.filePathCallback = null
                        false
                    }
                }
            }
        }

        val density = resources.displayMetrics.density
        val splashSizePx = (224 * density).toInt()
        val splashImageView = ImageView(this).apply {
            setImageResource(R.drawable.splash_loading_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
            adjustViewBounds = true
            contentDescription = getString(R.string.app_name)
            layoutParams = FrameLayout.LayoutParams(splashSizePx, splashSizePx, Gravity.CENTER)
        }

        splashOverlay = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor(if (savedIsLight) NIGHT_SPLASH_HEX else DARK_PAGE_HEX))
            isClickable = true
            isFocusable = true
            addView(splashImageView)
        }

        rootLayout.addView(webView)
        rootLayout.addView(splashOverlay)
        setContentView(rootLayout)

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { view, windowInsets ->
            val sysBars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime())
            val scale = resources.displayMetrics.density.coerceAtLeast(1f)

            insetTopCss = sysBars.top / scale
            insetBottomCss = if (imeVisible) 0f else sysBars.bottom / scale
            insetLeftCss = sysBars.left / scale
            insetRightCss = sysBars.right / scale
            imeBottomCss = if (imeVisible) imeInsets.bottom / scale else 0f

            // Keep top & bottom 100% edge-to-edge; only pad bottom when software keyboard is open
            val bottomPadding = if (imeVisible) imeInsets.bottom else 0
            if (view.paddingBottom != bottomPadding || view.paddingTop != 0 || view.paddingLeft != 0 || view.paddingRight != 0) {
                view.setPadding(0, 0, 0, bottomPadding)
            }

            pushSystemInsetsToWebView()
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootLayout)

        applySystemBarAppearance(
            statusBarHex = savedStatusHex,
            navBarHex = savedNavHex,
            isLightBars = savedIsLight,
            mode = savedMode,
            persist = false
        )

        mainHandler.postDelayed(splashFailsafeRunnable, SPLASH_FAILSAFE_MS)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (isFinishing || isDestroyed) return
                    if (isPageLoaded && ::webView.isInitialized) {
                        webView.evaluateJavascript(
                            "(function(){try{if(typeof window.__mintonHandleBackPress==='function'){return window.__mintonHandleBackPress()?'handled':'unhandled';}}catch(e){}return 'no_handler';})();"
                        ) { rawResult ->
                            if (isFinishing || isDestroyed) return@evaluateJavascript
                            val normalized = rawResult?.trim()?.trim('"')
                            if (normalized == "handled") {
                                lastBackPressedAt = 0L
                            } else {
                                handleNativeBackFallback()
                            }
                        }
                    } else {
                        handleNativeBackFallback()
                    }
                }
            }
        )

        val initialUrl = resolveStartUrl(intent)
        webView.loadUrl(initialUrl)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::rootLayout.isInitialized) {
            ViewCompat.requestApplyInsets(rootLayout)
        }
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = currentIsLightBars
        controller.isAppearanceLightNavigationBars = currentIsLightBars

        val orientationLabel =
            if (newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE) "landscape" else "portrait"
        if (::webView.isInitialized && isPageLoaded) {
            webView.post {
                pushSystemInsetsToWebView()
                webView.evaluateJavascript(
                    "window.__onAndroidOrientationChange && window.__onAndroidOrientationChange('$orientationLabel'); window.__syncAndroidSystemBars && window.__syncAndroidSystemBars();",
                    null
                )
            }
        }
    }

    private fun handleNativeBackFallback() {
        if (isFinishing || isDestroyed) return
        if (::webView.isInitialized && webView.canGoBack()) {
            lastBackPressedAt = 0L
            webView.goBack()
            return
        }
        val now = System.currentTimeMillis()
        if (lastBackPressedAt > 0L && now - lastBackPressedAt <= 2200L) {
            lastBackPressedAt = 0L
            performAppExit()
        } else {
            lastBackPressedAt = now
            exitToast?.cancel()
            exitToast = Toast.makeText(
                this@MainActivity,
                "종료하시려면 다시 누르세요",
                Toast.LENGTH_SHORT
            )
            exitToast?.show()
        }
    }

    private fun performAppExit() {
        if (isFinishing || isDestroyed) return
        exitToast?.cancel()
        exitToast = null
        mainHandler.removeCallbacksAndMessages(null)
        if (::webView.isInitialized) {
            webView.stopLoading()
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            finishAndRemoveTask()
        } else {
            finishAffinity()
        }
    }

    override fun onDestroy() {
        exitToast?.cancel()
        exitToast = null
        mainHandler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun pushSystemInsetsToWebView() {
        if (!::webView.isInitialized || !isPageLoaded) return
        val js = String.format(
            Locale.US,
            "window.__setAndroidSystemInsets && window.__setAndroidSystemInsets(%.2f, %.2f, %.2f, %.2f, %.2f);",
            insetTopCss,
            insetBottomCss,
            insetLeftCss,
            insetRightCss,
            imeBottomCss
        )
        webView.post {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun syncThemeCookie(isNightMode: Boolean) {
        try {
            val mode = if (isNightMode) "night" else "dark"
            val cm = CookieManager.getInstance()
            val secureAttr = if (BuildConfig.APP_BASE_URL.startsWith("https://")) "; Secure" else ""
            cm.setCookie(
                BuildConfig.APP_BASE_URL,
                "minton_theme=$mode; Path=/; Max-Age=31536000; SameSite=Lax$secureAttr"
            )
            cm.flush()
        } catch (_: Exception) {
            // Ignore WebView CookieManager errors
        }
    }

    private fun dismissSplashOverlay() {
        if (isSplashDismissed) return
        isSplashDismissed = true
        mainHandler.removeCallbacks(splashFailsafeRunnable)
        val activePageBgColor = Color.parseColor(if (currentIsLightBars) NIGHT_PAGE_HEX else DARK_PAGE_HEX)
        if (::rootLayout.isInitialized) {
            rootLayout.setBackgroundColor(activePageBgColor)
        }
        if (::webView.isInitialized) {
            webView.setBackgroundColor(activePageBgColor)
        }
        if (!::splashOverlay.isInitialized || splashOverlay.visibility != View.VISIBLE) return
        splashOverlay.animate()
            .alpha(0f)
            .setDuration(SPLASH_FADE_MS)
            .withEndAction {
                splashOverlay.visibility = View.GONE
            }
            .start()
    }

    @Suppress("DEPRECATION")
    private fun applySystemBarAppearance(
        statusBarHex: String,
        navBarHex: String,
        isLightBars: Boolean,
        mode: String,
        persist: Boolean = true
    ) {
        val isNightMode = mode == "night" || isLightBars
        val fallbackBarColor = Color.parseColor(if (isNightMode) NIGHT_BAR_HEX else DARK_BAR_HEX)
        val statusColor = runCatching { Color.parseColor(statusBarHex) }.getOrDefault(fallbackBarColor)
        val navColor = runCatching { Color.parseColor(navBarHex) }.getOrDefault(fallbackBarColor)
        val pageBgColor = Color.parseColor(if (isNightMode) NIGHT_PAGE_HEX else DARK_PAGE_HEX)
        val splashBgColor = Color.parseColor(if (isNightMode) NIGHT_SPLASH_HEX else DARK_PAGE_HEX)

        currentStatusBarColor = statusColor
        currentNavBarColor = navColor
        currentIsLightBars = isNightMode

        val activeSurfaceBg = if (isSplashDismissed) pageBgColor else splashBgColor
        rootLayout.setBackgroundColor(activeSurfaceBg)
        webView.setBackgroundColor(activeSurfaceBg)
        if (::splashOverlay.isInitialized && !isSplashDismissed) {
            splashOverlay.setBackgroundColor(splashBgColor)
        }

        // Keep status & navigation bars truly transparent so the web UI's frosted layers blend edge-to-edge
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.navigationBarDividerColor = Color.TRANSPARENT
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
            window.isStatusBarContrastEnforced = false
        }

        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = isNightMode
        controller.isAppearanceLightNavigationBars = isNightMode

        if (persist) {
            getSharedPreferences(THEME_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_THEME_MODE, if (isNightMode) "night" else "dark")
                .putString(KEY_STATUS_BAR_COLOR, statusBarHex)
                .putString(KEY_NAV_BAR_COLOR, navBarHex)
                .putBoolean(KEY_IS_LIGHT_BARS, isNightMode)
                .apply()
            syncThemeCookie(isNightMode = isNightMode)
            MintonApplication.syncAppNightMode(applicationContext, isAppNightLightMode = isNightMode)
            window.setBackgroundDrawableResource(
                if (isNightMode) R.drawable.splash_window_bg_light else R.drawable.splash_window_bg_dark
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val incoming = intent.data ?: return
        if (incoming.scheme == "mintonmatchmaker") {
            val query = incoming.encodedQuery?.let { "?$it" }.orEmpty()
            webView.loadUrl("${BuildConfig.APP_BASE_URL}/$query")
        } else if (incoming.scheme == "https" && incoming.host == Uri.parse(BuildConfig.APP_BASE_URL).host) {
            webView.loadUrl(incoming.toString())
        }
    }

    private fun resolveStartUrl(intent: Intent?): String {
        val data = intent?.data
        if (data != null && data.scheme == "https" && data.host == Uri.parse(BuildConfig.APP_BASE_URL).host) {
            return data.toString()
        }
        return BuildConfig.APP_BASE_URL
    }

    private fun openInCustomTabOrBrowser(uri: Uri) {
        try {
            val colorParams = CustomTabColorSchemeParams.Builder()
                .setToolbarColor(currentStatusBarColor)
                .setNavigationBarColor(currentNavBarColor)
                .setNavigationBarDividerColor(currentNavBarColor)
                .build()
            val customTabsIntent = CustomTabsIntent.Builder()
                .setShowTitle(true)
                .setColorScheme(
                    if (currentIsLightBars) {
                        CustomTabsIntent.COLOR_SCHEME_LIGHT
                    } else {
                        CustomTabsIntent.COLOR_SCHEME_DARK
                    }
                )
                .setDefaultColorSchemeParams(colorParams)
                .build()
            customTabsIntent.launchUrl(this, uri)
        } catch (_: Exception) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
            } catch (_: Exception) {
                Toast.makeText(this, "브라우저를 열 수 없습니다.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun handleIntentUri(intentUri: String): Boolean {
        return try {
            val parsed = Intent.parseUri(intentUri, Intent.URI_INTENT_SCHEME)
            parsed.addCategory(Intent.CATEGORY_BROWSABLE)
            parsed.component = null
            parsed.selector = null
            if (parsed.resolveActivity(packageManager) != null) {
                startActivity(parsed)
                true
            } else {
                val fallback = parsed.getStringExtra("browser_fallback_url")
                if (!fallback.isNullOrBlank()) {
                    openInCustomTabOrBrowser(Uri.parse(fallback))
                    true
                } else {
                    false
                }
            }
        } catch (_: Exception) {
            false
        }
    }

    inner class AndroidAppBridge {
        @JavascriptInterface
        fun getPackageName(): String = applicationContext.packageName

        @JavascriptInterface
        fun getSystemInsetsJson(): String = String.format(
            Locale.US,
            "{\"top\":%.2f,\"bottom\":%.2f,\"left\":%.2f,\"right\":%.2f,\"imeBottom\":%.2f}",
            insetTopCss,
            insetBottomCss,
            insetLeftCss,
            insetRightCss,
            imeBottomCss
        )

        @JavascriptInterface
        fun openExternal(url: String) {
            runOnUiThread {
                openInCustomTabOrBrowser(Uri.parse(url))
            }
        }

        @JavascriptInterface
        fun shareText(title: String, text: String) {
            runOnUiThread {
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, title)
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                startActivity(Intent.createChooser(shareIntent, title))
            }
        }

        @JavascriptInterface
        fun getSavedThemeMode(): String {
            val prefs = getSharedPreferences(THEME_PREFS, Context.MODE_PRIVATE)
            val saved = prefs.getString(KEY_THEME_MODE, "dark")
            return if (saved == "night") "night" else "dark"
        }

        @JavascriptInterface
        fun setThemeMode(mode: String) {
            runOnUiThread {
                val isLight = mode == "night"
                val barHex = if (isLight) NIGHT_BAR_HEX else DARK_BAR_HEX
                applySystemBarAppearance(
                    statusBarHex = barHex,
                    navBarHex = barHex,
                    isLightBars = isLight,
                    mode = if (isLight) "night" else "dark",
                    persist = true
                )
            }
        }

        @JavascriptInterface
        fun setSystemBarColors(
            statusBarColor: String,
            navigationBarColor: String,
            isLightBars: Boolean,
            mode: String
        ) {
            runOnUiThread {
                applySystemBarAppearance(
                    statusBarHex = statusBarColor,
                    navBarHex = navigationBarColor,
                    isLightBars = isLightBars,
                    mode = mode,
                    persist = true
                )
            }
        }

        @JavascriptInterface
        fun notifyAppReady() {
            runOnUiThread {
                dismissSplashOverlay()
            }
        }

        @JavascriptInterface
        fun exitApp() {
            runOnUiThread { performAppExit() }
        }

        @JavascriptInterface
        fun closeApp() {
            runOnUiThread { performAppExit() }
        }

        @JavascriptInterface
        fun finishActivity() {
            runOnUiThread { performAppExit() }
        }
    }
}
