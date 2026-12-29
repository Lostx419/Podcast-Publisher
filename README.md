# 播客发布台（Podcast Publisher）

一个轻量、本机运行的播客发布网页工具，用来把同一期节目准备并安全提交到：

- 小宇宙主播后台
- 喜马拉雅创作中心
- 网易云音乐达人创作者中心
- Bilibili 创作中心
- YouTube Studio

日常操作在浏览器网页里完成，不需要每次找 AI。节目数据、音频和平台登录状态都保存在使用者自己的电脑上；仓库不包含任何账号信息。

> 当前版本是 `0.2.0`，五个平台的网页自动填入属于**实验性功能**。平台改版时程序会尽量停止并留下日志，而不是盲点提交；Bilibili 和 YouTube 当前准备到浏览器表单，自动提交按钮尚未在已登录页面验证。

## 功能

- 本地网页工作台：新建节目、拖入音频、填写标题和简介
- 统一校验：格式、大小、时长、码率、标题字数、时间轴顺序、平台限制
- 16:9 主封面：单图自动裁切铺满；四图使用 1920×1080 斜切模板，可拖动、缩放、交换四个槽位
- 先从 1920×1080 主封面裁出 1080×1080 方形封面，方图只用于小宇宙、喜马拉雅和网易云音乐
- 视频版：用音频和 16:9 主封面生成 1280×720 静态画面 MP4，可在网页预览、下载并检测源文件是否变化
- 视频平台：使用 `video.mp4` 与 1920×1080 主封面准备 Bilibili、YouTube 上传表单，不要求方形封面
- 专用 Chrome/Edge 配置目录，与日常浏览器隔离；每个平台只需登录一次
- “准备到浏览器”只填表，不点击最终发布
- “确认发布”需要输入节目编号，程序还会检查重复标题
- 每个平台独立执行，某个平台失败不会丢弃其他平台的状态
- 本地 JSONL 日志与一键导出脱敏故障包 ZIP
- 统一 `episode.md` 数据格式，网页、命令行和 agent skill 共用

## 环境要求

- Node.js **22 或更新版本**（本项目没有 npm 依赖，不需要 `npm install`）
  - Windows 双击 `start.cmd` 时，如果未检测到 Node.js 22+ 且系统提供 `winget`，会尝试自动安装 Node.js LTS，过程中可能弹出 Windows 权限确认。
  - 如果不希望自动安装，可在运行前设置环境变量 `PODCAST_PUBLISHER_NO_AUTO_INSTALL=1`。
- Google Chrome、Microsoft Edge 或其他 Chromium 浏览器
- Windows 10/11、macOS 或 Linux（第一版重点验证 Windows）
- **FFmpeg（生成视频版时必需）**：用于输出 720p MP4，并读取视频编码信息。未安装时音频和封面功能仍可使用，网页的“视频版”区域会显示安装提示。
  - Windows：`winget install Gyan.FFmpeg`
  - macOS：`brew install ffmpeg`
  - Linux：使用系统包管理器安装 `ffmpeg`
  - 安装后请重新打开终端/启动程序，或在网页里点击“重新检测 FFmpeg”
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
episodes\<id>\video.mp4          1280×720 视频版
episodes\<id>\video.json         视频来源哈希、固定参数与输出信息
state\<id>.json           各平台状态与最近任务结果
logs\                     脱敏日志、任务记录和失败截图
support\                  导出的故障包
browser-profile\          专用浏览器登录状态
```

这些目录不应提交到 GitHub，`.gitignore` 已忽略仓库内的对应位置。

## 第一次使用

1. 启动程序后，进入“节目与平台设置”。
   - 填写节目名称。
   - 小宇宙：粘贴节目管理页地址，或只填 `podcast_id`。地址通常形如 `https://podcaster.xiaoyuzhoufm.com/podcast/<podcast_id>/episode`。
   - 喜马拉雅：填写专辑名称。自动正式提交前会核对页面上是否出现该名称。
   - 网易云音乐：填写播客名；如果账号有多个播客，可填写作品管理链接里的 `voicelistId`。
   - Bilibili 和 YouTube：只需启用平台；上传前会直接使用本期 `video.mp4` 与 1920×1080 主封面。
2. 进入“登录与错误日志”，点击“启动专用浏览器”。
3. 依次点击五个平台的“打开平台页面”，在弹出的专用浏览器窗口里手动登录或扫码。
4. 点击“检查全部平台登录”，确认要用的平台都是“已登录”。

