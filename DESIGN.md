# Eagle Sync — UI/UX 重构设计规范 (`DESIGN.md`)

> 适用范围：`eagle-sync/mobile-app`（Tauri 2.0 Android 端）与 `eagle-sync/eagle-plugin`（Eagle 4.0 桌面窄卡插件端）。  
> 核心约束：**严格 1:1 功能守恒（零新增、零删减）**、锁定现有原生 HTML/CSS/JS 技术栈与依赖（零新依赖）、图片内容优先、双端同源 Design Tokens。

---

## 1. 统一 Design Tokens（双端同源，自适应深浅主题）

通过 `color-scheme: light dark` 与 `@media (prefers-color-scheme: light)` 自动响应系统 / Eagle 主题（不增设额外手动开关，遵守功能守恒）。主强调色锚定新版图标的钴蓝色系，所有画布保持低饱和中性灰阶，绝不抢夺摄影/插画素材的色彩主角地位。

### 1.1 色彩阶梯（Named Tokens）

| Token | 语义角色 | 深色模式（默认） | 浅色模式（`prefers-color-scheme: light`） |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | 主画布底色 | `#111214` | `#F7F7F8` |
| `--bg-surface` | 工具栏 / 面板 / 底栏表面 | `#191A1D` | `#FFFFFF` |
| `--bg-elevated` | 控件激活态 / 弹窗表面 | `#222428` | `#EFEFF2` |
| `--bg-subtle` | 轻量输入槽 / 次级底块 | `#151618` | `#F2F3F5` |
| `--bg-scrim` | 全屏看图暗房 / 模态遮罩 | `#0A0B0C` / `rgba(0,0,0,0.62)` | `#111214`（看图保持暗房底色）/ `rgba(17,18,20,0.42)` |
| `--text-primary` | 标题、正文、操作标签 | `#F2F3F5` | `#16181D` |
| `--text-secondary` | 辅助说明、次要元数据 | `#9BA1AA` | `#5C626E` |
| `--text-tertiary` | 占位符、空态弱提示 | `#686E78` | `#8A909B` |
| `--border-hairline` | 分隔线、控件边界 | `rgba(255,255,255,0.08)` | `rgba(22,24,29,0.09)` |
| `--border-strong` | 聚焦框、激活态边界 | `rgba(255,255,255,0.16)` | `rgba(22,24,29,0.18)` |
| `--accent` | 主操作、选中态（呼应新图标钴蓝） | `#3B82F6` | `#1F41AD` |
| `--accent-soft` | 选中胶囊 / 标签浅底 | `rgba(59,130,246,0.16)` | `rgba(31,65,173,0.10)` |
| `--accent-text` | 激活态胶囊 / 链接文字 | `#93C5FD` | `#1F41AD` |
| `--semantic-online` | 在线绿 / 导入成功 | `#22C55E` | `#16A34A` |
| `--semantic-warn` | 疑似重复提示 / 等待中 | `#F59E0B` | `#D97706` |
| `--semantic-danger` | 错误 / 停止 / 移除警告 | `#EF4444` | `#DC2626` |
| `--semantic-star` | 星级评分高亮 | `#F59E0B` | `#D97706` |

### 1.2 字体排版与数字规范

- **系统无衬线字体栈**：`--font-sans: "PingFang SC", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Noto Sans SC", "Microsoft YaHei", sans-serif;`
- **等宽字体（仅用于 IP、端口、配对码、HEX 色值、URL）**：`--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;`
- **数字等宽锁定**：全局数据区域启用 `font-variant-numeric: tabular-nums;`（覆盖队列项数、上传速率 `MB/s`、图库总数、分页 `1 / N`、尺寸、文件大小、EXIF 参数、时间戳、标签计数）。
- **字号阶梯与行高**：
  - `18px / 600`：引导页主标题
  - `15px / 600`：抽屉与模态标题、主按钮（移动端）
  - `14px / 400`：移动端默认正文（`line-height: 1.55`）
  - `13px / 500`：桌面插件基准正文、切换器与按钮（`line-height: 1.5`）
  - `12px / 400–500`：辅助说明、表单标签、列表副标题（`line-height: 1.5`）
  - `11px / 500`：仅限网格角落微型角标，可交互按钮文字统一 `>= 12px`

