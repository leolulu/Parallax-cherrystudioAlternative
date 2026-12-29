# Parallax

Personal, local-first Windows client for asking several models the same question while keeping every model's context independent. Based on [Houchen181/Parallax](https://github.com/Houchen181/parallax) at commit `eae0d3a307487cc31ec60f7ee93b2e25ae6c40e0` (MIT). Thanks to Houchen181 and the original contributors.

## What it does

- One sidebar history entry restores an entire multi-model conversation.
- Each lane has its own provider, model, messages, system instructions and Reasoning Effort.
- **New Chat** clones the current lane order, model configuration and broadcast switches, then clears only the new conversation's messages.
- Broadcast prompts, per-lane opt-out, single-lane follow-up, regenerate, stop, response metrics and reply comparison.
- OpenAI-compatible **Chat Completions** and **Responses API**, multiple custom providers and manual or fetched model lists.
- Clipboard screenshots, PNG/JPEG/WebP/GIF images, PDF, DOCX, UTF-8 text and source-code attachments.
- PDF and DOCX text is extracted locally. Scanned PDFs without text are rejected explicitly; no document is uploaded to an extraction service.
- Streaming Markdown, code highlighting, LaTeX, local demo models and JSON import/export without credentials.

There is no account system, ChatGPT OAuth, Agent, MCP, knowledge base, model-to-model chat, background web server, cloud sync, telemetry or automatic updater.

## Download

Download `Parallax-<version>-win-x64.zip` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/leolulu/Parallax-cherrystudioAlternative/releases). Every push to `main` publishes a separate `dev-<commit>` prerelease automatically. Verify the ZIP, extract the complete directory, and run `Parallax.exe` without administrator privileges. Keep the DLLs, `resources` and `locales` beside the executable.

Generated applications, ZIPs, dependencies and runtime data are not stored in the source repository.

## Build from source

Do not use an upstream prebuilt installer. Build from this source with the existing Node.js 24+ and pnpm toolchain:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run electron:fetch
pnpm test
pnpm run dist:win
```

The install command writes project-local dependencies only. `electron:fetch` downloads Electron for packaging; it does not launch the app. Build output:

```text
release/Parallax-0.5.0-win-x64.zip
release/win-unpacked/Parallax.exe
```

Unzip to a writable directory. After launch, chats, attachments, settings, Chromium profile data and DPAPI-encrypted `api-keys.json` stay in that directory's `data` folder. No AppData fallback is used.

The build creates artifacts without launching the application. Verify the ZIP hash in `SHA256SUMS.txt` before distribution. Both `release` and `dist` are ignored generated-output directories.

## Provider security

- API keys are sealed with Windows DPAPI in the main process. If encryption is unavailable, saving fails instead of falling back to Base64.
- A key is bound to its provider ID and normalized base URL. Changing the URL requires saving the key again.
- Remote providers require HTTPS. Plain HTTP is accepted only for `localhost`, `127.0.0.1` or `[::1]`.
- Redirects are disabled, and authentication headers can be attached only by the main process.
- The sandboxed renderer has context isolation, no Node integration, a restrictive CSP and no direct credential access.
- Model-output remote images are not loaded automatically.

## Development

```bash
pnpm dev
```

Starts a loopback-only browser preview. It supports the local demo and UI checks, but never saves API keys or sends provider requests.

```bash
pnpm dev:desktop
```

Explicitly launches Electron for desktop development.

## Repository layout

```text
.github/workflows/   Source checks and Windows release automation
build/               Application icons required by the build
scripts/             Local build, development and hashing scripts
src/main/            Electron main process, security boundary and local key store
src/preload/         Minimal context-isolated IPC bridge
src/renderer/        React interface, independent sessions and provider adapters
src/shared/          Contracts shared by main, preload and renderer
```

`node_modules`, `dist`, `release`, `run`, `data`, caches and test output are local-only generated content covered by `.gitignore`.

## CI and releases

- Pushes to `main` and pull requests run the dependency audit, tests and production compilation on Windows.
- Manually running **Windows release** builds an x64 ZIP and uploads it with its SHA-256 as a workflow artifact without publishing a Release.
- Every push to `main` builds and publishes a separate `dev-<commit>` prerelease containing that commit's ZIP and `SHA256SUMS.txt`.
- Release tags and titles are derived automatically from the commit SHA; no manual tagging or version bump is required.
- Re-running a commit's release workflow updates that commit's existing release assets instead of creating a duplicate release.
- The release job uses the built-in `GITHUB_TOKEN` and GitHub CLI. All third-party Actions are pinned to full commit SHAs.
