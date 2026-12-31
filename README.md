<p><img src="src/client/assets/app-icon.png" alt="红果开源播放器：开放圆环与播放键图标" width="96" height="96"></p>

# 红果开源播放器 (Hongguo Open Player)

[![CI](https://github.com/zfdang/hongguo-open-player/actions/workflows/ci.yml/badge.svg)](https://github.com/zfdang/hongguo-open-player/actions/workflows/ci.yml)
[![Release](https://github.com/zfdang/hongguo-open-player/actions/workflows/build-release.yml/badge.svg)](https://github.com/zfdang/hongguo-open-player/actions/workflows/build-release.yml)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)

一款红果短剧跨平台桌面播放客户端（支持 macOS、Windows 与 Linux）。无需安装安卓模拟器，内置流媒体解密与本地代理，提供剧目检索、演员与作品浏览、沉浸式观影和本地进度记忆。

---

## 📸 界面预览

以下截图来自桌面版实际运行界面，剧目、弹幕和榜单内容会随来源更新。

### 播放、弹幕与剧集/系列季切换

在播放页观看短剧、调整弹幕和播放设置；右侧侧栏不仅支持按分组快速切换剧集，还能一键查看并换季播放同一系列短剧。

![短剧播放界面：视频上方显示弹幕，右侧展示剧目介绍、系列全季与分组选集](docs/screenshots/theater-playback.jpg)

### 系列全季排序选看

针对拥有多季的短剧，系统自动识别并提取基础剧名，将系列所有季目按顺序（第 1 季到末季）严格升序排列展示；支持在侧栏面板或大图卡片弹窗中直接换季播放，告别手动重新搜索。

![系列全季对话框：多季短剧严格按顺序排好序，清晰展示当前播放季与各季信息，支持点击即播](docs/screenshots/series-seasons.jpg)

### 浏览短剧

从热门榜单和分类浏览短剧，通过海报、集数和简介挑选想看的内容。

![热门短剧目录：顶部提供分类导航和搜索，下面以海报卡片展示短剧](docs/screenshots/catalog-overview.jpg)

### 搜索与最近搜索

搜索剧名、演员或题材；再次点击搜索框时，可直接选择本地保存的最近搜索。

![搜索结果及最近搜索下拉列表](docs/screenshots/search-history.jpg)

### 剧星榜与演员作品

浏览剧星榜和人气变化，筛选演员并进入主页查看参演作品。

![剧星榜：演员筛选和按排名排列的演员卡片](docs/screenshots/actor-ranking.jpg)

---

## ✨ 核心特性

* **🚀 免模拟器极速播放**：直接在桌面端原生直连播放，告别笨重的安卓模拟器；
* **🎬 实时流式解密代理**：内置基于 Spade-A 派生算法的 CENC-MP4 流式解密中间件，动态重写 MP4 容器（消除 `sinf` 还原为 `avc1`/`hvc1`），支持标准 HTTP Range 分片请求与 Seek 拖拽；
* **🎞️ ByteVC2 播放**：下载加密片源后边转码边播放；跳转到尚未转换的位置时需等待相应片段生成，不支持分片播放时会自动回退到完整转换；
* **🎞️ 分集选择、系列全季与连续播放**：通过匿名设备协议获取剧目分集，支持上一集、下一集及自动连播；针对多季短剧智能聚合系列各季目并严格升序排序，支持在播放侧栏直接选集、切季，或呼出系列全季弹窗快速换季选看；
* **📋 剧名一键复制与选看**：剧目详情弹窗支持文本自由高亮复制与一键复制剧名到剪贴板，方便检索分享；
* **⚡ 按需读取与预加载**：按播放器请求的 Range 范围读取并解密媒体，兼容路径支持并发分块下载；条件允许时预取下一集信息，减少连播等待；
* **🔎 最近搜索**：搜索框保存最近 10 条搜索，支持再次搜索、单条删除和清空；
* **💬 弹幕**：观看时可开启弹幕，并调整显示行数、滚动速度和不透明度；
* **🌟 剧星榜与演员主页**：顶部「剧星榜」入口支持分页浏览演员排名与人气信息；点击演员查看简介、合作演员及参演短剧，作品列表可加载更多，点击作品即可进入播放；
* **📱 沉浸式影院视效**：智能画幅自适应（横屏 16:9 / 竖屏 9:16 均按最大视口等比铺满），支持一键全屏、双击全屏、铺满模式与选集侧栏收展；
* **⌨️ 快捷键对齐移动端**：
  * `空格` / `K`：播放 / 暂停
  * `P`：桌面版播放或暂停时连拍，保存当前帧和前后各 5 帧（最多 11 张原分辨率 JPG），不含播放图标、控件和弹幕。Windows 和 macOS 均保存到系统「图片」目录下的 `hongguo` 文件夹，按文件名排序即可逐帧挑选。片头、片尾或相邻帧不可用时只保存实际截到的画面。
  * `↑` / `PageUp`：上一集
  * `↓` / `PageDown`：下一集
  * `←`：快退 5 秒（连续按可累加，不受 seek 尚未完成影响）
  * `→`：短按快进 5 秒；长按约 0.3 秒进入 2 倍速播放，按住超过 5 秒升至 3 倍速，松开后自动恢复原倍速（不改变已选择的倍速设置）
  * `F` 或 `双击画面`：全屏切换
  * `J`：显示 / 隐藏选集侧栏
  * `M`：静音 / 恢复声音
* **🕒 本地进度记忆与收藏**：本地持久化保存每部短剧的观看历史、当前集数及精确秒数，支持继续播放与书架收藏；
* **🩹 播放停滞自动重试**：播放中若进度连续 8 秒不推进且缓冲也不再增长，自动刷新码流并从停滞位置续播（每集最多 2 次）；若元数据迟迟未到达、画面一直无法出现，同样在 8 秒后自动重试本集（每集最多 2 次）。仍无法恢复时显示明确提示，可手动重试本集。缓冲持续增长时视为正常慢速加载，不会误触发重试；
* **🖥️ 跨平台原生桌面支持**：同时支持 macOS（Apple Silicon 与 Intel 架构）、Windows（x64）及 Linux（x64），提供原生安装包及免安装便携版（AppImage / deb）。

---

## 🐧 Linux 安装与运行

Linux 版提供两种分发形态，均自带 Electron 运行时与 ByteVC2 解码用的静态 FFmpeg，无需额外安装 Node.js 或模拟器。

**方式一：AppImage（免安装，推荐试用）**

```bash
chmod +x hongguo-open-player-*-linux-x86_64.AppImage
./hongguo-open-player-*-linux-x86_64.AppImage
```

**方式二：deb 安装包（推荐日常使用）**

```bash
sudo dpkg -i hongguo-open-player-*-linux-amd64.deb
# 若提示缺少依赖，再执行：
sudo apt-get install -f
```

安装后会写入 `/opt/红果开源播放器`，并注册应用菜单项「红果开源播放器」与图标，从菜单启动即可。

**Ubuntu 24.04 及部分发行版的沙箱提示**：若启动时报 `The SUID sandbox helper binary was found, but is not configured correctly` 或直接闪退，说明系统的 AppArmor 限制了非特权用户命名空间（AppImage 尤其常见），可任选其一：

```bash
# 1) 临时以关闭沙箱方式启动（AppImage）
./hongguo-open-player-*-linux-x86_64.AppImage --no-sandbox

# 2) 或在 /etc/apparmor.d/ 中为该 AppImage 放行 userns（Ubuntu 24.04+），
#    也可改用 deb 安装包（chrome-sandbox 由 dpkg 正确处理权限）
```

**系统要求**：x86_64 架构，glibc ≥ 2.35（Ubuntu 22.04 / Debian 12 / Fedora 36 及更新版本），需要 GTK3、NSS、GBM 等常规桌面库（deb 依赖会由包管理器自动解析）。

**在 Linux 上构建**：

```bash
npm ci
bash scripts/build-bytevc2-linux.sh   # 可选：编译带 ByteVC2 解码的静态 ffmpeg（需 gcc / make / patch / pkg-config）
npm run build:linux                   # 输出 dist-electron/*.AppImage 与 *.deb
```

`build:linux` 使用 `build/bytevc2/<arch>/ffmpeg` 作为随包解码器；未编译解码器时仍可正常播放 H.264 / HEVC 片源，仅 ByteVC2 片源会退化。

### Linux 上播放 HEVC 片源

桌面版在 Linux 默认不带 HEVC 硬解能力，`canPlayType` 判定不支持时会自动请求兼容片源并启用本地转码：

* 片源只有 HEVC / ByteVC2 时，服务端用随包的静态 ffmpeg 转成 H.264，通过 MSE 渐进输出，首帧通常 1 秒内即可出画；
* 转码为实时进行，CPU 占用较高（2 核机器约跑满 1 核），4K 片源会更吃力；
* 若提示「本集只有 HEVC / ByteVC2 片源……本地转码未生效」，说明安装包内的 `resources/bytevc2/ffmpeg` 缺失或被安全策略拦截，可重新安装或检查文件权限。

## 🩺 提示「上游风控冷却中，约 1 分钟后自动恢复」

这条提示不是安装包或系统的问题，而是本地服务判定「上游取址接口全通道返回空响应」后主动做的熔断保护：

* App 取址接口（`multi_video_model`）对匿名设备 / 出口 IP 有风控，命中时仍返回 HTTP 200 但正文为 0 字节，日志里表现为 `outcome:"EMPTY_RESPONSE"`；
* 熔断窗口内服务会快速失败并提示上述文案，避免高频重试继续延长惩罚窗口；
* 服务会自动降级到 `openhongguo` 备用通道取址，因此通常仍能正常播放，只是首次会慢几秒。

自 1.0.1 起：一旦确认 App 通道处于风控状态，接下来 **10 分钟内直接走备用通道**，不再向上游发无效请求，该状态跨应用重启保留；点击「更换设备信息」会立即重置回主通道。若两个通道同时不可用，请优先检查网络出口（数据中心/共享 IP 更容易被风控）、代理与去广告规则（Clash 类规则常拦截 `fqnovel.com` 域名）。

诊断日志位置：`~/.config/hongguo-open-player/logs/app.log`，关注 `AppRequest` 中的 `outcome`、`response_bytes`，以及 `AppSource` 的「通道降级模式」/「降级 openhongguo」记录。

## 🍎 macOS 提示“应用已损坏，无法打开”



目前 macOS 安装包未使用 Apple 开发者证书签名和公证，系统的安全检查可能阻止其打开，并提示“应用已损坏”。同样的提示也可能由下载损坏或文件被篡改引起。

请先从项目的 [GitHub Releases](https://github.com/zfdang/hongguo-open-player/releases) 重新下载安装包，选择适合自己 Mac 的版本，并将应用拖入“应用程序”文件夹。如果确认应用来自官方发布页面且未被篡改，仍然无法打开，可以打开“终端”并执行：

```bash
xattr -dr com.apple.quarantine "/Applications/红果开源播放器.app"
```

这条命令只移除该应用及其内部文件的下载隔离标记，不会关闭整个系统的安全检查。完成后重新打开应用。如果应用安装在其他位置，请将命令中的路径替换为实际路径；也可以输入 `xattr -dr com.apple.quarantine ` 后，将应用拖到终端窗口自动填入路径。如果提示权限不足，可在同一命令前加 `sudo `，并按提示输入 Mac 的登录密码。

移除隔离标记会绕过此应用的部分安全检查，请只对确认可信的文件使用。如果系统明确提示包含恶意软件，或重新下载后仍怀疑文件损坏、被篡改，请勿运行该命令。更多说明请参阅 [Apple 的安全打开应用指南](https://support.apple.com/zh-cn/102445)。

## 播放取址诊断

运行日志中的 `[AppRequest]` 记录每次 App 接口响应：接口域名和路径、HTTP 状态、耗时、正文长度、业务码和 `logid`。同一次播放的主接口与备用接口通过 `playback_id` 关联；`request_id` 标识单次请求，`device_key` 是设备身份的摘要。空正文仅标记为 `EMPTY_RESPONSE`，不能单凭此项认定设备被封禁。

设备会话信息包括最近使用、成功和失败时间、请求计数、连续失败次数、请求前闲置时长，以及匹配当前接口的 Cookie 名称、数量和最近有效期。日志不记录 Cookie 值、签名或响应正文；`GET /api/device` 的 `session` 字段提供当前会话摘要，仍需播放器本地会话认证。

响应中的 `Set-Cookie` 会按域名、路径及有效期更新，即使响应为空或 HTTP 状态为错误也会处理。Cookie 变化立即保存到设备文件，常规使用统计最多每 30 秒保存一次；重启会加载有效期信息。旧设备请求的响应不会更新新设备。旧版设备文件只迁移 `install_id`、`store-region`、`store-region-src` 三个协议身份 Cookie，其余旧 Cookie 因缺少作用域信息不迁移；保留现有排除 `ttreq` 的行为。此维护不会自动注册或轮换设备。

## 🏗️ 架构设计与文档

当前实现采用 **Electron 桌面窗口 + Node.js / Express 本地服务 + Vue 界面**，观看历史、收藏和最近搜索以本地 JSON 文件保存。早期方案中的 SwiftUI、AVPlayer 和 SQLite 选型不代表当前实现。

运行指南、实现记录与早期研究文档位于 `docs/`：

* [🚀 快速开始与安装指南](docs/快速开始.md)
* [🎮 播放器交互设计与键盘焦点](docs/播放器交互设计.md)
* [📐 产品设计与技术架构（早期方案）](docs/产品设计与技术架构.md)
* [🔍 参考项目架构解析：hongguo-player](docs/hongguo-player-architecture.md)
* [🔍 参考项目架构解析：hongguo-drama](docs/hongguo-drama-architecture.md)
* [🔍 参考项目架构解析：hongguo-downloader（云端交付链路）](docs/hongguo-downloader-architecture.md)
* [🧪 真机接口验证与方案报告](docs/验证与实现方案.md)

---

## 💡 参考项目与致敬 (Acknowledgements & References)

在本项目的设计与开发过程中，参考了社区中相关优秀开源项目的实践与研究：

### 🔐 视频流解密与核心算法参考
* [`zhangbaio/hongguo`](https://github.com/zhangbaio/hongguo)：红果短剧协议解析与媒体解密开源研究项目，提供了 CENC 解密与移动端协议处理参考；
* [`N3urda/hongguoTV`](https://github.com/N3urda/hongguoTV) / [`woshishiq1/drpys`](https://github.com/hjdhnx/drpy-node)：开源短剧爬虫与算法派生实践，提供了基于 Spade-A 派生 AES 密钥的计算逻辑参考；
* [`jackotom/hongguo-drama`](https://github.com/jackotom/hongguo-drama)：提供了 MP4 CENC 容器格式重写（消除 `sinf` 还原为 `avc1`/`hvc1`）及媒体处理参考。
* [`wxyzh/ffmpeg-bvc2`](https://github.com/wxyzh/ffmpeg-bvc2)：提供了基于 FFmpeg 的 ByteVC2 解码补丁及构建方案参考。
* [`librempeg/librempeg`](https://github.com/librempeg/librempeg)：提供了 ByteVC2 解码支持，是上述解码补丁的上游来源。

### 🖥️ 客户端产品与交互设计参考
* [`Mediabunny`](https://github.com/Vanilagy/mediabunny)（MPL-2.0）用于读取视频帧时间戳和解码连拍画面。
* [`yangbin1322/hongguo-player`](https://github.com/yangbin1322/hongguo-player)：原第三方 macOS 客户端，提供了 9:16 沉浸式竖屏观影体验与原型交互参考。

### ☁️ 云端长任务与交付链路参考
* [`parallelpan/hongguo-downloader`](https://github.com/parallelpan/hongguo-downloader)：公开的架构与工程实践文档（CC BY-NC 4.0，不含可执行源码），提供了表级任务队列、下载与整包打包解耦、OSS 流式 ZIP、伸缩组单机自愈等设计取舍的参考；解析见 [参考项目架构解析：hongguo-downloader](docs/hongguo-downloader-architecture.md)。该项目线上另有按取件集数计费的服务，此处仅作技术交流。

---

## ⚖️ 免责声明与版权声明

1. **学习与技术交流**：本项目仅供个人学习、多媒体流处理与跨平台桌面应用开发技术交流研究，不用于任何商业用途。
2. **参考开源项目**：因可能存在版权风险，本项目的所有内容与实现逻辑**均参考社区已开源的项目与公开网络技术资料**。
3. **内容来源与版权**：所有短剧音视频数据与元信息均实时请求自公开网络服务，本项目不提供、不存储亦不分发任何音视频资源文件。请支持正版内容。
4. **侵权与异议联系**：本项目高度尊重原创内容与相关知识产权。对于可能存在的侵权行为，如果有人觉得不合适，请联系作者进行处理（可通过 GitHub 提交 Issue 或联系作者），作者将在核实后第一时间进行删除或修改。
