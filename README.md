# 走神大师播客上传工具（Podcast Publisher）

一个轻量、本机运行的播客发布网页工具，用来把同一期节目准备并安全提交到：

- 小宇宙主播后台
- 喜马拉雅创作中心
- 网易云音乐达人创作者中心
- Bilibili 创作中心
- YouTube（官方 Data API）

日常操作在浏览器网页里完成，不需要每次找 AI。节目数据、音频和平台登录状态都保存在使用者自己的电脑上；仓库不包含任何账号信息。

> 当前版本是 `0.3.2`：YouTube 使用 OAuth 2.0 + YouTube Data API 上传视频、设置缩略图并按配置加入播放列表；小宇宙、喜马拉雅、网易云音乐和 Bilibili 使用专用浏览器，并支持自动定时发布与提交。视频版支持 720p（默认）和 1080p；Windows 启动时会自动检测 FFmpeg，缺失时后台下载便携版到数据目录。网页适配器在找不到控件或无法核对定时设置时会停止并留下日志，而不是盲点提交。

## 功能

- 本地网页工作台：新建节目、拖入音频、填写标题、简介和标签
- 统一校验：格式、大小、时长、码率、标题字数、时间轴顺序、平台限制
- 16:9 主封面：单图自动裁切铺满；四图使用 1920×1080 斜切模板，可拖动、缩放、交换四个槽位
- 先从 1920×1080 主封面裁出 1080×1080 方形封面，方图只用于小宇宙、喜马拉雅和网易云音乐
- 视频版：用音频和 16:9 主封面生成 720p（1280×720，默认）或 1080p（1920×1080）静态画面 MP4，可在网页预览、下载并检测源文件是否变化
- 视频组件自动准备：Windows 启动时若缺少 FFmpeg，会在后台下载约 50MB 起的便携版到数据目录的 `tools\ffmpeg\`，不需要管理员权限，也不修改系统 PATH；网页显示进度，失败可重试或手动安装
- Bilibili：使用专用浏览器上传视频，填写标题、简介、封面，设置分区（默认“游戏”），按每期标签选择话题/标签，精确匹配默认合集，设置创作声明与定时后自动点击投稿
- YouTube：使用官方 Data API 上传 `video.mp4`、设置 1920×1080 缩略图，并加入设置中的默认播放列表
- 专用 Chrome/Edge 配置目录，与日常浏览器隔离；小宇宙、喜马拉雅、网易云音乐和 Bilibili 只需登录一次
- YouTube OAuth Token 单独保存在 `credentials/youtube-token.json`，过期时自动刷新，不写入日志或故障包
- “准备 / 预检”不会正式提交：YouTube 在正式发布时才调用 API，小宇宙、喜马拉雅、网易云音乐和 Bilibili 只把表单填好并停在提交按钮前
- “确认发布”需要输入节目编号；程序会检查已有平台状态，避免重复提交
- 每个平台独立执行，某个平台失败不会丢弃其他平台的状态
- 本地 JSONL 日志与一键导出脱敏故障包 ZIP
- 统一 `episode.md` 数据格式，网页、命令行和 agent skill 共用


## 环境要求

- Node.js **22 或更新版本**（本项目没有 npm 依赖，不需要 `npm install`）
  - Windows 双击 `start.cmd` 时，如果未检测到 Node.js 22+ 且系统提供 `winget`，会尝试自动安装 Node.js LTS，过程中可能弹出 Windows 权限确认。
  - 如果不希望自动安装，可在运行前设置环境变量 `PODCAST_PUBLISHER_NO_AUTO_INSTALL=1`。
- Google Chrome、Microsoft Edge 或其他 Chromium 浏览器
- Windows 10/11、macOS 或 Linux（第一版重点验证 Windows）
- **FFmpeg（生成视频版时必需）**：用于输出 720p / 1080p MP4，并读取视频编码信息。未安装时音频和封面功能仍可使用。
  - Windows：启动工具时会自动检测 FFmpeg；缺失时在后台下载约 50MB 起的便携版到 `<数据目录>\tools\ffmpeg\`，不需要管理员权限，也不会修改系统 PATH 或要求重启终端。网页“视频版”和“登录与诊断”页面会显示进度，失败时可重试。
  - 自动下载会优先使用国内较快的 npmmirror 镜像（FFmpeg + ffprobe，合计约 50MB）；失败时依次回退到 GitHub 的 `BtbN/FFmpeg-Builds` 和 `gyan.dev` 官方包（约 120–200MB）。如需自定义镜像，可设置环境变量 `PODCAST_PUBLISHER_FFMPEG_URL=<压缩包地址>`（支持 zip/tgz，会优先尝试）。设置 `PODCAST_PUBLISHER_NO_AUTO_INSTALL=1` 可关闭启动时自动安装。
  - 如自动下载不可用（例如离线或网络受限），也可手动执行 `winget install Gyan.FFmpeg`，安装后点击“重新检测 FFmpeg”。
  - macOS：`brew install ffmpeg`；Linux：使用系统包管理器安装 `ffmpeg`。目前仅 Windows 支持自动下载便携版。
- 可选：`ffprobe`（通常随 FFmpeg 一起安装）。没有 `ffprobe` 时音频会回退到内置解析器，视频会使用已记录的回退元数据

## 启动

### Windows

双击：

```text
start.cmd
```

脚本会检查 Node.js 22+；缺失时优先通过 `winget` 自动安装，然后启动本地服务，并自动用默认浏览器打开：

```text
http://127.0.0.1:4173
```

也可以手动执行：

```powershell
node server.mjs
```

### macOS / Linux

```sh
chmod +x start.sh
./start.sh
```

### 指定数据目录

默认数据目录：

- Windows：`%APPDATA%\PodcastPublisher`
- macOS：`~/Library/Application Support/PodcastPublisher`
- Linux：`~/.local/share/podcast-publisher`

建议把个人数据放在仓库外。也可以显式指定：

```powershell
node server.mjs --data-dir "D:\PodcastData"
```

或者设置环境变量：

```powershell
$env:PODCAST_PUBLISHER_DATA = "D:\PodcastData"
node server.mjs
```

数据目录里会有：

```text
show.json                 节目标识、默认设置、平台目标
episodes\<id>\episode.md   统一节目前端配置和简介
episodes\<id>\audio.*     上传的音频
episodes\<id>\cover-master.jpg  1920×1080 主封面
episodes\<id>\cover-square.jpg   1080×1080 方形封面
episodes\<id>\video.mp4          视频版（720p 或 1080p）
episodes\<id>\video.json         视频来源哈希、固定参数与输出信息
state\<id>.json           各平台状态与最近任务结果
logs\                     脱敏日志、任务记录和失败截图
support\                  导出的故障包
browser-profile\          专用浏览器登录状态
credentials\youtube-token.json  YouTube OAuth Token（仅本机）
tools\ffmpeg\bin\ffmpeg.exe     自动下载的便携版 FFmpeg（仅 Windows 自动安装时生成）
tools\ffmpeg\install.json       FFmpeg 安装来源、版本与压缩包 SHA-256
```

这些目录不应提交到 GitHub，`.gitignore` 已忽略仓库内的对应位置。

## 第一次使用

1. 启动程序后，进入“节目与平台设置”。
   - 填写节目名称。
   - 小宇宙：粘贴节目管理页地址，或只填 `podcast_id`。地址通常形如 `https://podcaster.xiaoyuzhoufm.com/podcast/<podcast_id>/episode`。
   - 喜马拉雅：填写专辑名称。自动正式提交前会核对页面上是否出现该名称。
   - 网易云音乐：填写播客名；如果账号有多个播客，可填写作品管理链接里的 `voicelistId`。
   - Bilibili：可选填默认合集名称和合集 ID。只有页面出现唯一精确匹配时才会自动选择，否则会留下警告让你手动核对。新版“分区”字段默认自动选择“游戏”；如需其它分区，可在 `episode.md` frontmatter 中写 `bilibili_category: "知识"`。
   - YouTube：填写 OAuth 客户端信息、默认播放列表 ID/名称和上传后的可见性。视频上传使用 `video.mp4` 与 1920×1080 主封面。