### 1.3 8pt 间距、圆角与触控热区规范

- **间距节奏**：基础步进 `4 / 8 / 12 / 16 / 20 / 24px`；页面左右安全边距 `16px`。
- **克制圆角层级**：
  - `6px`：网格角落微型角标
  - `8px / 10px`：次级按钮、输入框、图标按钮、桌面列表行
  - `12px`：缩略图瓦片、主行动按钮、分段容器
  - `16px`：移动端半屏抽屉顶部圆角
  - `999px`：仅用于状态胶囊、标签芯片（Chips）与提示 Toast
- **移动端热区硬标准（`mobile-design`）**：
  - 手机端所有可点击控件**实际点击区域（本体或透明 `::after` 扩展热区）>= 44×44px**；
  - 禁用 `:hover` 依赖，所有交互提供 `:active` 按压态反馈；
  - 严格适配 `100dvh`、`env(safe-area-inset-top)` 与 `env(safe-area-inset-bottom)`；
  - 所有文本容器配 `min-width: 0` 与省略/换行边界，保证 `360px` 小屏零横向溢出。

---

## 2. Tauri 手机端全新布局架构 (`mobile-app` — 方案 A+：无边画廊 + 底部悬浮变形药丸)

### 2.1 核心突破：为什么选方案 A+？

旧版在大屏手机顶部同时堆叠「设备胶囊 + `传给电脑 | 电脑图库` 分段条」，底部又叠两排横向盲滑胶囊和多选栏，压缩画布且拇指频繁跨屏倒手。新版**方案 A+** 实现三大跨越：
1. **去掉传统实心通栏，采用「轻浮标 + 无边画廊 + 底部悬浮变形药丸（Floating Morphing Dock）」**；
2. **Scroll-to-Hide 图库头**：进入「电脑图库」时 1:1 完整展示全部搜索与筛选；手指下滑浏览照片墙时顶部搜索/筛选栏顺滑收起让出 92%+ 屏幕看图，上拉立刻召回；
3. **单悬浮坞原地变形**：平时为居中悬浮的双态切换药丸（`传给电脑` ↔ `电脑图库`）；在图库选中素材时，这颗悬浮药丸原地平滑变形为多选操作台（`取消 | 整理 | 存相册 | 分享 (N)`）。

### 2.2 新版视觉线框（方案 A+）

```text
+--------------------------------------------------+
| [● 设备名 · 资源库名 ⌄]            [1,284 · 多选] |  ← 48px 极轻透明顶栏（不设厚重底边）
+--------------------------------------------------+
| [图]   [图]   [图]   (全宽 3px 间距无框照片墙)     |
| [图]   [图]   [图]   图库浏览下滑时搜索/筛选自动    |
| [图]   [图]   [图]   收起(Scroll-to-Hide)，上拉    |
| [图]   [图]   [图]   即召回，100% 聚焦图片本身     |
|--------------------------------------------------|
| [📁 文件夹]     [# 标签]     [★ 评分]             |  ← 视图1：3等分无盲滑属性行（仅传图态显示）
| [注释] [链接] [删原图:关]        [  发送 (N)  ]   |  ← 全部一眼可见，零横向裁切
|        +--------------------------------+        |
|        |  [ 传给电脑 ]  |  [ 电脑图库 ]  |        |  ← 底部悬浮磨砂/表面药丸（多选时原地变形
+--------------------------------------------------+    为: [取消] [整理] [存相册] [分享 (N)]）
```

### 2.3 新版关键改造细节

1. **轻顶栏（`header.top-nav`）**：
   - 仅放左侧 `#deviceCapsuleBtn`（`● 设备名 · 资源库名 ⌄`，44px 触控热区）及右侧图库上下文信息（`#libTotalCount` 与 `#multiSelectBtn`），取消厚重底框与分段条占位。
