/**
 * 定位 ffmpeg / ffprobe。
 *
 * - 开发模式（未打包）：直接用 PATH 里的 ffmpeg，方便本地调试。
 * - 打包后：固定从 process.resourcesPath/bin/<platform>-<arch>/ 取，
 *   electron-builder 的 extraResources 会把 resources/bin 整体拷进去。
 *
 * 不缓存 app.isPackaged 的结果：单测里可以直接传 override 覆盖。
 */
import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export type BinaryName = 'ffmpeg' | 'ffprobe'

export interface ResolveOptions {
  /** 默认 app.isPackaged */
  packaged?: boolean
  /** 默认 process.resourcesPath（打包时 Electron 注入） */
  resourcesPath?: string
  /** 默认 process.platform */
  platform?: NodeJS.Platform
  /** 默认 process.arch */
  arch?: string
}

export interface BinaryPaths {
  ffmpeg: string
  ffprobe: string
  /** dev = 走 PATH；bundled = 随包分发 */
  source: 'dev' | 'bundled'
}

const PLATFORM_DIR: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'win32',
  darwin: 'darwin',
  linux: 'linux'
}

/** resources/bin/<platform>-<arch> */
export function bundledBinDir(opts: ResolveOptions = {}): string {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const resources = opts.resourcesPath ?? process.resourcesPath ?? ''
  return join(resources, 'bin', `${PLATFORM_DIR[platform] ?? platform}-${arch}`)
}

function exeName(name: BinaryName, platform: NodeJS.Platform): string {
  return platform === 'win32' ? `${name}.exe` : name
}

export function resolveBinaries(opts: ResolveOptions = {}): BinaryPaths {
  const platform = opts.platform ?? process.platform
  const packaged = opts.packaged ?? Boolean(app?.isPackaged)

  if (packaged) {
    const dir = bundledBinDir(opts)
    return {
      ffmpeg: join(dir, exeName('ffmpeg', platform)),
      ffprobe: join(dir, exeName('ffprobe', platform)),
      source: 'bundled'
    }
  }

  // dev：PATH 查找。这里只返回裸命令名，交给 spawn 走 PATH。
  return {
    ffmpeg: exeName('ffmpeg', platform),
    ffprobe: exeName('ffprobe', platform),
    source: 'dev'
  }
}

/** 打包态下二进制缺失时，给出可操作的中文提示（界面会原样展示） */
export function missingBinaryHint(paths: BinaryPaths): string | null {
  if (paths.source !== 'bundled') return null
  const missing = [paths.ffmpeg, paths.ffprobe].filter((p) => !existsSync(p))
  if (missing.length === 0) return null
  return `缺少 FFmpeg 组件：${missing.join(', ')}`
}
