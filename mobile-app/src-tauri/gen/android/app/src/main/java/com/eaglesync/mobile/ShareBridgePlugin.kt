package com.eaglesync.mobile

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.ClipData
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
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

@InvokeArg
class SaveToGalleryArgs {
  var paths: List<String> = emptyList()
}

@InvokeArg
class RequestDeleteOriginalsArgs {
  var uris: List<String> = emptyList()
}

@InvokeArg
class OpenExternalUrlArgs {
  var url: String = ""
}

@InvokeArg
class PickFilesArgs {
  var mode: String? = null
}

data class StagedFilePayload(
  val path: String,
  val name: String,
  val mime: String,
  val size: Long,
  val source_uri: String? = null
)

data class InboundSharePayload(
  val files: List<StagedFilePayload>,
  val text: String?,
  val website: String?
)

@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = "legacyStorage")
  ]
)
class ShareBridgePlugin(private val activity: Activity) : Plugin(activity) {

  private val pendingDeleteCounts = ConcurrentHashMap<Long, Pair<Int, Int>>()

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
  fun openExternalUrl(invoke: Invoke) {
    val args = invoke.parseArgs(OpenExternalUrlArgs::class.java)
    val trimmed = args.url.trim()
    val lower = trimmed.lowercase()
    if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
      invoke.reject("Invalid external URL scheme")
      return
    }

    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)).apply {
      addCategory(Intent.CATEGORY_BROWSABLE)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    activity.runOnUiThread {
      try {
        activity.startActivity(intent)
        invoke.resolveObject(mapOf("opened" to true))
      } catch (e: Exception) {
        invoke.reject("Failed to open external URL: ${e.message}")
      }
    }
  }

  @Command
  fun pickFiles(invoke: Invoke) {
    val mode = runCatching { invoke.parseArgs(PickFilesArgs::class.java).mode }
      .getOrNull()
      ?.trim()
      ?.lowercase()

    val candidates = mutableListOf<Intent>()

    if (mode == "file") {
      // Explicit file mode: open system document/file picker directly for any file type (RAW, PSD, PDF, video, etc.)
      candidates.add(
        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      )
      candidates.add(
        Intent(Intent.ACTION_GET_CONTENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      )
    } else {
      // Default gallery mode: use ACTION_PICK directly against MediaStore images so Android/HyperOS shows
      // real Gallery apps (Google Photos, Xiaomi Gallery, etc.) cleanly with "Just once / Always".
      candidates.add(
        Intent(Intent.ACTION_PICK).apply {
          setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*")
          putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      )

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val maxItems = runCatching { MediaStore.getPickImagesMaxLimit() }.getOrDefault(100).coerceAtLeast(2)
        candidates.add(
          Intent(MediaStore.ACTION_PICK_IMAGES).apply {
            putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, maxItems)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
        )
      }

      candidates.add(
        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      )
    }

    activity.runOnUiThread {
      var lastError: Exception? = null
      for (intent in candidates) {
        try {
          startActivityForResult(invoke, intent, "onPickFilesResult")
          return@runOnUiThread
        } catch (e: Exception) {
          lastError = e
          Log.w(TAG, "Picker intent ${intent.action} (mode=${mode ?: "gallery"}) unavailable: ${e.message}")
        }
      }
      val label = if (mode == "file") "file manager" else "gallery app"
      invoke.reject("Failed to open $label: ${lastError?.message ?: "no handler"}")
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

  @Command
  fun saveToGallery(invoke: Invoke) {
    val args = invoke.parseArgs(SaveToGalleryArgs::class.java)
    if (args.paths.isEmpty()) {
      invoke.resolveObject(mapOf("saved" to 0, "failed" to 0))
      return
    }

    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      val granted = ContextCompat.checkSelfPermission(
        activity,
        Manifest.permission.WRITE_EXTERNAL_STORAGE
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) {
        activity.runOnUiThread {
          requestPermissionForAlias("legacyStorage", invoke, "onLegacyStoragePermResult")
        }
        return
      }
    }

    performSaveToGallery(invoke, args.paths)
  }

  @PermissionCallback
  fun onLegacyStoragePermResult(invoke: Invoke) {
    val granted = ContextCompat.checkSelfPermission(
      activity,
      Manifest.permission.WRITE_EXTERNAL_STORAGE
    ) == PackageManager.PERMISSION_GRANTED
    val args = invoke.parseArgs(SaveToGalleryArgs::class.java)
    if (!granted) {
      invoke.resolveObject(mapOf("saved" to 0, "failed" to args.paths.size))
      return
    }
    performSaveToGallery(invoke, args.paths)
  }

  private fun performSaveToGallery(invoke: Invoke, paths: List<String>) {
    val appCtx = activity.applicationContext
    val sharedOutDir = File(appCtx.cacheDir, "shared_out")
    val sharedOutCanonical = runCatching { sharedOutDir.canonicalPath }.getOrNull()

    ioExecutor.execute {
      var saved = 0
      var failed = 0
      val resolver = appCtx.contentResolver

      for (rawPath in paths) {
        val srcFile = File(rawPath)
        if (!srcFile.exists() || !srcFile.isFile) {
          failed++
          continue
        }

        val ext = srcFile.extension.lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
          ?: if (ext in VIDEO_EXTENSIONS) "video/mp4" else "image/jpeg"
        val isVideo = mime.startsWith("video/")

        val ok = try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveViaMediaStoreApi29(resolver, srcFile, mime, isVideo)
          } else {
            saveViaLegacyPublicPictures(appCtx, srcFile, mime)
          }
        } catch (_: Exception) {
          false
        }

        if (ok) {
          saved++
          val srcCanonical = runCatching { srcFile.canonicalPath }.getOrNull()
          if (sharedOutCanonical != null && srcCanonical != null &&
            srcCanonical.startsWith(sharedOutCanonical + File.separator)
          ) {
            runCatching { srcFile.delete() }
          }
        } else {
          failed++
        }
      }

      invoke.resolveObject(mapOf("saved" to saved, "failed" to failed))
    }
  }

  private fun saveViaMediaStoreApi29(
    resolver: android.content.ContentResolver,
    srcFile: File,
    mime: String,
    isVideo: Boolean
  ): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false

    val collection = if (isVideo) {
      MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    } else {
      MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    }

    val relPathsToTry = if (isVideo) {
      listOf("${Environment.DIRECTORY_PICTURES}/Eagle Sync", "${Environment.DIRECTORY_MOVIES}/Eagle Sync")
    } else {
      listOf("${Environment.DIRECTORY_PICTURES}/Eagle Sync")
    }

    var insertedUri: Uri? = null
    for (relPath in relPathsToTry) {
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, srcFile.name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      try {
        insertedUri = resolver.insert(collection, values)
        if (insertedUri != null) break
      } catch (_: IllegalArgumentException) {
        // Retry with Movies/Eagle Sync for video on strict OEM MediaProvider
      }
    }

    val uri = insertedUri ?: return false
    return try {
      resolver.openOutputStream(uri)?.use { out ->
        srcFile.inputStream().use { input ->
          input.copyTo(out, bufferSize = 65536)
        }
      } ?: throw IllegalStateException("openOutputStream returned null")

      val doneValues = ContentValues().apply {
        put(MediaStore.MediaColumns.IS_PENDING, 0)
      }
      resolver.update(uri, doneValues, null, null)
      true
    } catch (_: Exception) {
      runCatching { resolver.delete(uri, null, null) }
      false
    }
  }

  @Suppress("DEPRECATION")
  private fun saveViaLegacyPublicPictures(
    context: Context,
    srcFile: File,
    mime: String
  ): Boolean {
    val picturesRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
    val targetDir = File(picturesRoot, "Eagle Sync").apply { mkdirs() }
    var destFile = File(targetDir, srcFile.name)
    if (destFile.exists()) {
      val stem = srcFile.nameWithoutExtension
      val ext = srcFile.extension
      val suffix = UUID.randomUUID().toString().take(6)
      destFile = if (ext.isNotEmpty()) File(targetDir, "${stem}_$suffix.$ext") else File(targetDir, "${stem}_$suffix")
    }
    srcFile.inputStream().use { input ->
      FileOutputStream(destFile).use { output ->
        input.copyTo(output, bufferSize = 65536)
      }
    }
    MediaScannerConnection.scanFile(context, arrayOf(destFile.absolutePath), arrayOf(mime), null)
    return true
  }

  @Command
  fun requestDeleteOriginals(invoke: Invoke) {
    val args = invoke.parseArgs(RequestDeleteOriginalsArgs::class.java)
    if (args.uris.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      invoke.resolveObject(mapOf("deleted" to 0, "cancelled" to false, "skipped" to args.uris.size))
      return
    }

    val appCtx = activity.applicationContext
    ioExecutor.execute {
      val candidateUris = mutableListOf<Uri>()
      var skipped = 0

      for (raw in args.uris) {
        val parsed = runCatching { Uri.parse(raw) }.getOrNull()
        val mediaUri = parsed?.let { resolveMediaStoreUri(appCtx, it, null, 0L, null) }
        if (mediaUri != null) {
          candidateUris.add(mediaUri)
        } else {
          skipped++
        }
      }

      if (candidateUris.isEmpty()) {
        Log.d(TAG, "requestDeleteOriginals: no resolvable MediaStore URIs (skipped=$skipped)")
        invoke.resolveObject(mapOf("deleted" to 0, "cancelled" to false, "skipped" to skipped))
        return@execute
      }

      // Note: Do not pre-gate candidateUris with contentResolver.query(), because on Android 13-16
      // without READ_MEDIA_IMAGES, query() returns 0 rows even for valid MediaStore URIs where
      // MediaStore.createDeleteRequest() succeeds directly.
      var validUris = candidateUris
      var pendingIntent: PendingIntent? = try {
        MediaStore.createDeleteRequest(appCtx.contentResolver, validUris)
      } catch (e: Exception) {
        Log.w(TAG, "Batch createDeleteRequest failed (${e.message}), filtering per URI")
        val filtered = mutableListOf<Uri>()
        for (u in candidateUris) {
          val ok = runCatching { MediaStore.createDeleteRequest(appCtx.contentResolver, listOf(u)) }.isSuccess
          if (ok) filtered.add(u) else skipped++
        }
        validUris = filtered
        if (validUris.isNotEmpty()) {
          runCatching { MediaStore.createDeleteRequest(appCtx.contentResolver, validUris) }.getOrNull()
        } else {
          null
        }
      }

      if (pendingIntent == null || validUris.isEmpty()) {
        invoke.resolveObject(mapOf("deleted" to 0, "cancelled" to false, "skipped" to args.uris.size))
        return@execute
      }

      try {
        val request = IntentSenderRequest.Builder(pendingIntent.intentSender).build()
        pendingDeleteCounts[invoke.id] = Pair(validUris.size, skipped)
        activity.runOnUiThread {
          try {
            startIntentSenderForResult(invoke, request, "onDeleteOriginalsResult")
          } catch (e: Exception) {
            pendingDeleteCounts.remove(invoke.id)
            invoke.reject("Failed to start delete confirmation: ${e.message}")
          }
        }
      } catch (e: Exception) {
        Log.w(TAG, "requestDeleteOriginals failed: ${e.message}")
        invoke.resolveObject(mapOf("deleted" to 0, "cancelled" to false, "skipped" to args.uris.size))
      }
    }
  }

  @ActivityCallback
  fun onDeleteOriginalsResult(invoke: Invoke, result: ActivityResult) {
    val (requestedCount, skipped) = pendingDeleteCounts.remove(invoke.id) ?: Pair(0, 0)
    val approved = result.resultCode == Activity.RESULT_OK
    Log.d(TAG, "onDeleteOriginalsResult: resultCode=${result.resultCode}, requested=$requestedCount, skipped=$skipped")
    if (approved) {
      invoke.resolveObject(mapOf("deleted" to requestedCount, "cancelled" to false, "skipped" to skipped))
    } else {
      invoke.resolveObject(mapOf("deleted" to 0, "cancelled" to true, "skipped" to skipped))
    }
  }

  companion object {
    private const val TAG = "ShareBridgePlugin"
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
    private val VIDEO_EXTENSIONS = setOf("mp4", "mov", "m4v", "mkv", "webm", "avi", "3gp")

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

    private fun resolveMediaStoreUri(
      context: Context,
      uri: Uri,
      displayName: String?,
      sizeBytes: Long,
      mimeHint: String?
    ): Uri? {
      if (uri.scheme != "content") return null

      // 1. Direct MediaStore URI (not a Photo Picker projection URI)
      if (uri.authority == MediaStore.AUTHORITY) {
        val segments = uri.pathSegments
        val isPickerUri = segments.any { it == "picker" || it == "picker_get_content" }
        val lastIsNumeric = uri.lastPathSegment?.toLongOrNull() != null
        val isMediaCollection = segments.contains("images") || segments.contains("video")
        if (!isPickerUri && isMediaCollection && lastIsNumeric) {
          return uri
        }
      }

      // 2. Android 10+ MediaStore.getMediaUri (maps media.documents / picker / downloads URIs when supported)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val resolved = runCatching { MediaStore.getMediaUri(context, uri) }.getOrNull()
        if (resolved != null && resolved.authority == MediaStore.AUTHORITY) {
          val segments = resolved.pathSegments
          val isPickerUri = segments.any { it == "picker" || it == "picker_get_content" }
          val lastIsNumeric = resolved.lastPathSegment?.toLongOrNull() != null
          if (!isPickerUri && lastIsNumeric) {
            return resolved
          }
        }
      }

      // 3. DocumentsContract (com.android.providers.media.documents -> image:ID / video:ID)
      if (DocumentsContract.isDocumentUri(context, uri) &&
        uri.authority == "com.android.providers.media.documents"
      ) {
        val docId = runCatching { DocumentsContract.getDocumentId(uri) }.getOrNull()
        if (docId != null) {
          val parts = docId.split(":", limit = 2)
          if (parts.size == 2) {
            val idNum = parts[1].toLongOrNull()
            if (idNum != null) {
              val base = when (parts[0]) {
                "image" -> MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                "video" -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                else -> null
              }
              if (base != null) {
                return ContentUris.withAppendedId(base, idNum)
              }
            }
          }
        }
      }

      // 4. OEM / Xiaomi HyperOS / FileProvider / Photo Picker fallback:
      //    Try _data column or decoded /storage/... path, else unique (DISPLAY_NAME + SIZE) match.
      val collections = when {
        mimeHint?.startsWith("video/") == true -> listOf(MediaStore.Video.Media.EXTERNAL_CONTENT_URI)
        mimeHint?.startsWith("image/") == true -> listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI)
        else -> listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, MediaStore.Video.Media.EXTERNAL_CONTENT_URI)
      }

      val storagePath = extractStoragePath(context, uri)
      if (storagePath != null) {
        findUniqueMediaStoreByData(context, collections, storagePath)?.let { return it }
      }

      if (!displayName.isNullOrBlank() && sizeBytes > 0L) {
        findUniqueMediaStoreByNameAndSize(context, collections, displayName, sizeBytes)?.let { return it }
      }

      return null
    }

    @Suppress("DEPRECATION")
    private fun extractStoragePath(context: Context, uri: Uri): String? {
      val fromColumn = runCatching {
        context.contentResolver.query(
          uri,
          arrayOf(MediaStore.MediaColumns.DATA),
          null,
          null,
          null
        )?.use { cursor ->
          if (cursor.moveToFirst()) {
            val idx = cursor.getColumnIndex(MediaStore.MediaColumns.DATA)
            if (idx >= 0) cursor.getString(idx) else null
          } else {
            null
          }
        }
      }.getOrNull()

      if (!fromColumn.isNullOrBlank() && fromColumn.startsWith("/storage/")) {
        return fromColumn
      }

      val decodedPath = runCatching { Uri.decode(uri.path ?: "") }.getOrNull() ?: return null
      val storageIdx = decodedPath.indexOf("/storage/")
      if (storageIdx >= 0) {
        return decodedPath.substring(storageIdx)
      }
      return null
    }

    @Suppress("DEPRECATION")
    private fun findUniqueMediaStoreByData(
      context: Context,
      collections: List<Uri>,
      storagePath: String
    ): Uri? {
      val matches = mutableListOf<Uri>()
      for (collection in collections) {
        runCatching {
          context.contentResolver.query(
            collection,
            arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.DATA} = ?",
            arrayOf(storagePath),
            null
          )?.use { cursor ->
            if (cursor.count > 1) return null
            if (cursor.count == 1 && cursor.moveToFirst()) {
              val id = cursor.getLong(0)
              matches.add(ContentUris.withAppendedId(collection, id))
            }
          }
        }
      }
      return if (matches.size == 1) matches[0] else null
    }

    private fun findUniqueMediaStoreByNameAndSize(
      context: Context,
      collections: List<Uri>,
      displayName: String,
      sizeBytes: Long
    ): Uri? {
      val matches = mutableListOf<Uri>()
      for (collection in collections) {
        runCatching {
          context.contentResolver.query(
            collection,
            arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.DISPLAY_NAME} = ? AND ${MediaStore.MediaColumns.SIZE} = ?",
            arrayOf(displayName, sizeBytes.toString()),
            null
          )?.use { cursor ->
            if (cursor.count > 1) return null
            if (cursor.count == 1 && cursor.moveToFirst()) {
              val id = cursor.getLong(0)
              matches.add(ContentUris.withAppendedId(collection, id))
            }
          }
        }
      }
      return if (matches.size == 1) matches[0] else null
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

          val finalSize = if (bytesWritten > 0L) bytesWritten else reportedSize
          val resolvedSourceUri = resolveMediaStoreUri(context, uri, displayName, finalSize, mime)?.toString()

          result.add(
            StagedFilePayload(
              path = targetFile.absolutePath,
              name = finalName,
              mime = mime,
              size = finalSize,
              source_uri = resolvedSourceUri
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
