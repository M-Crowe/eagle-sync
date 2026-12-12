# Eagle Sync

**Eagle 4.0** 与 **Android** 之间的局域网高速双向传图与图库整理工具。  
基于 **Rust（Axum / Tokio）+ Tauri 2.0 Mobile**，跑满局域网带宽实现原图直传，并打通手机系统级双向分享闭环。

[![CI](https://github.com/M-Crowe/eagle-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/M-Crowe/eagle-sync/actions/workflows/ci.yml)
[![Release](https://github.com/M-Crowe/eagle-sync/actions/workflows/release.yml/badge.svg)](https://github.com/M-Crowe/eagle-sync/actions/workflows/release.yml)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

---

## 核心功能

- **手机极速入库 Eagle**：系统相册、小红书、浏览器「分享 → Eagle Sync」一键传电脑，支持多图并发、逐项预设文件夹/标签/评分与智能去重。
- **手机随身逛电脑图库**：局域网零配置自动发现，支持关键词、折叠目录、标签、星级、格式及主色调搜索，看大图自动展示 EXIF 信息。
- **秒拉原图转发 / 存相册**：图库选中原图直接调用 Android 系统分享发给微信等 App（或保存至手机相册），中转缓存用完即删、零残留。
- **手机端反向整理图库**：在手机上即可单张或批量修改电脑端已有素材的评分、标签、文件夹、注释与来源链接。

---

## 快速上手

1. **安装 Eagle 插件**：在 [Releases](../../releases) 下载 `eagle-sync-plugin-v*.zip` 并解压，在 Eagle 4.0 中点击 **插件 → 开发者选项 → 导入本地插件** 选择解压目录。
2. **安装手机 App**：在 [Releases](../../releases) 下载 `Eagle-Sync-v*-arm64.apk` 并安装（Android 7.0+，`arm64-v8a`）。
3. **局域网配对**：电脑与手机连入同一 Wi-Fi，在手机端点击 **扫码配对** 扫描桌面插件二维码（或输入 6 位配对码）即可互传。

> **安全保证**：图库浏览由 Rust Sidecar 只读解析以榨干磁盘与网络性能；所有写入与修改操作严格经由 Eagle 官方插件 API 执行，绝不直接篡改 `.library` 元数据。

---

<details>
<summary><b>开发者：本地从源码构建与自动发布说明</b></summary>

### 仓库结构
- `core-protocol/`：双端共享协议与数据结构
- `desktop-engine/`：桌面端 Rust Sidecar（高速二进制流传输、mDNS 广播、只读图库索引）
- `eagle-plugin/`：Eagle 4.0 极薄桥接插件与桌面控制卡
- `mobile-app/`：Tauri 2.0 Android 客户端（Rust 并发内核 + Kotlin 系统分享桥）

### 本地构建
```powershell
# 1. 桌面端引擎
cargo build --release -p desktop-engine
Copy-Item target\release\desktop-engine.exe eagle-plugin\bin\win32-x64\desktop-engine.exe -Force

# 2. Android 移动端（需配置 JDK 21、Android SDK 36 与 NDK 28.2）
cd mobile-app && npm ci && npm run build
cd src-tauri && cargo build --release --target aarch64-linux-android --features custom-protocol
```

### GitHub 自动构建
- Push / PR 到 `main` 时自动触发 [CI](.github/workflows/ci.yml)（Rust 单测、端到端验证与 Android CI 构建）。
- 推送 `v*` 标签（如 `git tag v1.3.0 && git push origin v1.3.0`）时自动触发 [Release](.github/workflows/release.yml)，构建全平台桌面插件包与签名 APK。
- 如需正式密钥签名，在仓库 Secrets 中配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`；未配置时自动使用临时签名。

</details>

---

## 作者与协议

- 作者：[mcrowe](https://github.com/M-Crowe)
- 协议：[MIT License](./LICENSE)