2. 配置 YouTube OAuth（一次性）：
   - 在 Google Cloud Console 创建项目并启用 **YouTube Data API v3**。
   - 配置 OAuth 同意屏幕；如果应用处于测试模式，把自己的 Google 账号加入测试用户。
   - 创建 OAuth 客户端。推荐“Web 应用”，在“已获授权的重定向 URI”中加入设置页显示的地址；默认是 `http://127.0.0.1:4173/api/youtube/oauth/callback`。如果服务换端口，以设置页显示为准。
   - 把 `client_id` 和 `client_secret` 填进设置页并保存，再点击“授权 YouTube”。授权完成后会回到本工具，Token 保存在 `credentials/youtube-token.json`。
   - 默认 Data API 配额约为每天 10,000 units，一次视频上传通常消耗 1,600 units；配额不足时需要到 Google Cloud Console 查看或申请提升。
3. 进入“登录与错误日志”，点击“启动专用浏览器”。
4. 依次打开小宇宙、喜马拉雅、网易云音乐和 Bilibili，在专用浏览器窗口里手动登录或扫码。YouTube 不在这里登录，而是在设置页使用 OAuth。
5. 点击“检查全部平台状态”，确认要用的平台均为“已登录”或“已授权”。

网页登录状态保存在数据目录的 `browser-profile` 中，YouTube 的 OAuth Token 保存在 `credentials` 中。关闭程序不会退出登录；平台会话过期、OAuth 被撤销或触发验证码时才需要重新登录/授权。

