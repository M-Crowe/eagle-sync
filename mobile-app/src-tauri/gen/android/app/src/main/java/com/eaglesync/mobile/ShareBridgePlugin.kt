package com.eaglesync.mobile

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

@InvokeArg
class SetInboundChannelArgs {
  lateinit var channel: Channel
}

@InvokeArg
class ShareFilesArgs {
  var paths: List<String> = emptyList()
}

data class StagedFilePayload(
  val path: String,
  val name: String,
  val mime: String,
  val size: Long
)

data class InboundSharePayload(
  val files: List<StagedFilePayload>,
  val text: String?,
  val website: String?
)

@TauriPlugin
class ShareBridgePlugin(private val activity: Activity) : Plugin(activity) {

  @Command
  fun setInboundChannel(invoke: Invoke) {
    val args = invoke.parseArgs(SetInboundChannelArgs::class.java)
    synchronized(queueLock) {
      inboundChannel = args.channel
    }
    invoke.resolve()
  }

  @Command
  fun consumePendingInbound(invoke: Invoke) {
    ioExecutor.execute {
      val merged = synchronized(queueLock) {
        frontendReady = true
        drainAndMergeLocked()
      }
      if (merged == null) {
        invoke.resolve()
      } else {
        invoke.resolveObject(merged)
      }
    }
  }

  @Command
  fun pickFiles(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "*/*"
      putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
      putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.runOnUiThread {
      try {
        startActivityForResult(invoke, intent, "onPickFilesResult")
      } catch (e: Exception) {
        invoke.reject("Failed to open file picker: ${e.message}")
      }
    }
  }

  @ActivityCallback
  fun onPickFilesResult(invoke: Invoke, result: ActivityResult) {
    val data = result.data
    if (result.resultCode != Activity.RESULT_OK || data == null) {
      invoke.resolveObject(mapOf("files" to emptyList<StagedFilePayload>()))
      return
    }

    val uris = mutableListOf<Uri>()
    val clipData = data.clipData
    if (clipData != null && clipData.itemCount > 0) {
      for (i in 0 until clipData.itemCount) {
        clipData.getItemAt(i)?.uri?.let { uris.add(it) }
      }
    } else {
      data.data?.let { uris.add(it) }
    }

    if (uris.isEmpty()) {
      invoke.resolveObject(mapOf("files" to emptyList<StagedFilePayload>()))
      return
    }

    val appCtx = activity.applicationContext
    ioExecutor.execute {
      try {
        val staged = copyUrisToSharedIn(appCtx, uris)
        invoke.resolveObject(mapOf("files" to staged))
      } catch (e: Exception) {
        invoke.reject("Failed to read picked files: ${e.message}")
      }
    }
  }