2. **底部悬浮变形药丸（`nav.bottom-dock` 与 `#selectionBar`）**：
   - 居中悬浮于安全区上方（`bottom: max(12px, env(safe-area-inset-bottom))`），圆角 `999px`，轻微描边 `1px solid var(--border-strong)`（无浮夸发光）；
   - 包含 `#tabSendBtn`（`传给电脑`）与 `#tabLibraryBtn`（`电脑图库`），单按钮高 `44px`；
   - 当图库进入多选且 `selectedIds.size > 0`（或 `multiSelectMode` 选中项）时，`nav.bottom-dock` 隐藏，由同位置悬浮胶囊形态的 `#selectionBar`（`取消 | 整理 | 存相册 | 分享 (N)`）**原地接管**，避免底部双栏堆叠。
3. **视图 1「传给电脑」：3 等分属性台 + 悬浮送出舞台**：
   - **队列头 (`#queueStatusBar`)**：精简为一行项数统计 + 右侧紧凑按钮（`多选` / `全选` / `+ 添加` / `清空`），检测到重复时上方/右侧轻提示 `跳过重复 (N)`，去掉拥挤副标题 `.queue-hint`。
   - **底部操作台（悬浮坞上方紧凑停靠）**：
     - 第一排：`文件夹`、`标签`、`评分` 按 `grid-template-columns: repeat(3, minmax(0, 1fr))` 3 等分铺开；`#starPopover` 改为相对 `.star-pill-anchor` 向上定位（`bottom: calc(100% + 8px); right: 0;`），消除展开输入框时的错位遮挡；
     - 第二排：左侧紧凑功能组 `注释`、`链接`、`删原图: 关/开`（全可见、零盲滑），右侧 `发送 (N)` / `收藏链接 / 笔记` 主按钮，统一 `44px` 高度。
4. **视图 2「电脑图库」：Scroll-to-Hide 顶部筛选 + 4 等分矩阵**：
   - 顶部 `.lib-topbar` 包含全宽搜索框（`42px`）、作用域行（`文件夹` | `标签` | `未分类` | `重置`）以及 4 等分精筛行（`星级` | `格式` | `颜色` | `排序`），全部 8 项入口零横向盲滑；
   - 通过 `#libScroll` 滚动方向监听切换 `.lib-topbar.is-collapsed`（下滑超过 `48px` 时平滑收起顶部筛选，上滑 `> 12px` 或回到顶部 `scrollTop < 24` 立刻展开），**保留 100% 功能入口同时实现 92%+ 沉浸照片墙**。
5. **全屏看图（`#previewModal`）、抽屉与首次引导（`#onboardingView`）**：
   - **暗房看图**：`#previewModal` 无论系统浅色/深色均保持 `#0A0B0C` 中性暗房底色确保观片色准，最大化 `#previewMediaWrap` 占比；元信息采用紧凑流（参数+EXIF+色板+2行限高备注+来源链接+标签），底栏 3 等分 `编辑` / `存相册` / `分享` 统一 `44px` 高度。
   - **扁平化抽屉去套卡**：`#deviceDrawer`、`#folderSheet`、`#tagSheet`、`#itemMetaSheet`、`#libFilterSheet`、`#libColorSheet` 全部取消“卡套卡”，改用 Section 标题 + `1px` 分隔线列表，`.sheet-backdrop`（`110`）/`.bottom-sheet`（`120`）置顶于 `#previewModal`（`90`）之上。
   - **首次引导页（`#onboardingView`）**：顶部换用新版钴蓝几何 Eagle 标徽 + 一句话导语 → 最核心按钮 **`扫码配对`** → `局域网发现的电脑` 分隔线列表 → 简洁 **`手动输入配对`** 表单 → 底部 `44px` 热区 **`先离线试用`**。

---

## 3. Eagle 桌面插件端重构方案 (`eagle-plugin`)

