# Eagle Sync

**Eagle 4.0** 与 **Android（Tauri 2.0 Mobile）** 之间的局域网高速双向同步工具。  
面向设计师、摄影师与灵感收集场景，榨干局域网带宽实现原图并发直传，并打通手机系统级双向分享闭环。

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![Release](../../actions/workflows/release.yml/badge.svg)](../../actions/workflows/release.yml)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
![Version](https://img.shields.io/badge/version-v1.3.0-1F41AD.svg)

---

## 核心特性

### 1. 手机 → 电脑 Eagle（高速入库）
- **原始二进制流直传**：`PUT /v2/stream` 直接流式落盘（去掉 multipart 解析开销），元数据采用 Base64 UTF-8 JSON 承载于 `X-Upload-Meta`，彻底避免中文文件名、标签与注释乱码。
- **并发满速传输与逐项标注**：移动端 Rust 引擎（Tokio + Reqwest + Semaphore）并发调度，支持为队列中每张素材单独设置文件夹、标签、星级、注释与来源链接。
- **Android 系统入站分享**：在系统相册、小红书、浏览器等 App 点击「分享 → Eagle Sync」，自动拉起或填入待发送队列；纯网页链接可直接作为书签/文本卡片存入 Eagle。
- **智能去重与用完即清理**：队列自动校验目标图库去重（`已存在` 提示与一键 `跳过重复`）；确认入库后立即清理 App 私有缓存 `shared_in/`，可选开启传完弹窗请求系统删除手机相册原图。

### 2. 电脑 Eagle 图库 → 手机（秒开浏览与系统转发）
- **Rust 只读图库直扫引擎**：桌面端 Sidecar 直接只读解析 `<library>.library/images/*.info/metadata.json` 与缩略图/原图文件（支持 `Range` 断点续传与强缓存），绕过 Electron 瓶颈。
- **多维检索与色板搜图**：支持关键词、多级折叠文件夹、标签、星级（精确/最低星级）、格式、排序以及基于 Eagle `palettes` 主色调的相似色筛选。
- **大图暗房与 EXIF 展示**：预览原图自动展示相机、镜头、焦距、光圈、快门、ISO 与拍摄时间（基于 `kamadak-exif`），并支持点击来源链接直接调起系统浏览器。
- **一键转发微信 / 存入相册**：选中单图/多图满速拉取原图至私有缓存后，通过 Android `FileProvider` 直接唤起微信、QQ 等系统分享面板（中转缓存自动清理），或保存至 `Pictures/Eagle Sync`。
- **手机端反向整理**：支持单张或批量修改电脑端已有素材的星级、标签、文件夹、注释与来源链接，并实时同步图库索引与 WebSocket。

### 3. 极简跨端体验（方案 A+）
- 详见设计规范 [`DESIGN.md`](./DESIGN.md)：浅色 / 深色自适应中性画布、钴蓝主强调色 `#1F41AD`、等宽数字对齐（`tabular-nums`）、Scroll-to-Hide 图库筛选头与底部悬浮变形药丸。
- 局域网零配置发现：桌面端通过 `mdns-sd` 广播 `_eaglesync._tcp.local.`（移动端配合 `WifiManager.MulticastLock` 确保国产 Android 机型稳定发现），同时支持 6 位配对码、扫码配对与多网卡 IP 切换。

---

## 架构概览与安全红线

```text
eagle-sync/
├── Cargo.toml                 # Rust Workspace（core-protocol & desktop-engine）
├── core-protocol/             # 共享协议契约（HTTP 头、数据结构、WsEvent）
├── desktop-engine/            # 桌面端 Rust Sidecar（Axum 二进制流、mDNS、只读图库与 EXIF 索引）
├── eagle-plugin/              # 极薄 Eagle 4.0 插件（127.0.0.1 回环桥接、Sidecar 守护、桌面卡片 UI）
├── mobile-app/                # Tauri 2.0 Mobile（Android Rust 并发内核 + 方案 A+ 前端 + Kotlin 系统分享桥）
├── scripts/                   # 端到端协议与集成验证脚本（verify-phase1.js / verify-phase2.js）
└── .github/workflows/         # GitHub Actions 自动化测试与多平台构建发布
```

### 数据安全与零残留原则
1. **读写严格隔离**：
   - **只读与高速传输**（浏览图库、搜索、缩略图与原图流、`EXIF` 读取）由 `desktop-engine` 只读扫描资源库，绝不写入或篡改 `.library` 目录；
   - **所有写操作**（导入素材、添加书签/文本、修改标签/星级/文件夹）一律经由 `127.0.0.1` 回环桥接调用 Eagle 4.0 官方插件 API（`eagle.item.addFromPath`、`item.save()`、`eagle.item.addBookmark` 等）。
2. **防僵尸进程**：桌面插件通过管道监控 `stdin` EOF，当 Eagle 关闭或异常退出时，`desktop-engine` 会自动注销 mDNS 广播并安全退出。
3. **手机端零残留缓存**：入站临时副本 `shared_in/` 在导入确认后立即删除；出站转发缓存 `shared_out/` 在下次分享前、切回前台 10 秒后与退出应用时自动清理。

---

## 快速上手（使用 GitHub Releases 预编译包）

1. **下载安装桌面插件**：
   - 前往仓库 [Releases](../../releases) 页面下载 `eagle-sync-plugin-v*.zip`（已内置 Windows `x64`、macOS `arm64/x64` 与 Linux `x64` 的 `desktop-engine` 二进制文件与生产依赖）。
   - 解压到本地目录后，打开 **Eagle 4.0 → 插件 → 开发者选项 → 导入本地插件**，选择解压后的插件目录即可运行。
2. **下载安装手机 App**：
   - 从 Releases 下载 `Eagle-Sync-v*-arm64.apk` 并安装到 Android 手机（需 Android 7.0+，`arm64-v8a`）。
   - 若此前安装过旧版本且小米/HyperOS 等桌面图标未刷新，建议先卸载旧包再安装新版。
3. **局域网配对**：
   - 确保电脑与手机处于同一局域网下。
   - 打开手机 App 首次引导页，点击 **「扫码配对」** 扫描桌面插件二维码，或在设备抽屉中选择自动发现的电脑并输入 6 位配对码即可开始互传。

---

## GitHub Actions 自动化构建（CI / CD）

仓库在 `.github/workflows/` 下已配置完整流水线：

- **持续集成 ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml))**：在每次 `push` 到 `main` 或发起 PR 时自动执行：
  1. `windows-latest`：构建移动端前端并检查 JS 语法、运行 `core-protocol` / `desktop-engine` / `mobile-app` 全部 Rust 单元测试，并执行 `verify-phase1.js` 与 `verify-phase2.js` 端到端协议回归。
  2. `ubuntu-latest`：搭建 Android SDK 36 + NDK `28.2.13676358`，交叉编译 `--features custom-protocol` 的 `aarch64-linux-android` `.so` 并打包输出 CI 测试 APK。
