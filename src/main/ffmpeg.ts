/**
 * FFmpeg / FFprobe 调用。整个应用里**只有这个文件** spawn 子进程。
 *
 * 约定：
 * - spawn 一律传参数数组，绝不 shell:true（中文路径 + 空格 + 注入风险）。
 * - stdout/stderr 用 utf8 解码，按行缓冲后解析（见 progress.ts）。
 * - 串行：同时只允许一个压缩任务在跑。
 * - 取消：kill 子进程 + 删除未完成的输出文件。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { promises as fs, existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { LineBuffer, ProgressParser, type ProgressSnapshot } from './progress'
import { isMeaningfullySmaller, nextOutputPath, savingsPercent } from './files'
import { resolveBinaries, type BinaryPaths } from './paths'

export interface CompressOptions {
  input: string
  crf: number
  encoderPreset: 'veryfast' | 'medium'
  /** 每次进度块到达时回调；调用方负责节流 */
  onProgress?: (snap: ProgressSnapshot) => void
  /** 总时长，ffprobe 拿不到时传 0 */
  durationSec: number
}

export type CompressOutcome =
  | {
      status: 'done'
      outputPath: string
      originalBytes: number
      outputBytes: number
      savedPercent: number
    }
  | { status: 'kept_original'; reason: 'not_smaller'; originalBytes: number; outputBytes: number }
  | { status: 'cancelled' }
  | { status: 'failed'; message: string }

export interface ProbeInfo {
  durationSec: number | null
  sizeBytes: number | null
}

/** 构造压缩参数。纯函数，单测直接覆盖。 */
export function buildArgs(opts: {
  input: string
  output: string
  crf: number
  encoderPreset: 'veryfast' | 'medium'
}): string[] {
  return [
    '-hide_banner',
    '-nostats',
    '-progress',
    'pipe:1',
    '-i',
    opts.input,
    // 只取第一条视频流和（可选的）所有音频流；字幕/数据流不带走
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    opts.encoderPreset,
    '-crf',
    String(opts.crf),
    // 10-bit / 4:2:2 素材压成 yuv420p，保证微信、手机、电视都能播
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    // 绝不覆盖已有文件
    '-n',
    opts.output
  ]
}

/** 解析 ffprobe -print_format json 的输出；坏数据一律返回 null 而不是抛错 */
export function parseProbeJson(raw: string): ProbeInfo {
  const empty: ProbeInfo = { durationSec: null, sizeBytes: null }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return empty
  }
  if (!json || typeof json !== 'object') return empty
  const format = (json as { format?: Record<string, unknown> }).format
  if (!format || typeof format !== 'object') return empty

  const toPositive = (v: unknown): number | null => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : null
  }

  return {
    durationSec: toPositive(format.duration),
    sizeBytes: toPositive(format.size)
  }
}

/** stderr 只保留尾部若干字符，失败时回传给人看 */
const STDERR_TAIL = 8 * 1024

function stderrTail(buf: string): string {
  return buf.length > STDERR_TAIL ? buf.slice(-STDERR_TAIL) : buf
}

export class Ffmpeg {
  private paths: BinaryPaths
  private active: { child: ChildProcess | null; outputPath: string } | null = null
  private cancelHandler: (() => void) | null = null

  constructor(paths: BinaryPaths = resolveBinaries()) {
    this.paths = paths
  }

  get binaryPaths(): BinaryPaths {
    return this.paths
  }

  /** 打包态下二进制是否齐全 */
  checkBinaries(): string | null {
    if (this.paths.source !== 'bundled') return null
    const missing = [this.paths.ffmpeg, this.paths.ffprobe].filter((p) => !existsSync(p))
    return missing.length ? `missing ffmpeg binaries: ${missing.join(', ')}` : null
  }

  /** 读取时长与体积 */
  async probe(inputPath: string): Promise<ProbeInfo> {
    return new Promise<ProbeInfo>((resolve) => {
      const args = [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        inputPath
      ]
      let out = ''
      const child = spawn(this.paths.ffprobe, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (c: string) => (out += c))
      child.stderr.on('data', () => {
        /* 探测失败时体积/时长用文件的 stat 兜底 */
      })
      child.on('error', () => resolve({ durationSec: null, sizeBytes: null }))
      child.on('close', async () => {
        const parsed = parseProbeJson(out)
        if (parsed.sizeBytes === null) {
          const st = await stat(inputPath).catch(() => null)
          if (st) parsed.sizeBytes = st.size
        }
        resolve(parsed)
      })
    })
  }