```text
+------------------------------------+
| [● 资源库名 · 2 在线]        [⚙]  |  ← 桌面顶栏（16px 左右边距，双主题适配）
+------------------------------------+
|                                    |
|        +------------------+        |
|        |   [ QR Code ]    |        |  ← 164px 精简二维码区（去重阴影）
|        +------------------+        |
|         配对码 [ 8A3F9K ]          |  ← 等宽 tabular-nums，点击复制
|     手机扫码或输入配对码连接        |
|                                    |
+------------------------------------+
| 最近传输                     3 项  |  ← 扁平分组标题 + 32px 紧凑分隔线行
| ---------------------------------- |
| image_01.png           10:42   ✓   |
| banner.jpg             10:41   ✓   |
+------------------------------------+
```

1. **自适应 Eagle 深色 / 浅色外观**：通过统一 CSS Variables + `@media (prefers-color-scheme: light)` 自动切换浅色/深色中性画布，同时在 `desktop/app.js` 检测 `eagle.app?.theme` 同步 `data-theme="light|dark"` 属性。
2. **手机风上拉抽屉 → 桌面原位设置子视图**：`#settingsOverlay` 取消底部遮罩滑出抽屉，改为铺满 `348×580` 小窗的原位设置面板（顶部固定返回/关闭栏 + 端口状态，中部表单分组，底部固定启停条）。
3. **去除浮夸重阴影与重复套卡**：移除 `.qr-card` 与 `.toast` 重阴影，改用 `1px` 细边框；`.recent-list` 改为桌面紧凑分隔线行，时间与计数启用 `tabular-nums`。

---

## 4. 功能 1:1 映射核对表（无新增、无删减）

### 4.1 手机端 (`mobile-app`) 全量映射