- **自动发版 ([`.github/workflows/release.yml`](./.github/workflows/release.yml))**：当推送 `v*` 标签（例如 `git tag v1.3.0 && git push origin v1.3.0`）时自动完成：
  1. 运行全套 Rust 单测与 Phase 1 / Phase 2 端到端校验。
  2. 多平台交叉/原生构建 `desktop-engine`（`win32-x64`、`darwin-arm64`、`darwin-x64`、`linux-x64`）并打包全平台 `eagle-sync-plugin-v*.zip`。
  3. 编译、对齐并签名 `Eagle-Sync-v*-arm64.apk`，连同 `SHA256SUMS.txt` 一并发布到 GitHub Release。

> **Release APK 正式签名密钥配置（可选）**：  
> 在 GitHub 仓库 `Settings → Secrets and variables → Actions` 中配置以下 4 个 Secrets 后，Release 流程将自动使用你的正式签名证书；若未配置，将自动回退为临时调试签名，确保发版流程可直接跑通：
> - `ANDROID_KEYSTORE_BASE64`：`.keystore` / `.jks` 文件的 Base64 编码字符串
> - `ANDROID_KEYSTORE_PASSWORD`：Keystore 密码
> - `ANDROID_KEY_ALIAS`：密钥别名（Alias）
> - `ANDROID_KEY_PASSWORD`：密钥密码

---

## 本地从源码构建与验证

### 1. 桌面端 Sidecar 与 Eagle 插件

```powershell
# 编译桌面端 Rust 引擎并放入插件 bin 目录
cargo build --release -p desktop-engine
New-Item -ItemType Directory -Force eagle-plugin\bin\win32-x64 | Out-Null
Copy-Item target\release\desktop-engine.exe eagle-plugin\bin\win32-x64\desktop-engine.exe -Force

# 安装 Eagle 插件依赖
cd eagle-plugin
npm ci
```

打开 Eagle 4.0 → **插件** → **开发者选项** → **导入本地插件**，选择 `eagle-sync/eagle-plugin` 目录即可运行。

### 2. Android 移动端（纯 CLI 构建）

环境要求：Rust（已安装 `aarch64-linux-android` target）、Node.js 22+、JDK 21、Android SDK 36 & NDK `28.2.13676358`。