  @Command
  fun shareFiles(invoke: Invoke) {
    cancelScheduledShareOutCleanup()
    val args = invoke.parseArgs(ShareFilesArgs::class.java)
    if (args.paths.isEmpty()) {
      invoke.reject("No file paths provided")
      return
    }

    val appCtx = activity.applicationContext
    val authority = "${appCtx.packageName}.fileprovider"
    val sharedOutDir = File(appCtx.cacheDir, "shared_out").apply { mkdirs() }

    val uris = ArrayList<Uri>()
    val mimes = mutableListOf<String>()

    for (rawPath in args.paths) {
      val srcFile = File(rawPath)
      if (!srcFile.exists() || !srcFile.isFile) continue

      val uri = try {
        FileProvider.getUriForFile(appCtx, authority, srcFile)
      } catch (_: IllegalArgumentException) {
        val staged = File(sharedOutDir, srcFile.name)
        if (staged.absolutePath != srcFile.absolutePath) {
          srcFile.copyTo(staged, overwrite = true)
        }
        FileProvider.getUriForFile(appCtx, authority, staged)
      }
      uris.add(uri)

      val ext = srcFile.extension.lowercase()
      val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
      mimes.add(mime)
    }

    if (uris.isEmpty()) {
      invoke.reject("No valid files found to share")
      return
    }

    val commonMime = resolveCommonMime(mimes)
    val shareIntent = if (uris.size == 1) {
      Intent(Intent.ACTION_SEND).apply {
        type = commonMime
        putExtra(Intent.EXTRA_STREAM, uris[0])
        clipData = ClipData.newUri(appCtx.contentResolver, "share", uris[0])
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    } else {
      Intent(Intent.ACTION_SEND_MULTIPLE).apply {
        type = commonMime
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        val clip = ClipData.newUri(appCtx.contentResolver, "share", uris[0])
        for (i in 1 until uris.size) {
          clip.addItem(ClipData.Item(uris[i]))
        }
        clipData = clip
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    }

    val chooser = Intent.createChooser(shareIntent, "分享到").apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    activity.runOnUiThread {
      try {
        activity.startActivity(chooser)
        synchronized(cleanupLock) {
          lastShareLaunchedAtMs = System.currentTimeMillis()
        }
        invoke.resolveObject(mapOf("shared" to true))
      } catch (e: Exception) {
        invoke.reject("Failed to launch share sheet: ${e.message}")
      }
    }
  }

  companion object {
    private val queueLock = Any()
    private val cleanupLock = Any()
    private val pendingQueue = mutableListOf<InboundSharePayload>()
    private val ioExecutor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

    @Volatile
    private var inboundChannel: Channel? = null

    @Volatile
    private var frontendReady: Boolean = false

    @Volatile
    private var lastShareLaunchedAtMs: Long = 0L

    private var pendingShareOutCleanup: ScheduledFuture<*>? = null

    private val urlRegex = Regex("""https?://[^\s<>"'\]\)]+""", RegexOption.IGNORE_CASE)

    fun onAppCreate(context: Context) {
      cancelScheduledShareOutCleanup()
      synchronized(cleanupLock) {
        lastShareLaunchedAtMs = 0L
      }
      val appCtx = context.applicationContext
      ioExecutor.execute {
        clearCacheSubdir(appCtx, "shared_out")
      }
    }

    fun onAppResume(context: Context) {
      val shouldSchedule = synchronized(cleanupLock) {
        lastShareLaunchedAtMs > 0L
      }
      if (!shouldSchedule) return

      val appCtx = context.applicationContext
      synchronized(cleanupLock) {
        pendingShareOutCleanup?.cancel(false)
        pendingShareOutCleanup = ioExecutor.schedule({
          synchronized(cleanupLock) {
            lastShareLaunchedAtMs = 0L
            pendingShareOutCleanup = null
          }
          clearCacheSubdir(appCtx, "shared_out")
        }, 10L, TimeUnit.SECONDS)
      }
    }

    fun onAppDestroy(context: Context) {
      cancelScheduledShareOutCleanup()
      synchronized(cleanupLock) {
        lastShareLaunchedAtMs = 0L
      }
      val appCtx = context.applicationContext
      ioExecutor.execute {
        clearCacheSubdir(appCtx, "shared_out")
        clearUnreferencedSharedIn(appCtx)
      }
    }

    private fun cancelScheduledShareOutCleanup() {
      synchronized(cleanupLock) {
        pendingShareOutCleanup?.cancel(false)
        pendingShareOutCleanup = null
      }
    }

    private fun clearCacheSubdir(context: Context, subdirName: String) {
      val dir = File(context.cacheDir, subdirName)
      if (!dir.exists() || !dir.isDirectory) return
      dir.listFiles()?.forEach { child ->
        try {
          child.deleteRecursively()
        } catch (_: Exception) {
        }
      }
    }

    private fun clearUnreferencedSharedIn(context: Context) {
      val dir = File(context.cacheDir, "shared_in")
      if (!dir.exists() || !dir.isDirectory) return

      val referencedPaths = synchronized(queueLock) {
        pendingQueue
          .flatMap { it.files }
          .mapNotNull { runCatching { File(it.path).canonicalPath }.getOrNull() }
          .toSet()
      }

      dir.listFiles()?.forEach { child ->
        try {
          val canonical = child.canonicalPath
          if (!referencedPaths.contains(canonical)) {
            child.deleteRecursively()
          }
        } catch (_: Exception) {
        }
      }
    }

    fun handleIncomingIntent(context: Context, intent: Intent?) {
      if (intent == null) return
      val action = intent.action ?: return
      if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

      val uris = mutableListOf<Uri>()
      if (action == Intent.ACTION_SEND) {
        getStreamUri(intent)?.let { uris.add(it) }
      } else {
        uris.addAll(getStreamUris(intent))
      }

      val rawText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.takeIf { it.isNotEmpty() }
      val extractedUrl = rawText?.let { urlRegex.find(it)?.value }

      if (uris.isEmpty() && rawText == null && extractedUrl == null) {
        return
      }

      val appCtx = context.applicationContext
      ioExecutor.execute {
        val stagedFiles = if (uris.isNotEmpty()) {
          copyUrisToSharedIn(appCtx, uris)
        } else {
          emptyList()
        }

        if (stagedFiles.isEmpty() && rawText == null && extractedUrl == null) {
          return@execute
        }

        val payload = InboundSharePayload(
          files = stagedFiles,
          text = rawText,
          website = extractedUrl
        )

        val activeChannel = synchronized(queueLock) {
          if (frontendReady && inboundChannel != null) {
            inboundChannel
          } else {
            pendingQueue.add(payload)
            null
          }
        }

        if (activeChannel != null) {
          try {
            activeChannel.sendObject(payload)
          } catch (_: Exception) {
            synchronized(queueLock) {
              pendingQueue.add(payload)
            }
          }
        }
      }
    }

    @Suppress("DEPRECATION")
    private fun getStreamUri(intent: Intent): Uri? {
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableExtra(Intent.EXTRA_STREAM)
      }
    }

    @Suppress("DEPRECATION")
    private fun getStreamUris(intent: Intent): List<Uri> {
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
      } else {
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()
      }
    }

    private fun copyUrisToSharedIn(context: Context, uris: List<Uri>): List<StagedFilePayload> {
      val sharedInDir = File(context.cacheDir, "shared_in").apply { mkdirs() }
      val result = mutableListOf<StagedFilePayload>()
      val resolver = context.contentResolver

      for (uri in uris) {
        try {
          var displayName: String? = null
          var reportedSize = 0L

          resolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
            null,
            null
          )?.use { cursor ->
            if (cursor.moveToFirst()) {
              val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
              if (nameIdx >= 0) displayName = cursor.getString(nameIdx)
              val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
              if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) reportedSize = cursor.getLong(sizeIdx)
            }
          }

          val mime = resolver.getType(uri)
            ?: displayName?.substringAfterLast('.', "")
              ?.takeIf { it.isNotEmpty() }
              ?.let { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.lowercase()) }
            ?: "application/octet-stream"

          val fallbackExt = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
          val rawName = displayName?.takeIf { it.isNotBlank() }
            ?: "shared_${System.currentTimeMillis()}.$fallbackExt"
          val sanitized = rawName.replace(Regex("""[\\/:*?"<>|]"""), "_")
          val finalName = if (sanitized.contains('.')) sanitized else "$sanitized.$fallbackExt"

          val targetFile = File(sharedInDir, "${UUID.randomUUID().toString().take(8)}_$finalName")
          var bytesWritten = 0L
          resolver.openInputStream(uri)?.use { input ->
            FileOutputStream(targetFile).use { output ->
              bytesWritten = input.copyTo(output, bufferSize = 65536)
            }
          } ?: continue

          result.add(
            StagedFilePayload(
              path = targetFile.absolutePath,
              name = finalName,
              mime = mime,
              size = if (bytesWritten > 0L) bytesWritten else reportedSize
            )
          )
        } catch (_: Exception) {
          // Skip unreadable URI and continue remaining items
        }
      }
      return result
    }

    private fun drainAndMergeLocked(): InboundSharePayload? {
      if (pendingQueue.isEmpty()) return null
      val items = pendingQueue.toList()
      pendingQueue.clear()

      val files = mutableListOf<StagedFilePayload>()
      var text: String? = null
      var website: String? = null
      for (item in items) {
        files.addAll(item.files)
        if (text == null && !item.text.isNullOrBlank()) {
          text = item.text
        }
        if (website == null && !item.website.isNullOrBlank()) {
          website = item.website
        }
      }
      if (files.isEmpty() && text == null && website == null) return null
      return InboundSharePayload(files = files, text = text, website = website)
    }

    private fun resolveCommonMime(mimes: List<String>): String {
      if (mimes.isEmpty()) return "*/*"
      if (mimes.size == 1) return mimes[0]
      val allImages = mimes.all { it.startsWith("image/") }
      if (allImages) return "image/*"
      val allVideos = mimes.all { it.startsWith("video/") }
      if (allVideos) return "video/*"
      return "*/*"
    }
  }
}