| 原功能模块与元素 | 原位置 | 新版位置与呈现方式 | 变更状态 |
| :--- | :--- | :--- | :--- |
| `#onboardingView`（入站提示、扫码配对及取景器、发现列表+刷新、手动 IP/端口/配对码+错误提示、离线跳过） | 首次启动全屏引导 | 保留为首屏无框流式引导页，全部控件与逻辑不变，放大触控热区 | 1:1 保留 |
| `#deviceCapsuleBtn` + `#capsuleDot` + `#capsuleText` | 顶部居中胶囊 | 顶部轻导航左侧/居中胶囊（视觉 `36px`，触控热区 `44px`） | 1:1 保留 |
| `#tabSendBtn` / `#tabLibraryBtn` | 顶部栏第二行 | **重构迁移至底部 `nav.bottom-dock`**（拇指黄金热区，高度 `52px`） | 布局优化，1:1 保留 |
| `#emptyDropZone`（点击选图/视频 + `<input type="file">` 回退） | `传给电脑` 空态区 | 保留于 `传给电脑` 主画布，扁平虚线槽，去掉冗余装饰 | 1:1 保留 |
| `#queueStatusBar`（数量摘要、`跳过重复`、`全选`、`多选`、`+ 添加`、`清空`） | `传给电脑` 网格上方 | 保留在网格上方，去掉冗余挤压文案，全按钮满足 `44px` 热区 | 1:1 保留 |
| `#queueGrid`（缩略图、扩展名回退、视频标、`已存在`标、自定义属性角标、单图`×`、环形进度+`MB/s`+`✓`/`!`、轻点编辑、长按多选） | `传给电脑` 主画布 | 保留于 `传给电脑` 3 列网格，`4px` 间距突出图片，扩展操作热区 | 1:1 保留 |
| `#inlineInputsWrap`（`注释`/`链接`输入与各自清空`×`） | 底部工具栏折叠区 | 保留在属性操作台上方，展开时平滑占位 | 1:1 保留 |
| `#sendFolderPill`、`#sendTagPill`、`#sendStarPill` + `#starPopover` | 横向滚动第1排 | **重构为底部 3 等分网格行（零横向盲滑）**；`#starPopover` 相对锚点向上弹出 | 布局优化，1:1 保留 |
| `#quickDeleteTogglePill`、`#toggleAnnotationBtn`、`#toggleWebsiteBtn`、`#sendPrimaryBtn` | 横向滚动+底部操作行 | **重组入底部操作台第二行**，全部一眼可见、零裁切，统一 `44px` 热区 | 布局优化，1:1 保留 |
| `#libSearchInput` + `#libSearchClearBtn` + `#multiSelectBtn` + `#libTotalCount` | `电脑图库` 顶栏与筛选末尾 | `#libTotalCount` 与 `#multiSelectBtn` 上移至顶部轻栏右侧；搜索框独占首行 | 布局优化，1:1 保留 |
| 筛选胶囊（文件夹、标签、未分类 + 星级、格式、颜色、排序 + 重置） | 单行 7+ 颗横向滚动条 | **重构为作用域行（3项+重置）+ 4 等分矩阵行（星级/格式/颜色/排序），零盲滑** | 布局优化，1:1 保留 |
| `#libGrid` + `#libEmpty` + `#libRetryBtn` + `#libLoadMoreBtn` + `#libSentinel` | `电脑图库` 主滚动区 | 保留于 3 列画廊网格（`3px` 紧致间距），突出图片内容 | 1:1 保留 |
| `#selectionBar`（下载进度、`取消`、`整理`、`存相册`、`分享 (N)`） | 叠在底部导航上方 | **多选时原地平滑替换底部导航坞**（单底栏不堆叠），全按钮 `44px` | 布局优化，1:1 保留 |
| `#deviceDrawer`（扫码开关与相机、手动 IP/端口/配对码、mDNS 发现+刷新+重连/填入、历史设备+移除、`#askDeleteOriginalsToggle`） | 底部抽屉 | 保留全部功能，取消卡套卡改为分隔线清单，提升单行与按钮热区 | 1:1 保留 |
| `#folderSheet`、`#tagSheet`、`#libFilterSheet`、`#libColorSheet`、`#itemMetaSheet` | 底部抽屉 | 保留全部交互模式与控件，去除双层套框，扩充 `44px` 触控区 | 1:1 保留 |
| `#previewModal`（关闭、文件名、尺寸/大小/星级、大图/视频、EXIF 条、色板点击搜色、注释、链接外跳浏览器、标签、`编辑`/`存相册`/`分享`） | 全屏弹窗 | 保留全部元素，压缩下方元信息纵向占位，保障看图空间，底栏统一 `44px` | 1:1 保留 |
| 系统能力（20 个 invoke 命令、6 个事件、9 层返回栈+双击退出、Toast） | 全局运行时 | 完全不改动任何绑定 ID、命令参数与事件流 | 1:1 保留 |

### 4.2 Eagle 桌面插件端 (`eagle-plugin`) 全量映射

| 原功能模块与元素 | 原位置 | 新版位置与呈现方式 | 变更状态 |
| :--- | :--- | :--- | :--- |
| 顶栏状态胶囊（`#serviceDot`、`#libraryNameValue`、`#clientChip`）与 `#openSettingsBtn` | 顶栏左右 | 保留于桌面顶栏，统一双端 Token 与清晰对位 | 1:1 保留 |
| 中部配对区（`#qrFrame` / `#qrImage` / `#qrPlaceholder`、`#mainPairingCodeBtn` / `#mainTokenValue`、提示文案） | 中部居中区 | 保留于中部展示，去掉重阴影，适配深浅双主题外框 | 1:1 保留 |
| 底部最近传输区（`#uploadCountBadge`、`#logEmpty`、`#logList` 最多 5 条含时间与 `✓`/`✕` 报错悬停） | 底部卡片 | 保留于底部区域，去除套卡改为简洁分隔线列表 + `tabular-nums` | 1:1 保留 |
| 设置面板（`#portPill`、`#closeSettingsBtn`、`#nicSelect`、`#refreshNicBtn`、`#tokenDisplay`、`#copyTokenBtn`、`#refreshTokenBtn`、`#pairingUrlInput`、`#copyUrlBtn`、`#restartEngineBtn`、`#minimizeBtn`、`#serviceStateText`、`#toggleServerBtn`、遮罩/Esc 关闭） | `#settingsOverlay` 底部抽屉 | 转为贴合 `348×580` 桌面小窗的**原位全区设置面板**，所有控件 ID 与逻辑 100% 保留 | 1:1 保留 |
| `#toast` 提示 | 底部悬浮胶囊 | 保留于底部居中，去掉重阴影改为清晰边框表面 | 1:1 保留 |

