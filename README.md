# Eagle Sync

局域网高速双向同步工具，连接 **Android 手机端（Tauri 2.0 Mobile）** 与 **桌面端 Eagle 4.0 资源库（Rust Sidecar + 极薄插件桥）**。

核心目标：**榨干局域网带宽实现原图双向高速传输**，并打通 Android 原生系统双向分享闭环（相册 / 小红书 / 浏览器分享入 Eagle；手机浏览电脑 Eagle 图库并秒拉原图转发微信等 App）。

---

## 架构概览

```text
eagle-sync/
├── Cargo.toml           # Rust Workspace（管理 core-protocol & desktop-engine）
├── core-protocol/       # 共享协议层（serde 数据契约、HTTP 头常量、WsEvent）
├── desktop-engine/      # 桌面端 Rust Sidecar（Axum 二进制流传输、mDNS 广播、只读图库索引）
├── eagle-plugin/        # 极薄 Eagle 4.0 插件（127.0.0.1 回环桥接 API、Sidecar 守护、深色窄卡片）
├── mobile-app/          # Tauri 2.0 Mobile（Rust 并发传输 + 极简深色 UI + Kotlin 双向系统分享桥）
└── scripts/             # 端到端协议与集成验证脚本
```

### 数据安全红线

- **只读与写操作彻底隔离**：
  - 浏览图库、搜索、缩略图与原图流（`GET /v2/items*`）由 `desktop-engine` 以只读方式扫描 `<library>.library/images/*.info/metadata.json` 并通过零拷贝 / `Range` 流式输出，绕过 Electron 瓶颈；
  - 所有写入/修改操作（导入素材、修改元数据、添加书签）严格经由回环桥接调用 Eagle 4.0 官方插件 API（`eagle.item.addFromPath`、`item.save()` 等），绝不直接改写 `.library` 下的 `metadata.json`。
- **手机端零残留缓存**：上传入站的临时副本在传输确认后立即从 App 私有缓存 `shared_in/` 删除；转发分享拉取的 `shared_out/` 临时文件会在下次分享前、切回前台 10 秒后与退出应用时自动清理，且绝不擅自写入手机系统相册。

---

## 版本演进

### `v1.3.0`
- **双端视觉与交互重构（方案 A+，1:1 功能守恒）**：统一接入浅色 / 深色自适应用色阶梯与系统无衬线 + `tabular-nums` 等宽数字排版（详见 `DESIGN.md`），零新增/删减业务功能与依赖。
- **Tauri 手机端体验升级**：采用 48px 轻浮标顶栏、图库下滑自动收起的 **Scroll-to-Hide 筛选头**、3 等分零盲滑底部工具栏，以及底部悬浮变形药丸（常态切换 `传给电脑 | 电脑图库`，多选有选中项时原地变形为 `取消 | 整理 | 存相册 | 分享 (N)`）；全面补齐 `>= 44×44px` 触控热区与深色暗房看图底色。
- **Eagle 插件端视觉统一**：去除重投影改用发丝线分隔的紧凑列表行、嵌入式设置子视图与自动跟随 Eagle 主题色。
- **全新钴蓝 `#1F41AD` 桌面应用图标**：替换移动端全套自适应图标与桌面资源。

### `v1.2.1`
- **桌面图标与折叠文件夹树**：修复 `drawable-v24` 残留矢量导致已安装桌面图标不更新的问题（切回深色自适应图标）；移除丑陋的 `📁` emoji，改为可折叠树形文件夹与矢量图标。
- **预览「编辑」与外部浏览器跳转**：修复底部抽屉 `z-index` 被大图预览遮挡的问题；点击来源链接默认调用 Android 系统浏览器打开。
- **图片 EXIF 展示**：桌面引擎集成 `kamadak-exif` 新增 `GET /v2/items/:id/exif`，大图预览自动展示相机、镜头、焦距、光圈、快门、ISO 与拍摄时间。
- **删除手机原图修复与可见开关**：修复 Android 13–16 `MediaStore` 预检屏蔽小米/OEM 相册 URI 的问题，并新增 `_data` / `(DISPLAY_NAME, SIZE)` 唯一匹配兜底与快捷开关。
- **首次引导页与按钮居中**：无已配对设备时自动进入引导页完成扫描/扫码/配对后再进主界面；修复局域网「重连」等胶囊按钮居中对齐。

