/**
 * 主进程入口：窗口、生命周期、安全策略、IPC 注册。
 *
 * 安全基线（不可放松）：
 *   nodeIntegration:false / contextIsolation:true / sandbox:true
 *   禁止导航与新建窗口；所有 IPC 校验 senderFrame。
 */
import { app, BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  IPC,
  type CompressRequest,
  type ProbeResult,
  type ProgressEvent,
  type TaskUpdateEvent,
  type VideoMeta
} from '@shared/types'
import { getPreset, type PresetId } from '@shared/presets'
import { ffmpeg } from './ffmpeg'
import { PathError, validateInputPath } from './files'

/** taskId -> 输出文件绝对路径。只由主进程写，供 "打开所在文件夹" 使用 */
const outputPaths = new Map<string, string>()

function isDev(): boolean {
  return !app.isPackaged
}

/** sender 白名单：打包后只认入口页 file://，dev 下只认 electron-vite 的本地地址 */
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? ''
  // 打包后只允许本次会话加载的那个 file:// 入口页
  const entryFile = join(__dirname, '../renderer/index.html')
  const entryUrl = `file://${entryFile.replace(/\\/g, '/')}`
  if (url === entryUrl || url === pathToFileURL(entryFile).href) return true
  // dev 下只允许 electron-vite 注入的渲染进程地址
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (isDev() && devUrl && url.startsWith(devUrl.endsWith('/') ? devUrl : `${devUrl}/`)) return true
  return false
}