### YouTube OAuth + Data API 详细配置

1. 打开 [Google Cloud Console](https://console.cloud.google.com/)，新建一个只供自己使用的项目。
2. 进入 **APIs & Services → Library**，搜索并启用 **YouTube Data API v3**。
3. 配置 OAuth 同意屏幕（新版控制台可能叫 **Google Auth Platform**）：
   - User type 选择 **External**。
   - 填写应用名称、支持邮箱和开发者邮箱；应用名称可以写 `Podcast Publisher`。
   - 在 **Audience / Test users** 中加入自己的 Google 账号。
   - 如果控制台要求配置 Data Access，加入 `https://www.googleapis.com/auth/youtube.upload` 和 `https://www.googleapis.com/auth/youtube`。程序发起授权时会自动请求这两个 Scope。
4. 进入 **Credentials → Create credentials → OAuth client ID**，类型选择 **Web application**。
   - 在 **Authorized redirect URIs** 中粘贴本工具设置页显示的地址，默认是 `http://127.0.0.1:4173/api/youtube/oauth/callback`。
   - 如果工具因端口占用运行在 4174 等端口，以设置页当时显示的地址为准，并把这个完整地址原样加入 Google Cloud。
5. 回到本工具设置页，填写 `client_id` 和 `client_secret`，保存后点击“授权 YouTube”。
6. 在 Google 登录页选择频道并同意两个权限。若登录的是 Brand Account，请选择真正拥有视频和播放列表的那个频道。
7. 回调页显示“YouTube 授权完成”后返回工具，点击“检查全部平台状态”，看到“已授权”即可。

注意：

- OAuth 同意屏幕处于 **Testing** 时，外部应用的 Refresh Token 可能只有 7 天有效期；到期后重新点一次“授权 YouTube”即可。只想个人本机使用时，不必一开始就折腾应用审核。
- 只要 Client ID 来自你自己的 Google Cloud 项目，Google 的“未验证应用”提示可以在确认项目归属后继续。
- YouTube Data API 默认配额通常是每天 10,000 units。上传视频约消耗 1,600 units，设置缩略图和加入播放列表还会额外消耗少量配额。
- `client_secret` 保存在本机 `show.json`，授权 Token 保存在 `credentials/youtube-token.json`；两者都不应上传到 GitHub，也不会进入故障包。


## 每一期怎么用

1. 点击“新建一期”。
2. 填写标题、简介和标签。时间轴每行以 `00:15:00` 或 `15:00` 开头。标签会作为 Bilibili 话题和 YouTube `tags`，用中文或英文逗号分隔。
3. 上传 MP3、M4A 或 WAV 音频。
4. 生成封面：
   - **单图模板**：选择 1 张图片，程序自动裁切铺满 16:9，输出 1920×1080 主封面。
   - **四图模板**：一次选择 4 张图片，在斜切模板工作台中分别拖动、缩放、交换槽位，实时预览并生成 1920×1080 主封面。
   - 主封面生成后，如果目标包含小宇宙、喜马拉雅或网易云音乐，在裁切界面确认 1080×1080 方形封面；只投 Bilibili / YouTube 时可以跳过方图。
5. 在“视频版”区域选择分辨率（默认 720p，可切换 1080p），然后点击“生成 720p 视频”（切换 1080p 后按钮文字会变为“生成 1080p 视频”）。
   - 首次使用且系统没有 FFmpeg 时，Windows 会在后台自动下载便携版（约 50MB 起）；进度显示在“视频版”卡片，完成后即可生成。
   - 程序输出 1280×720（720p）或 1920×1080（1080p）、30fps、H.264、AAC 128 kbps 的 MP4，并使用 `+faststart`。
   - 生成过程中会显示进度、速度和预计剩余时间；完成后可以直接在网页播放或下载 `video.mp4`。
   - 如果之后更换音频或 16:9 主封面，旧视频会标记为“已过期”，点击“重新生成视频”即可。
   - 选择 Bilibili / YouTube 时，检查会要求 `video.mp4` 存在且没有过期，并使用 1920×1080 主封面。
6. 点击“检查”，修正错误后确认显示 `READY`。
7. 选择一种操作：
   - **准备**：小宇宙、喜马拉雅、网易云音乐和 Bilibili 会打开平台页面、上传媒体并填好表单（分别停在“创建”“确认发布”“提交”“立即投稿”之前）；YouTube 只检查 API 配置和授权，不上传视频。
   - **确认发布**：会要求输入节目编号确认。YouTube 通过官方 API 上传视频、设置缩略图并按配置加入播放列表；小宇宙、喜马拉雅、网易云音乐和 Bilibili 会核对定时设置后自动点击提交，再回到管理页或定时列表确认结果。

浏览器可能打开独立标签页。不要把上传中的专用浏览器窗口关掉。

## 平台自动化范围

`0.3.2` 的平台实现如下：

| 平台 | 登录 / 授权 | 准备 | 正式提交 |
| --- | --- | --- | --- |
| 小宇宙 | 专用浏览器 | 音频、标题、简介、封面、AI 声明、定时 | 自动提交：公开、立即发布或定时发布 |
| 喜马拉雅 | 专用浏览器 | 音频、标题、简介、封面、AI 声明、定时（最早 +2 小时） | 自动提交：公开、立即发布或定时发布，提交前核对专辑 |
| 网易云音乐 | 专用浏览器 | 音频、标题、简介、封面、隐私、AI 声明、定时 | 自动提交：公开/隐私、立即发布或定时发布 |
| Bilibili | 专用浏览器 | 视频、标题、简介、封面、分区（默认“游戏”）、合集、话题/标签、创作声明、定时 | 自动提交：设置定时后点击投稿 |
| YouTube | Google OAuth | 只检查配置、授权和播放列表权限 | 支持官方 API 上传、缩略图和播放列表 |

说明：

- YouTube 使用 OAuth 2.0 + YouTube Data API v3，`prepare` 不会上传视频；只有执行正式发布才会调用 `videos.insert`、缩略图接口和 `playlistItems.insert`。
- YouTube 的发布可见性由设置页控制；定时发布会按 API 规则先设为私密并写入 UTC `publishAt`，到点后由 YouTube 自动公开。若上传时定时信息缺失、无效或已经过期，程序会停止上传，避免误立即公开发布。缩略图或播放列表附加步骤失败时，视频本身已上传，任务会保留视频链接并把失败项列为警告，避免重复上传。
- 自动定时发布支持全部五个平台：小宇宙和网易云音乐精确到分钟；喜马拉雅最早必须晚于当前 2 小时（支持秒）；Bilibili 最早 5 分钟后、最晚 15 天内，且分钟必须是 5 的倍数。定时时间不符合平台限制时，检查和发布前都会直接报错，不会退回立即发布。
- 小宇宙、喜马拉雅和 Bilibili 不支持自动设置私密可见性，遇到 `privacy: private` 会停止；网易云音乐支持“设为隐私单集”。
- Bilibili 提交前会核对分区是否为预期值（默认“游戏”），不一致时停止提交。如果为 Bilibili 配置了合集，适配器只在页面出现唯一精确匹配时选择；匹配不到或有多个同名项时不会盲选。话题只接受完全匹配的候选项，找不到时退回普通标签，并会清理页面中多出的未指定标签。
- 成功提交后平台状态会记录为 `scheduled`（或 `scheduled_unverified`），再次执行正式发布会因重复提交保护而停止，避免重复创建。
- 喜马拉雅当前页面使用跨域 iframe，适配器会等待 `www.ximalaya.com` 上传表单出现。
- 小宇宙不同托管模式的后台页面可能不同；如果页面没有出现预期的音频或标题输入框，任务会停止并记录错误。
- 网易云音乐、Bilibili 的扫码或二次验证需要使用者亲自完成；Google 的风险控制或账号确认也必须由使用者本人完成，程序不会绕过验证码。
- Bilibili / YouTube 使用 720p / 1080p 视频工作流；若目标里同时有音频平台，则两套产物都要通过检查。
- 平台页面改版后，导出故障包即可定位需要更新的选择器。


## 导出错误日志

在“登录与错误日志”页面点击“导出脱敏故障包”。

生成的文件位于数据目录的 `support\`，同时会通过浏览器下载。默认包含：

- 程序版本、操作系统、Node 版本、浏览器状态和 FFmpeg/ffprobe 检测结果
- 最近任务步骤、错误代码与错误消息（包括 FFmpeg 失败输出）
- 节目摘要、媒体尺寸/时长和 `video.json` 中的生成参数/实际编码信息
- 状态文件与校验结果
- 脱敏后的最近日志

默认**不包含**：

- Cookie、密码、Token、Authorization 或浏览器配置
- 原始音频、原始封面和完整简介
- 登录账号信息

页面可以额外勾选“包含最近失败截图”。截图可能显示网页画面，分享前请自行确认。

## 命令行工具

仓库根目录下执行：

```text
node bin/podcast-publisher.mjs init
node bin/podcast-publisher.mjs doctor
node bin/podcast-publisher.mjs new --id 101
node bin/podcast-publisher.mjs validate --id 101
node bin/podcast-publisher.mjs bundle --id 101
```

所有命令都支持 `--data-dir <目录>`。`validate` 支持 `--json` 和 `--strict`。

## 给其他 agent 使用

仓库的 `skill/podcast-publisher/` 是一个通用 Skill 包装：

- 人工操作用本地网页；
- agent 先运行 `node bin/podcast-publisher.mjs validate ...` 检查；
- 默认只做预检/表单准备，只有用户明确要求发布时才允许触发正式提交；
- 出问题时运行 `bundle` 或调用网页的导出接口。

把整个仓库克隆到本地后，安装该 Skill 时设置：

```text
PODCAST_PUBLISHER_ROOT=<仓库绝对路径>
```

Skill 的本体不包含账号、Cookie 或节目文件。

## 测试

在仓库根目录执行：

```sh
node --test
```

测试会覆盖：

- WAV、PNG 等媒体解析
- 节目创建、方形封面确认、时间轴校验
- 本地 HTTP API 的音频/封面上传、校验、视频状态和 ZIP 故障包导出
- YouTube OAuth、Token 刷新、视频/缩略图/播放列表 API 调用，以及 Bilibili 合集/话题精确匹配
- FFmpeg 参数、视频源文件过期检测，以及可用的真实 720p / 1080p MP4 渲染

## 安全与边界

- 服务只监听 `127.0.0.1`，默认不向局域网开放。
- 不要用账号密码、Cookie 或 OAuth Token 修改 `.browser-profile` 或 `credentials/`。
- 不要把数据目录提交到 Git。
- 平台网页有反自动化风控。请只在有权管理的节目和账号中使用。
- 程序不会调用未公开的内部上传接口，也不会绕过验证码。
- 自动提交前核对目标账号、节目标题和封面；YouTube 还要核对 OAuth 账号和默认播放列表，网页平台则核对浏览器窗口。

## 发布到 GitHub

```sh
cd podcast-publisher
git init
git add .
git commit -m "Initial podcast publisher workbench"
git branch -M main
git remote add origin https://github.com/<你的账号>/podcast-publisher.git
git push -u origin main
```

发布前确认 `git status` 中没有 `episodes/`、`state/`、`logs/`、`support/`、`browser-profile/`、`credentials/`、`browser-session.json` 或 `show.json`。

## License

MIT