### `v1.2.0`
- **电脑图库反向整理（#1）**：打通 `PATCH /v2/items/:id`、`POST /v2/items/batch-update` 与 Eagle Bridge `/internal/item/update`，支持手机端单图/批量修改星级、标签（支持批量追加）、文件夹、注释与来源链接并即时同步内存索引与 WebSocket。
- **纯链接 / 纯文本灵感入库（#2）**：新增 `POST /v2/note` 与 `/internal/note`，无图时也可直接将网址通过 `eagle.item.addBookmark` 或纯文本 `.txt` 卡片存入 Eagle。
- **多维筛选与排序（#3）**：`/v2/items` 与手机图库新增星级（精确/最小星级）、格式（PNG/JPG/WEBP/MP4/GIF）、排序（最新/最早/体积/评分）筛选。
- **大图元信息 + 存入手机相册（#4）**：大图预览展示 Eagle 色板、注释、尺寸与可点击来源链接，新增 Android `MediaStore` 原生保存至 `Pictures/Eagle Sync`（用完即删中转缓存）。
- **传输去重提醒（#5）**：新增 `POST /v2/items/check-duplicates` O(1) 查重，入队即标记 `已存在` 并支持一键 `跳过重复`。
- **可选传完询问删手机原图（#6）**：默认关闭；开启后待 Eagle 确认入库，通过 Android 11+ `MediaStore.createDeleteRequest` 弹窗确认清理系统相册原图。
- **色板搜图（#7）**：解析 Eagle `metadata.json` `palettes` 主色调，支持预设/自定义颜色与容差匹配，点击预览色块即可搜相似色灵感。

### `v1.1.0`（基础架构里程碑）
- Rust `core-protocol` + `desktop-engine` Sidecar（`PUT /v2/stream` 原始二进制流直传 + Base64 UTF-8 `X-Upload-Meta`、`stdin` EOF 防僵尸退出、mDNS `_eaglesync._tcp.local.` 广播）。
- `eagle-plugin` 极薄回环桥（`/internal/meta`、`/internal/import`、`/internal/item/update`）与极简深色窄卡片 UI。
- `mobile-app` Tauri 2.0 Android 客户端（并发上传/拉取、设备抽屉与扫码配对、单张素材独立编辑、双视图长按多选、Android 原生返回栈、深色自定义图标，单 `arm64-v8a` Release APK ~8.78 MB）。

---

## 快速构建

### 1. 桌面端 Sidecar 与 Eagle 插件

```powershell
# 编译桌面端 Rust 引擎并放入插件 bin 目录
cargo build --release -p desktop-engine
Copy-Item target\release\desktop-engine.exe eagle-plugin\bin\win32-x64\desktop-engine.exe -Force

# 安装 Eagle 插件依赖
cd eagle-plugin
npm install
```

打开 Eagle 4.0 → **插件** → **开发者选项** → **导入本地插件**，选择 `eagle-sync/eagle-plugin` 即可运行。

### 2. Android 移动端（纯 CLI 构建）

环境要求：Rust (`aarch64-linux-android` target)、Node.js、JDK 21（Gradle 8.x 兼容）、Android SDK & NDK。

```powershell
cd mobile-app
npm install
npm run build

# 编译带 custom-protocol 的 arm64-v8a Release 动态库
cd src-tauri
cargo build --release --target aarch64-linux-android --features custom-protocol
Copy-Item target\aarch64-linux-android\release\libeagle_sync_mobile_lib.so gen\android\app\src\main\jniLibs\arm64-v8a\libeagle_sync_mobile_lib.so -Force

# Gradle 打包并签名（Windows 路径与 OneDrive 优化已在 gradle.properties 中配置）
cd gen\android
.\gradlew.bat assembleArm64Release -x rustBuildArm64Release --no-daemon
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
