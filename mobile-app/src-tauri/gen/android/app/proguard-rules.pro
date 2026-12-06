# Keep Tauri plugin & JNI classes/methods from R8 shrinking/obfuscation
-keep class com.eaglesync.mobile.ShareBridgePlugin { *; }
-keep class com.eaglesync.mobile.SetInboundChannelArgs { *; }
-keep class com.eaglesync.mobile.ShareFilesArgs { *; }
-keep class com.eaglesync.mobile.SaveToGalleryArgs { *; }
-keep class com.eaglesync.mobile.RequestDeleteOriginalsArgs { *; }
-keep class com.eaglesync.mobile.OpenExternalUrlArgs { *; }
-keep class com.eaglesync.mobile.StagedFilePayload { *; }
-keep class com.eaglesync.mobile.InboundSharePayload { *; }
-keepclassmembers class * {
    @app.tauri.annotation.Command <methods>;
    @app.tauri.annotation.ActivityCallback <methods>;
    @app.tauri.annotation.PermissionCallback <methods>;
}
-keep @app.tauri.annotation.InvokeArg class * { *; }
-keep @app.tauri.annotation.TauriPlugin class * { *; }
