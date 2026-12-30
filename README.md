# Parallax

面向个人使用的本地优先 Windows 客户端：向多个模型提出同一个问题，同时保持各模型的上下文完全独立。基于 [Houchen181/Parallax](https://github.com/Houchen181/parallax) 的 `eae0d3a307487cc31ec60f7ee93b2e25ae6c40e0` 提交开发，遵循 MIT 许可证。感谢 Houchen181 及原项目贡献者。

## 功能特性

- 侧栏中的一条历史记录可恢复整组多模型对话。
- 每个分栏都有独立的服务商、模型、消息记录、系统提示词和推理强度。
- **新对话**会继承当前分栏顺序、模型配置和同时发送开关，仅清空消息内容。
- 支持同时发送、单栏退出同时发送、单栏追问、重新生成、停止生成、响应统计和回复对比。
- 支持 OpenAI 兼容的 **Chat Completions** 与 **Responses API**、多个自定义服务商，以及手动添加或自动获取模型列表。
- 支持剪贴板截图、PNG/JPEG/WebP/GIF 图片、PDF、DOCX、UTF-8 文本和源代码附件。
- PDF 和 DOCX 均在本地提取文本；不含文本的扫描版 PDF 会明确报错，文档不会上传到第三方提取服务。
- 支持流式 Markdown、代码高亮、LaTeX、本地演示模型，以及不含凭据的 JSON 导入和导出。
- 中文默认使用本机的思源黑体 VF（正文 450、强调 600），未安装时自动沿用原版字体和字重。可在“设置 → 通用 → 中文字体”中切回原版。
- 支持正式版自动检查、后台下载、SHA-256 校验、重启更新和失败回滚，下载期间可正常对话。

不包含账号体系、ChatGPT OAuth、Agent、MCP、知识库、模型间对话、后台 Web 服务、云同步或遥测。

## 下载

从 [GitHub Releases](https://github.com/leolulu/Parallax-cherrystudioAlternative/releases) 下载 `Parallax-<version>-win-x64.zip` 和 `SHA256SUMS.txt`。每次推送到 `main` 分支都会自动分配 `vX.Y.Z` 语义版本并发布正式 Release。

校验 ZIP 后完整解压，无需管理员权限，直接运行 `Parallax.exe`。请保留 EXE 同目录下的 DLL、`resources` 和 `locales` 等全部配套文件。

源码仓库不保存应用程序、ZIP、依赖或运行数据等构建产物。

## 正式版本与自动更新

- 日常 main 提交自动递增修订号，例如 `v0.5.1`、`v0.5.2`；同一提交重跑会复用已有版本。
- 主版本号和次版本号由 `package.json` 的版本基线控制，提高基线可切换到 `0.6.0` 等新的版本系列。
- 每个 Release 包含 `update.json`，记录版本、固定 GitHub 下载地址、精确文件大小和 SHA-256；客户端只接受符合严格 schema 的正式版本清单。
- 应用启动后自动检查更新，也可在“设置 → 关于”中手动检查。自动检查最多每 24 小时一次。
- 用户点击“开始更新”后才在后台下载，聊天和其他功能可继续使用；下载、校验和解压全部完成后才提示重启。
- 更新辅助进程在应用退出后切换目录，保留 `data` 和一份旧版本备份；新版本未成功启动时自动回滚。
- 更新暂存和备份使用程序目录旁的专用临时目录，需要足够磁盘空间，不请求管理员权限。
- 新版确认启动或旧版完整回滚后，自动删除暂存、脚本、下载文件和旧版备份，只保留正常绿色程序目录；回滚不完整时保留现场供恢复。

更新信任边界为固定仓库的 GitHub HTTPS Release，无需额外 Secret。清单和 ZIP 使用相同的发布来源，SHA-256 用于发现下载损坏和内容不一致，不提供独立签名保护。

## 从源码构建

请勿使用上游预编译安装包。使用现有的 Node.js 24+ 和 pnpm 工具链，从本仓库源码构建：

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run electron:fetch
pnpm test
pnpm run dist:win
```

依赖安装到项目目录内。`electron:fetch` 仅下载打包所需的 Electron，不会启动应用。构建输出：

```text
release/Parallax-0.5.0-win-x64.zip
release/win-unpacked/Parallax.exe
```

请解压到具有写入权限的目录。启动后，对话、附件、设置、Chromium 配置文件和经 DPAPI 加密的 `api-keys.json` 均保存在该目录的 `data` 文件夹中，不会回退到 AppData。

构建过程不会启动应用。分发前请根据 `SHA256SUMS.txt` 校验 ZIP。`release` 和 `dist` 均为已被 Git 忽略的构建输出目录。

## 服务商与密钥安全

- API Key 在主进程中使用 Windows DPAPI 加密。加密不可用时保存会直接失败，不会降级为 Base64。
- 每个密钥都绑定服务商 ID 和规范化 Base URL；修改 URL 后必须重新保存密钥。
- 远程服务商必须使用 HTTPS，仅 `localhost`、`127.0.0.1` 或 `[::1]` 允许使用 HTTP。
- 禁止重定向，认证请求头只能由主进程添加。
- 沙箱渲染进程启用上下文隔离，禁用 Node 集成，采用严格的 CSP，且无法直接读取凭据。
- 模型回复中的远程图片不会自动加载。

## 开发

```bash
pnpm dev
```

启动仅监听回环地址的浏览器预览。预览支持本地演示和界面检查，不会保存 API Key，也不会发送真实服务商请求。

```bash
pnpm dev:desktop
```

显式启动 Electron 桌面开发环境。

## 仓库结构

```text
.github/workflows/   源码检查与 Windows 发布自动化
build/               构建所需的应用图标
scripts/             本地构建、开发与哈希脚本
src/main/            Electron 主进程、安全边界与本地密钥存储
src/preload/         最小化的上下文隔离 IPC 桥接层
src/renderer/        React 界面、独立会话与服务商适配器
src/shared/          主进程、预加载脚本与渲染进程共享的契约
```

`node_modules`、`dist`、`release`、`run`、`data`、缓存和测试输出均为本地生成内容，已纳入 `.gitignore`。

## CI 与发布

- 推送到 `main` 和提交 Pull Request 时，会在 Windows 环境运行依赖审计、测试和生产构建。
- 手动运行 **Windows release** 工作流时，会构建 x64 ZIP，并将 ZIP、SHA-256 和更新清单作为工作流 Artifact 上传，不发布 Release。
- 每次推送到 `main` 都会构建并发布独立的 `vX.Y.Z` 正式 Release，包含 ZIP、`SHA256SUMS.txt` 和 `update.json`。
- 修订号由发布工作流自动分配，无需手动打标签；主版本号和次版本号通过源码版本基线调整。
- 重跑同一提交的发布工作流会复用该提交的语义版本并更新已有 Release 资产。
- 发布任务使用内置 `GITHUB_TOKEN` 和 GitHub CLI，所有第三方 Actions 均固定到完整提交 SHA。