/** 统一包裹所有 ipcMain.handle：先验 sender，再执行业务 */
function handle<T extends unknown[]>(
  channel: string,
  fn: (event: IpcMainInvokeEvent, ...args: T) => unknown
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('untrusted sender')
    return fn(event, ...(args as T))
  })
}

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 640,
    minWidth: 760,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f6f7f9',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })

  mainWindow.removeMenu()
  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // 外部链接一律交给系统浏览器，绝不在应用内打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault())
  mainWindow.webContents.on('will-attach-webview', (e) => e.preventDefault())

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (isDev() && devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * 压缩任务的串行队列。ffmpeg.ts 本身也只允许一个在跑，
 * 这里负责"排队 + 逐个启动 + 事件转发"。
 */
interface QueuedTask {
  req: CompressRequest
}

class TaskQueue {
  private pending: QueuedTask[] = []
  private running: string | null = null
  private cancelled = new Set<string>()
  private drainScheduled = false

  constructor(private readonly send: (channel: string, payload: unknown) => void) {}

  /** 入队。taskId 由渲染进程生成，主进程只负责去重。 */
  enqueue(req: CompressRequest): void {
    if (this.running === req.taskId || this.pending.some((t) => t.req.taskId === req.taskId)) return
    this.pending.push({ req })
    this.scheduleDrain()
  }

  cancel(taskId: string): boolean {
    const idx = this.pending.findIndex((t) => t.req.taskId === taskId)
    if (idx >= 0) {
      this.pending.splice(idx, 1)
      this.emit({ taskId, status: 'cancelled' })
      return true
    }
    if (this.running === taskId) {
      this.cancelled.add(taskId)
      return ffmpeg.cancel()
    }
    return false
  }

  cancelAll(): void {
    for (const t of this.pending) this.emit({ taskId: t.req.taskId, status: 'cancelled' })
    this.pending = []
    if (this.running) {
      this.cancelled.add(this.running)
      ffmpeg.cancel()
    }
  }

  get isIdle(): boolean {
    return this.running === null && this.pending.length === 0
  }

  private emit(ev: TaskUpdateEvent): void {
    this.send(IPC.taskUpdate, ev)
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return
    this.drainScheduled = true
    // 微任务里再开始，避免 IPC handler 里同步跑长任务
    queueMicrotask(() => {
      this.drainScheduled = false
      void this.drain()
    })
  }

  private async drain(): Promise<void> {
    if (this.running) return
    const next = this.pending.shift()
    if (!next) return

    const { req } = next
    this.running = req.taskId
    this.emit({ taskId: req.taskId, status: 'running' })

    try {
      // 再校验一次：从入队到真正开跑之间文件可能被删/被改名
      let input: string
      try {
        input = await validateInputPath(req.path)
      } catch (e) {
        const reason = e instanceof PathError ? e.reason : 'invalid'
        this.emit({ taskId: req.taskId, status: 'failed', message: reason })
        return
      }

      const info = await ffmpeg.probe(input)
      const preset = getPreset(req.presetId as PresetId)
      const crf = req.crfOverride ?? preset.crf

      let lastPush = 0
      const result = await ffmpeg.compress({
        input,
        crf,
        encoderPreset: preset.encoderPreset,
        durationSec: info.durationSec ?? 0,
        onProgress: (snap) => {
          // 节流到约 4Hz，避免刷爆 IPC
          const now = Date.now()
          if (!snap.done && now - lastPush < 250) return
          lastPush = now
          this.send(IPC.progress, {
            taskId: req.taskId,
            percent: snap.percent,
            speed: snap.speed,
            etaSec: snap.etaSec
          } satisfies ProgressEvent)
        }
      })

      switch (result.status) {
        case 'done':
          outputPaths.set(req.taskId, result.outputPath)
          this.emit({
            taskId: req.taskId,
            status: 'done',
            outputPath: result.outputPath,
            outputBytes: result.outputBytes,
            savedPercent: result.savedPercent
          })
          break
        case 'kept_original':
          this.emit({
            taskId: req.taskId,
            status: 'kept_original',
            originalBytes: result.originalBytes
          })
          break
        case 'cancelled':
          this.emit({ taskId: req.taskId, status: 'cancelled' })
          break
        case 'failed':
          this.emit({ taskId: req.taskId, status: 'failed', message: result.message })
          break
      }
    } catch (e) {
      this.emit({
        taskId: req.taskId,
        status: 'failed',
        message: e instanceof Error ? e.message : String(e)
      })
    } finally {
      this.cancelled.delete(req.taskId)
      this.running = null
      this.scheduleDrain()
    }
  }
}

let queue: TaskQueue | null = null

function registerIpc(): void {
  queue = new TaskQueue((channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
  })

  handle<[string[]]>(IPC.probe, async (_e, paths): Promise<ProbeResult> => {
    const list = Array.isArray(paths) ? paths : []
    const ok: VideoMeta[] = []
    const rejected: ProbeResult['rejected'] = []
    const seen = new Set<string>()

    for (const raw of list) {
      try {
        const p = await validateInputPath(raw)
        if (seen.has(p)) continue
        seen.add(p)
        const info = await ffmpeg.probe(p)
        ok.push({
          path: p,
          name: basename(p),
          durationSec: info.durationSec,
          sizeBytes: info.sizeBytes
        })
      } catch (e) {
        rejected.push({
          path: typeof raw === 'string' ? raw : String(raw),
          reason: e instanceof PathError ? e.reason : 'invalid'
        })
      }
    }
    return { ok, rejected }
  })

  handle<[CompressRequest]>(IPC.compress, async (_e, req) => {
    if (!req || typeof req.taskId !== 'string' || !req.taskId) throw new Error('bad request')
    // 先校验路径再入队：坏路径不应该占队列
    const p = await validateInputPath(req.path)
    queue!.enqueue({ ...req, path: p })
    return { queued: true }
  })

  handle<[string]>(IPC.cancel, async (_e, taskId) => {
    if (typeof taskId !== 'string') return { cancelled: false }
    return { cancelled: queue!.cancel(taskId) }
  })

  handle<[]>(IPC.cancelAll, async () => {
    queue!.cancelAll()
    return { cancelled: true }
  })

  handle<[string]>(IPC.reveal, async (_e, taskId) => {
    if (typeof taskId !== 'string') return { ok: false }
    const p = outputPaths.get(taskId)
    if (!p) return { ok: false }
    shell.showItemInFolder(p)
    return { ok: true }
  })
}

// 单实例锁：避免用户重复双击导致多个窗口抢同一个 ffmpeg 输出路径
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.setAppUserModelId('com.tutolite.tutoshrink')

  void app.whenReady().then(() => {
    registerIpc()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    // 退出前先取消在跑的任务，否则会留下半成品文件
    queue?.cancelAll()
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    queue?.cancelAll()
  })
}
