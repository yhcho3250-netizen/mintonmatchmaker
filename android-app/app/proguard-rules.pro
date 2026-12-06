# Keep AndroidBridge JavascriptInterface methods for WebView
-keepclassmembers class com.mintonmatchmaker.app.MainActivity$AndroidAppBridge {
    @android.webkit.JavascriptInterface <methods>;
}
