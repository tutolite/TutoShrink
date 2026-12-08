/**
 * ffmpeg 进度解析。纯逻辑，不碰子进程，方便单测。
 *
 * ffmpeg 用 `-nostats -progress pipe:1` 时，stdout 是一串 key=value 行，
 * 每个"块"以 progress=continue / progress=end 收尾。
 *
 * 注意 out_time_us 的单位是**微秒**（不是毫秒）——这是 ffmpeg 的历史遗留命名，
 * out_time_ms 其实也是微秒。这里统一按微秒换算成秒。
 */

/** 进度快照，主进程直接转给渲染进程 */
export interface ProgressSnapshot {
  /** 0–100；未结束时上限 99.9，progress=end 才给 100 */
  percent: number
  /** 编码倍速，例如 1.85；N/A 时为 null */
  speed: number | null
  /** 预计剩余秒数；算不出时为 null */
  etaSec: number | null
  /** 已编码秒数 */
  outTimeSec: number
  done: boolean
}

/**
 * 行缓冲。子进程的 stdout 按 chunk 到达，一行经常被切成两个 chunk，
 * 必须先拼回完整行再解析，否则会丢进度。
 */
export class LineBuffer {
  private rest = ''
  /** 上一个 chunk 以 \r 结尾，本 chunk 若以 \n 开头，这个 \n 属于同一个 CRLF，要吃掉 */
  private pendingCR = false

  push(chunk: string): string[] {
    if (!chunk) return []
    let input = chunk
    if (this.pendingCR) {
      this.pendingCR = false
      if (input.startsWith('\n')) input = input.slice(1)
    }
    if (input === '') return []

    const lines = (this.rest + input).split(/\r\n|\r|\n/)
    // 最后一段没有换行符结尾，可能是半行，留到下次拼接
    this.rest = lines.pop() ?? ''
    if (input.endsWith('\r')) this.pendingCR = true
    return lines
  }

  /** 进程结束时把残留的不完整行吐出来 */
  flush(): string[] {
    const rest = this.rest
    this.rest = ''
    this.pendingCR = false
    return rest ? [rest] : []
  }
}

export class ProgressParser {
  private block: Record<string, string> = {}

  /**
   * @param durationSec 总时长（ffprobe 取），未知传 0
   */
  constructor(private readonly durationSec: number) {}

  /** 喂一行；凑满一个块返回快照，否则返回 null */
  feedLine(line: string): ProgressSnapshot | null {
    const idx = line.indexOf('=')
    if (idx <= 0) return null

    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()

    if (key !== 'progress') {
      this.block[key] = value
      return null
    }

    const snap = this.snapshot(value === 'end')
    this.block = {}
    return snap
  }

  private snapshot(done: boolean): ProgressSnapshot {
    // out_time_us 单位是微秒；开头可能是 N/A 或负数，统一夹到 0
    const us = Number(this.block['out_time_us'])
    const outTimeSec = Number.isFinite(us) && us > 0 ? us / 1e6 : 0

    const rawSpeed = this.block['speed']
    const parsedSpeed = rawSpeed ? Number.parseFloat(rawSpeed) : Number.NaN
    const speed =
      !rawSpeed || !/^[\d.]+x?$/.test(rawSpeed) || !Number.isFinite(parsedSpeed) || parsedSpeed <= 0
        ? null
        : parsedSpeed

    const duration = this.durationSec

    let percent: number
    if (done) {
      percent = 100
    } else if (duration > 0) {
      percent = Math.min(99.9, (outTimeSec / duration) * 100)
    } else {
      percent = 0
    }

    let etaSec: number | null
    if (done) {
      etaSec = 0
    } else if (speed !== null && duration > 0) {
      etaSec = Math.max(0, (duration - outTimeSec) / speed)
    } else {
      etaSec = null
    }

    return { percent, speed, etaSec, outTimeSec, done }
  }
}
