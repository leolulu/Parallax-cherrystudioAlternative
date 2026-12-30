import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BrowserWindow,
  Menu,
  app,
  ipcMain,
  nativeTheme,
  net,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import type { HttpEvent, HttpRequest } from '../shared/bridge'
import { KeyStore, prepareUpstream, type Sealed } from './backend'
import { UpdateManager } from './updater'

const devServerUrl = process.env.VITE_DEV_SERVER_URL
const REPO_URL = 'https://github.com/leolulu/Parallax-cherrystudioAlternative'
const dataDir = app.isPackaged ? join(dirname(process.execPath), 'data') : join(process.cwd(), 'data')
const expectedRendererUrl = devServerUrl
  ? new URL(devServerUrl)
  : pathToFileURL(join(__dirname, '../renderer/index.html'))

// Keep all portable state beside the executable; development state stays in the checkout.
app.setPath('userData', dataDir)
app.setPath('sessionData', join(dataDir, 'session'))
app.setPath('cache', join(dataDir, 'cache'))

let keys: KeyStore
let updates: UpdateManager
let mainWindow: BrowserWindow | null = null

function seal(plain: string): Sealed {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows DPAPI 不可用；API Key 未保存')
  }
  return { data: safeStorage.encryptString(plain).toString('base64'), encrypted: true }
}

function unseal(stored: Sealed): string {
  if (!stored.encrypted) throw new Error('旧版未加密 API Key 必须重新保存')
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows DPAPI 不可用')
  return safeStorage.decryptString(Buffer.from(stored.data, 'base64'))
}

// Only the main frame of the application window may invoke privileged APIs.
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const win = mainWindow
  const frame = event.senderFrame
  if (!win || !frame || event.sender !== win.webContents || frame !== win.webContents.mainFrame) return false
  try {
    const actual = new URL(frame.url)
    return (
      actual.protocol === expectedRendererUrl.protocol &&
      actual.origin === expectedRendererUrl.origin &&
      actual.host === expectedRendererUrl.host &&
      actual.pathname === expectedRendererUrl.pathname
    )
  } catch {
    return false
  }
}

function handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: never[]) => unknown) {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!isTrustedSender(event)) throw new Error('已阻止来自不受信任页面的 IPC 调用')
    return fn(event, ...(args as never[]))
  })
}

function registerIpc() {
  handle('keys:list', () => keys.list())
  handle('keys:set', (_event, providerId: string, key: string, baseUrl: string) => keys.set(providerId, key, baseUrl))
  handle('keys:remove', (_event, providerId: string) => keys.remove(providerId))

  handle('http:start', (event, request: HttpRequest) => {
    const { url, init } = prepareUpstream(request, keys)
    if (inflight.has(request.id)) throw new Error('相同 ID 的请求已在运行')
    const controller = new AbortController()
    inflight.set(request.id, controller)
    void runRequest(event.sender, request.id, url, init, controller)
  })

  handle('http:abort', (_event, id: string) => {
    inflight.get(id)?.abort()
  })

  handle('update:get-status', () => updates.getStatus())
  handle('update:check', () => updates.check())
  handle('update:download', () => updates.download())
  handle('update:apply', () => updates.apply())

  handle('shell:openExternal', (_event, url: string) => openExternalSafe(url))
}

const inflight = new Map<string, AbortController>()

async function runRequest(sender: WebContents, id: string, url: string, init: RequestInit, controller: AbortController) {
  const send = (event: HttpEvent) => {
    if (!sender.isDestroyed()) sender.send('http:event', event)
  }
  try {
    const response = await net.fetch(url, { ...init, signal: controller.signal, redirect: 'error' })
    const responseHeaders: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      responseHeaders[name] = value
    })
    send({ id, type: 'head', status: response.status, statusText: response.statusText, headers: responseHeaders })

    if (response.body) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        if (chunk) send({ id, type: 'data', chunk })
      }
      const tail = decoder.decode()
      if (tail) send({ id, type: 'data', chunk: tail })
    }
    send({ id, type: 'end' })
  } catch (err) {
    send({
      id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      aborted: controller.signal.aborted,
    })
  } finally {
    inflight.delete(id)
  }
}

async function openExternalSafe(url: string) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      await shell.openExternal(parsed.href)
    }
  } catch {
    // Ignore malformed URLs.
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 860,
    minHeight: 560,
    title: 'Parallax',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#212121' : '#ffffff',
    icon: app.isPackaged ? undefined : join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  })
  mainWindow = win

  win.once('ready-to-show', () => {
    if (!process.env.PARALLAX_HIDDEN) win.show()
  })
  win.webContents.once('did-finish-load', () => void updates.acknowledgeSuccessfulLaunch())

  // Links in model output open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalSafe(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL()
    if (url.split('#')[0] !== current.split('#')[0]) {
      event.preventDefault()
      void openExternalSafe(url)
    }
  })

  const query = process.env.PARALLAX_QUERY
  if (devServerUrl) {
    void win.loadURL(query ? `${devServerUrl}?${query}` : devServerUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), query ? { search: query } : undefined)
  }

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
}

function buildMenu() {
  const template: MenuItemConstructorOptions[] = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      label: '帮助',
      submenu: [
        { label: 'GitHub 上的 Parallax', click: () => void openExternalSafe(REPO_URL) },
        { label: '报告问题', click: () => void openExternalSafe(`${REPO_URL}/issues`) },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    app.setAppUserModelId('io.github.leolulu.parallax')
    keys = new KeyStore(join(dataDir, 'api-keys.json'), seal, unseal)
    await keys.load()
    updates = new UpdateManager({
      currentVersion: app.getVersion(),
      onStatus: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:event', status)
      },
    })
    registerIpc()
    buildMenu()
    await updates.initialize()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', () => updates?.shutdown())

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
