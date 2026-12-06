package com.eaglesync.mobile

import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false
  private var multicastLock: WifiManager.MulticastLock? = null
  private var activeWebView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    activeWebView = webView
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = activeWebView
        if (wv == null) {
          finish()
          return
        }
        wv.evaluateJavascript(
          "(function(){ return Boolean(window.__eagleHandleBack && window.__eagleHandleBack()); })()"
        ) { raw ->
          if (raw?.trim() != "true") {
            if (wv.canGoBack()) {
              wv.goBack()
            } else {
              finish()
            }
          }
        }
      }
    })

    acquireMulticastLock()
    ShareBridgePlugin.onAppCreate(this)
    if (savedInstanceState == null) {
      ShareBridgePlugin.handleIncomingIntent(this, intent)
    }
  }

  override fun onResume() {
    super.onResume()
    ShareBridgePlugin.onAppResume(this)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    ShareBridgePlugin.handleIncomingIntent(this, intent)
  }

  override fun onDestroy() {
    ShareBridgePlugin.onAppDestroy(this)
    releaseMulticastLock()
    activeWebView = null
    super.onDestroy()
  }

  private fun acquireMulticastLock() {
    try {
      val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
      val lock = wifi.createMulticastLock("eagle_sync_mdns")
      lock.setReferenceCounted(false)
      lock.acquire()
      multicastLock = lock
    } catch (_: Throwable) {
      // Non-fatal on emulators or restricted devices
    }
  }

  private fun releaseMulticastLock() {
    try {
      val lock = multicastLock
      if (lock != null && lock.isHeld) {
        lock.release()
      }
    } catch (_: Throwable) {
    } finally {
      multicastLock = null
    }
  }
}