---

## 5. 去 AI 味与规范自审

1. **摆脱“电脑网页缩小版”惯性**：彻底放弃旧版将 Tab 放在大屏手机顶部的桌面思维，让 Tab 导航、上传属性、发送主按钮和图库多选栏全部自然落位在屏幕底部的单手拇指扇区，并消除所有盲滑滚动条。
2. **避免模板色调与浮夸装饰**：不采用紫粉渐变、暗黑荧光绿/暖陶土套路，仅使用沉稳中性灰白阶梯与呼应 App 图标的钴蓝主强调色；去掉所有卡片重扩散阴影。
3. **打破“SaaS 套卡症候群”**：消除抽屉/面板内“外层圆角框 + 内层圆角框”的多层套框堆叠，统一用 `1px solid var(--border-hairline)` 分隔线与留白建立信息层级。
4. **文字与触控自审**：全局数字启用 `tabular-nums`，正文字号/行高拉升至 `1.5–1.55`，所有可点控件 `>= 44×44px`（含扩展热区），`#starPopover` 改回相对锚点定位消除错位风险。

---

## 6. 第三阶段拟修改文件清单

1. **Tauri 手机端 (`eagle-sync/mobile-app`)**：
   - [src/index.html](file:///d:/OneDrive/OneDrive%20-%20Default%20Directory/Pictures/%E7%9B%B8%E7%89%87.library/Eagle%20Agent/eagle-sync/mobile-app/src/index.html)（迁移底栏导航坞 `nav.bottom-dock`、重组 3 等分/4 等分无盲滑属性与筛选区、保持全部 ID 100% 不变）
   - [src/styles.css](file:///d:/OneDrive/OneDrive%20-%20Default%20Directory/Pictures/%E7%9B%B8%E7%89%87.library/Eagle%20Agent/eagle-sync/mobile-app/src/styles.css)（双主题 Tokens、底部单栏互斥替换、44px 触控热区、画廊级 `3px/4px` 网格、去套卡分隔线、相对定位 `#starPopover`、`tabular-nums`）
   - [src/js/app.js](file:///d:/OneDrive/OneDrive%20-%20Default%20Directory/Pictures/%E7%9B%B8%E7%89%87.library/Eagle%20Agent/eagle-sync/mobile-app/src/js/app.js)（同步底栏切换状态、多选底栏替换底部导航逻辑及文案微调，不改动任何 Rust IPC/状态核心逻辑）
   - 重新运行 `npm run build` 生成 `dist/*`
2. **Eagle 桌面插件端 (`eagle-sync/eagle-plugin`)**：
   - [index.html](file:///d:/OneDrive/OneDrive%20-%20Default%20Directory/Pictures/%E7%9B%B8%E7%89%87.library/Eagle%20Agent/eagle-sync/eagle-plugin/index.html)
   - [desktop/styles.css](file:///d:/OneDrive/OneDrive%20-%20Default%20Directory/Pictures/%E7%9B%B8%E7%89%87.library/Eagle%20Agent/eagle-sync/eagle-plugin/desktop/styles.css)
   - [desktop/app.js](file:///d:/OneDrive/OneDrive%20-%20Default%20Directory/Pictures/%E7%9B%B8%E7%89%87.library/Eagle%20Agent/eagle-sync/eagle-plugin/desktop/app.js)（仅同步 `eagle.app?.theme` 到 `data-theme`，零业务逻辑改动）
