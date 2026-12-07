package com.mintonmatchmaker.app

import android.app.Application
import android.app.UiModeManager
import android.content.Context
import android.os.Build
import androidx.appcompat.app.AppCompatDelegate

class MintonApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        applySavedAppNightMode(this)
    }

    companion object {
        private const val THEME_PREFS = "minton_theme_prefs"
        private const val KEY_THEME_MODE = "theme_mode"

        /**
         * Syncs the in-app theme preference with Android's night mode before MainActivity launches:
         * - App "night" mode = bright white theme -> Android MODE_NIGHT_NO (values / values-v31: #ffffff)
         * - App "dark" mode  = dark slate theme   -> Android MODE_NIGHT_YES (values-night / values-night-v31: #020617)
         */
        fun applySavedAppNightMode(context: Context) {
            val prefs = context.getSharedPreferences(THEME_PREFS, Context.MODE_PRIVATE)
            val savedMode = prefs.getString(KEY_THEME_MODE, "dark") ?: "dark"
            syncAppNightMode(context, isAppNightLightMode = savedMode == "night")
        }

        fun syncAppNightMode(context: Context, isAppNightLightMode: Boolean) {
            val compatMode = if (isAppNightLightMode) {
                AppCompatDelegate.MODE_NIGHT_NO
            } else {
                AppCompatDelegate.MODE_NIGHT_YES
            }
            if (AppCompatDelegate.getDefaultNightMode() != compatMode) {
                AppCompatDelegate.setDefaultNightMode(compatMode)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val uiModeManager = context.getSystemService(UiModeManager::class.java)
                val osNightMode = if (isAppNightLightMode) {
                    UiModeManager.MODE_NIGHT_NO
                } else {
                    UiModeManager.MODE_NIGHT_YES
                }
                uiModeManager?.setApplicationNightMode(osNightMode)
            }
        }
    }
}
