/**
 * preload：唯一的渲染进程能力出口。
 *
 * - sandbox:true 下这里只能用 electron 的受限 API，绝不 require Node 模块。
 * - 只把需要的函数挂到 window.api，ipcRenderer 本身不外泄。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  IPC,
  type CompressRequest,
  type ProbeResult,
  type ProgressEvent,
  type TaskUpdateEvent
} from '../shared/types'

type Unsubscribe = () => void

const api = {
  /** 把拖进来的 File 换成真实绝对路径；非本地文件返回空字符串 */
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },

  probe: (paths: string[]): Promise<ProbeResult> => ipcRenderer.invoke(IPC.probe, paths),

  compress: (req: CompressRequest): Promise<{ queued: boolean }> =>
    ipcRenderer.invoke(IPC.compress, req),

  cancel: (taskId: string): Promise<{ cancelled: boolean }> =>
    ipcRenderer.invoke(IPC.cancel, taskId),

  cancelAll: (): Promise<{ cancelled: boolean }> => ipcRenderer.invoke(IPC.cancelAll),

  reveal: (taskId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.reveal, taskId),

  /** 订阅进度；返回取消订阅函数，避免组件卸载后泄漏监听 */
  onProgress: (cb: (e: ProgressEvent) => void): Unsubscribe => {
    const handler = (_: unknown, e: ProgressEvent): void => cb(e)
    ipcRenderer.on(IPC.progress, handler)
    return () => ipcRenderer.removeListener(IPC.progress, handler)
  },

  onTaskUpdate: (cb: (e: TaskUpdateEvent) => void): Unsubscribe => {
    const handler = (_: unknown, e: TaskUpdateEvent): void => cb(e)
    ipcRenderer.on(IPC.taskUpdate, handler)
    return () => ipcRenderer.removeListener(IPC.taskUpdate, handler)
  }
}

export type Api = typeof api

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  // contextIsolation 被误关时的兜底，正常不会走到这里
  ;(globalThis as unknown as { api: Api }).api = api
}