  /** 是否有任务在跑 */
  get busy(): boolean {
    return this.active !== null
  }

  /**
   * 压缩单个文件。调用方负责排队；这里再次保证串行。
   */
  async compress(opts: CompressOptions): Promise<CompressOutcome> {
    // 同步占位，避免 await 期间第二个调用挤进来（竞态窗口）
    if (this.active) throw new Error('a compression task is already running')
    this.active = { child: null, outputPath: '' }

    const releaseSlot = (): void => {
      this.active = null
      this.cancelHandler = null
    }

    try {
      return await this.compressInner(opts, releaseSlot)
    } catch (err) {
      releaseSlot()
      throw err
    }
  }

  private async compressInner(
    opts: CompressOptions,
    releaseSlot: () => void
  ): Promise<CompressOutcome> {
    const originalStat = await stat(opts.input).catch(() => null)
    const originalBytes = originalStat?.size ?? 0

    const outputPath = await nextOutputPath(opts.input)
    const args = buildArgs({
      input: opts.input,
      output: outputPath,
      crf: opts.crf,
      encoderPreset: opts.encoderPreset
    })

    return new Promise<CompressOutcome>((resolve) => {
      let stderr = ''
      let cancelled = false
      let settled = false

      const child = spawn(this.paths.ffmpeg, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      if (this.active) {
        this.active.child = child
        this.active.outputPath = outputPath
      } else {
        this.active = { child, outputPath }
      }

      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')

      const buffer = new LineBuffer()
      const parser = new ProgressParser(opts.durationSec)

      const handleLines = (lines: string[]): void => {
        for (const line of lines) {
          const snap = parser.feedLine(line)
          if (snap) opts.onProgress?.(snap)
        }
      }

      child.stdout.on('data', (chunk: string) => handleLines(buffer.push(chunk)))
      child.stdout.on('end', () => handleLines(buffer.flush()))
      // stderr 不解析，只留尾巴用于报错（-progress 已经把进度挪到 stdout 了）
      child.stderr.on('data', (chunk: string) => {
        stderr = stderrTail(stderr + chunk)
      })

      const cleanupOutput = async (): Promise<void> => {
        await fs.rm(outputPath, { force: true }).catch(() => undefined)
      }

      const finish = async (outcome: CompressOutcome): Promise<void> => {
        if (settled) return
        settled = true
        releaseSlot()
        resolve(outcome)
      }

      child.on('error', (err) => {
        void finish({ status: 'failed', message: err.message })
      })

      child.on('close', (code, signal) => {
        void (async () => {
          if (cancelled) {
            await cleanupOutput()
            return finish({ status: 'cancelled' })
          }
          if (code !== 0) {
            await cleanupOutput()
            const reason = signal ? `killed by ${signal}` : `exit code ${code}`
            return finish({ status: 'failed', message: `${reason}\n${stderr.trim()}`.trim() })
          }

          const outStat = await stat(outputPath).catch(() => null)
          if (!outStat || outStat.size === 0) {
            await cleanupOutput()
            return finish({
              status: 'failed',
              message: `output missing or empty\n${stderr.trim()}`.trim()
            })
          }

          // 压完比原文件还大（或几乎一样大）就丢弃输出，保留原文件
          if (!isMeaningfullySmaller(outStat.size, originalBytes)) {
            await cleanupOutput()
            return finish({
              status: 'kept_original',
              reason: 'not_smaller',
              originalBytes,
              outputBytes: outStat.size
            })
          }

          return finish({
            status: 'done',
            outputPath,
            originalBytes,
            outputBytes: outStat.size,
            savedPercent: savingsPercent(originalBytes, outStat.size)
          })
        })()
      })

      this.cancelHandler = () => {
        cancelled = true
        child.kill()
      }
    })
  }

  /**
   * 取消当前任务（若有）。返回是否真的取消了一个任务。
   * 真正的清理（删除半成品输出）发生在子进程的 close 回调里，避免和主流程抢。
   */
  cancel(): boolean {
    if (!this.active || !this.cancelHandler) return false
    this.cancelHandler()
    return true
  }
}

export const ffmpeg = new Ffmpeg()
