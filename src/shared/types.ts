/**
 * IPC 通道名与跨进程共享类型。主进程、preload、渲染进程都只从这里取，
 * 避免通道名写错时静默失败。
 */
import type { PresetId } from './presets'

export const IPC = {
  /** 渲染进程 → 主进程：拖入/选择的路径，探测元数据 */
  probe: 'ts:probe',
  /** 渲染进程 → 主进程：加入队列后开始压缩 */
  compress: 'ts:compress',
  /** 渲染进程 → 主进程：取消单个任务 */
  cancel: 'ts:cancel',
  /** 渲染进程 → 主进程：取消全部 */
  cancelAll: 'ts:cancel-all',
  /** 渲染进程 → 主进程：在系统文件管理器中显示输出文件 */
  reveal: 'ts:reveal',
  /** 主进程 → 渲染进程：单个任务进度快照 */
  progress: 'ts:progress',
  /** 主进程 → 渲染进程：任务状态变化 */
  taskUpdate: 'ts:task-update'
} as const

export interface VideoMeta {
  /** 绝对路径（主进程规范化后的）；不暴露给渲染进程用于任何 fs 操作 */
  path: string
  /** 文件名（含扩展名，仅用于显示） */
  name: string
  /** 秒，未知为 null */
  durationSec: number | null
  /** 字节，未知为 null */
  sizeBytes: number | null
}

export type RejectReason =
  | 'invalid'
  | 'not_absolute'
  | 'not_found'
  | 'not_a_file'
  | 'unsupported_ext'
  | 'probe_failed'

export interface ProbeResult {
  ok: VideoMeta[]
  rejected: { path: string; reason: RejectReason }[]
}

export interface CompressRequest {
  taskId: string
  path: string
  presetId: PresetId
  /** 高级面板里手动调整后的 CRF；null 表示跟随档位 */
  crfOverride: number | null
}

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'done'
  | 'kept_original'
  | 'cancelled'
  | 'failed'

/** 主进程 → 渲染进程的进度事件 */
export interface ProgressEvent {
  taskId: string
  percent: number
  speed: number | null
  etaSec: number | null
}

/** 主进程 → 渲染进程的状态事件 */
export interface TaskUpdateEvent {
  taskId: string
  status: TaskStatus
  /** 仅 done: 输出体积与节省比例 */
  outputPath?: string
  outputBytes?: number
  savedPercent?: number
  /** 仅 kept_original */
  originalBytes?: number
  /** 仅 failed */
  message?: string
}