登录状态保存在数据目录的 `browser-profile` 中。关闭程序不会退出登录；只有平台会话过期或触发验证码时才需要重新登录。

## 每一期怎么用

1. 点击“新建一期”。
2. 填写标题和简介。时间轴每行以 `00:15:00` 或 `15:00` 开头。
3. 上传 MP3、M4A 或 WAV 音频。
4. 生成封面：
   - **单图模板**：选择 1 张图片，程序自动裁切铺满 16:9，输出 1920×1080 主封面。
   - **四图模板**：一次选择 4 张图片，在斜切模板工作台中分别拖动、缩放、交换槽位，实时预览并生成 1920×1080 主封面。
   - 主封面生成后，如果目标包含小宇宙、喜马拉雅或网易云音乐，在裁切界面确认 1080×1080 方形封面；只投 Bilibili / YouTube 时可以跳过方图。
5. 在“视频版”区域点击“生成 720p 视频”。
   - 程序固定输出 1280×720、30fps、H.264、AAC 128 kbps 的 MP4，并使用 `+faststart`。
   - 生成过程中会显示进度、速度和预计剩余时间；完成后可以直接在网页播放或下载 `video.mp4`。
   - 如果之后更换音频或 16:9 主封面，旧视频会标记为“已过期”，点击“重新生成视频”即可。
   - 选择 Bilibili / YouTube 时，检查会要求 `video.mp4` 存在且没有过期，并使用 1920×1080 主封面。
6. 点击“检查”，修正错误后确认显示 `READY`。
7. 选择一种操作：
   - **准备到浏览器**：上传文件并填入资料，但不点击最终发布；适合先人工核对。
   - **确认发布**：会要求输入节目编号确认；程序先检查重复标题，再执行提交。

浏览器可能打开独立标签页。不要把上传中的专用浏览器窗口关掉。

## 平台自动化范围

`0.2.0` 的自动填入/提交按各平台当前网页结构实现，属于实验性适配器：

| 平台 | 打开登录 | 准备表单 | 自动提交 |
| --- | --- | --- | --- |
| 小宇宙 | 支持 | 音频、标题、简介、封面 | 支持，前提是节目为当前登录账号下的可编辑托管节目 |
| 喜马拉雅 | 支持 | 音频、标题、简介、封面 | 支持；正式提交前必须能核对专辑名称 |
| 网易云音乐 | 支持 | 音频、标题、简介、封面 | 仅公开、立即发布、非 AI 生成 |
| Bilibili | 支持 | 视频、标题、简介、封面（实验性） | 暂未启用，核对后在浏览器手动投稿 |
| YouTube | 支持 | 视频、标题、简介、缩略图（实验性） | 暂未启用，核对后在浏览器手动完成向导 |

说明：

- 定时发布、私密发布、AI 生成标记等选项目前建议使用“准备到浏览器”后手动确认，避免程序没有正确设置平台选项却误提交。
- 喜马拉雅当前页面使用跨域 iframe，适配器会等待 `www.ximalaya.com` 上传表单出现。
- 小宇宙不同托管模式的后台页面可能不同；如果页面没有出现预期的音频或标题输入框，任务会停止并记录错误。
- 网易云音乐、Bilibili、Google/YouTube 的扫码或二次验证需要使用者亲自完成，程序不会绕过验证码。
- Bilibili / YouTube 使用 720p 视频工作流；若目标里同时有音频平台，则两套产物都要通过检查。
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
- 默认只准备表单，只有用户明确要求发布时才允许触发正式提交；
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
- FFmpeg 参数、视频源文件过期检测，以及可用的真实 720p MP4 渲染

## 安全与边界

- 服务只监听 `127.0.0.1`，默认不向局域网开放。
- 不要用账号密码、Cookie 或平台令牌修改 `.browser-profile`。
- 不要把数据目录提交到 Git。
- 平台网页有反自动化风控。请只在有权管理的节目和账号中使用。
- 程序不会调用未公开的内部上传接口，也不会绕过验证码。
- 自动提交前请人工核对浏览器窗口中的目标账号、节目标题和封面。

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

发布前确认 `git status` 中没有 `episodes/`、`state/`、`logs/`、`support/`、`browser-profile/`、`browser-session.json` 或 `show.json`。

## License

MIT