```powershell
cd mobile-app
npm ci
npm run build
npm run check

# 编译带 custom-protocol 的 arm64-v8a Release 动态库（需配置对应 NDK clang 环境变量）
cd src-tauri
cargo build --release --target aarch64-linux-android --features custom-protocol
New-Item -ItemType Directory -Force gen\android\app\src\main\jniLibs\arm64-v8a | Out-Null
Copy-Item target\aarch64-linux-android\release\libeagle_sync_mobile_lib.so `
  gen\android\app\src\main\jniLibs\arm64-v8a\libeagle_sync_mobile_lib.so -Force

# Gradle 打包并配合 zipalign + apksigner 签名
cd gen\android
.\gradlew.bat assembleArm64Release -x rustBuildArm64Release --no-daemon
```

### 3. 本地端到端校验脚本

```powershell
cargo test --manifest-path Cargo.toml
cargo test --manifest-path mobile-app\src-tauri\Cargo.toml --features custom-protocol
node scripts\verify-phase1.js
node scripts\verify-phase2.js
```

---

## 版本演进

### `v1.3.0`
- **双端视觉与交互重构（方案 A+，1:1 功能守恒）**：统一接入浅色 / 深色自适应用色阶梯与系统无衬线 + `tabular-nums` 等宽数字排版（详见 [`DESIGN.md`](./DESIGN.md)），零新增/删减业务功能与依赖。
- **Tauri 手机端体验升级**：采用 48px 轻浮标顶栏、图库下滑自动收起的 **Scroll-to-Hide 筛选头**、3 等分零盲滑底部工具栏，以及底部悬浮变形药丸（常态切换 `传给电脑 | 电脑图库`，多选有选中项时原地变形为 `取消 | 整理 | 存相册 | 分享 (N)`）；全面补齐 `>= 44×44px` 触控热区与深色暗房看图底色。
- **Eagle 插件端视觉统一**：去除重投影改用发丝线分隔的紧凑列表行、嵌入式设置子视图与自动跟随 Eagle 主题色。
- **全新钴蓝 `#1F41AD` 双端图标**：替换移动端全套自适应图标与 Eagle 插件 `logo.png`。

### `v1.2.1`
- **桌面图标与折叠文件夹树**：修复 `drawable-v24` 残留矢量导致已安装桌面图标不更新的问题；改用可折叠树形文件夹与矢量图标。
- **预览「编辑」与外部浏览器跳转**：修复底部抽屉 `z-index` 被大图预览遮挡的问题；点击来源链接默认调用 Android 系统浏览器打开。
- **图片 EXIF 展示**：桌面引擎集成 `kamadak-exif` 新增 `GET /v2/items/:id/exif`，大图预览自动展示相机、镜头、焦距、光圈、快门、ISO 与拍摄时间。
- **删除手机原图修复与可见开关**：修复 Android 13–16 `MediaStore` 预检屏蔽小米/OEM 相册 URI 的问题，并新增 `_data` / `(DISPLAY_NAME, SIZE)` 唯一匹配兜底与快捷开关。
- **首次引导页与按钮居中**：无已配对设备时自动进入引导页完成扫描/扫码/配对后再进主界面；修复局域网「重连」等胶囊按钮居中对齐。

### `v1.2.0`
- **电脑图库反向整理**：打通 `PATCH /v2/items/:id`、`POST /v2/items/batch-update` 与 Eagle Bridge `/internal/item/update`，支持单图/批量修改星级、标签、文件夹、注释与来源链接。
- **纯链接 / 纯文本灵感入库**：新增 `POST /v2/note` 与 `/internal/note`，无图时也可直接将网址或文本卡片存入 Eagle。
- **多维筛选与排序**：`/v2/items` 与手机图库新增星级、格式、排序筛选。
- **大图元信息 + 存入手机相册**：大图预览展示 Eagle 色板、注释、尺寸与来源链接，新增 Android `MediaStore` 原生保存至 `Pictures/Eagle Sync`。
- **传输去重提醒、可选询问删手机原图与色板搜图**：新增 `POST /v2/items/check-duplicates`、Android 11+ `createDeleteRequest` 确认删原图及基于 `palettes` 的相似色搜索。

### `v1.1.0`
- Rust `core-protocol` + `desktop-engine` Sidecar（`PUT /v2/stream` 原始二进制流直传 + `stdin` EOF 防僵尸退出 + mDNS 广播）。
- `eagle-plugin` 回环桥接与窄卡片 UI；`mobile-app` Tauri 2.0 Android 客户端与系统双向分享桥。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
