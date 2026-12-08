import { describe, it, expect } from 'vitest'
import { LineBuffer, ProgressParser } from '../src/main/progress'

describe('LineBuffer', () => {
  it('splits on \\n and keeps the trailing partial line buffered', () => {
    const lb = new LineBuffer()
    expect(lb.push('a=1\nb=')).toEqual(['a=1'])
    expect(lb.push('2\n')).toEqual(['b=2'])
  })

  it('handles a line split across two chunks (the classic ffmpeg case)', () => {
    const lb = new LineBuffer()
    expect(lb.push('out_time_us=1200')).toEqual([])
    expect(lb.push('000\nspeed=1.5x\n')).toEqual(['out_time_us=1200000', 'speed=1.5x'])
  })

  it('handles CRLF and bare CR', () => {
    const lb = new LineBuffer()
    expect(lb.push('a=1\r\nb=2\r\nc=3\r')).toEqual(['a=1', 'b=2', 'c=3'])
  })

  it('handles a line split in the middle of the CRLF', () => {
    const lb = new LineBuffer()
    // 单独的 \r 已经是行终止符（ffmpeg 在 Windows 上也用 \n，但别被别的东西坑到）
    expect(lb.push('a=1\r')).toEqual(['a=1'])
    // 紧接着的 \n 属于同一个 CRLF，不能产生一个空行
    expect(lb.push('\nb=2\r\n')).toEqual(['b=2'])
  })

  it('emits multiple lines from one chunk', () => {
    const lb = new LineBuffer()
    expect(lb.push('x=1\ny=2\nz=3\n')).toEqual(['x=1', 'y=2', 'z=3'])
  })

  it('flush() returns the unterminated tail then resets', () => {
    const lb = new LineBuffer()
    lb.push('progress=end')
    expect(lb.flush()).toEqual(['progress=end'])
    expect(lb.flush()).toEqual([])
  })

  it('ignores empty chunks', () => {
    const lb = new LineBuffer()
    expect(lb.push('')).toEqual([])
  })
})

describe('ProgressParser', () => {
  const DURATION = 100

  function feed(p: ProgressParser, block: string[]): ReturnType<ProgressParser['feedLine']>[] {
    const out: ReturnType<ProgressParser['feedLine']>[] = []
    for (const line of block) {
      const s = p.feedLine(line)
      if (s) out.push(s)
    }
    return out
  }

  it('returns null for k=v lines that are not the end of a block', () => {
    const p = new ProgressParser(DURATION)
    expect(p.feedLine('frame=120')).toBeNull()
    expect(p.feedLine('out_time_us=5000000')).toBeNull()
  })

  it('emits one snapshot when progress=continue arrives', () => {
    const p = new ProgressParser(DURATION)
    const snaps = feed(p, [
      'frame=120',
      'fps=30',
      'out_time_us=5000000',
      'speed=2.0x',
      'progress=continue'
    ])
    expect(snaps).toHaveLength(1)
    const s = snaps[0]!
    expect(s.done).toBe(false)
    expect(s.outTimeSec).toBe(5)
    expect(s.percent).toBe(5)
    expect(s.speed).toBe(2)
    expect(s.etaSec).toBe(47.5)
  })

  it('treats out_time_us as MICROSECONDS (ffmpeg naming legacy)', () => {
    const p = new ProgressParser(DURATION)
    // 12_000_000 us = 12 s -> 12% of 100 s. If it were ms, this would be 12000s.
    const [s] = feed(p, ['out_time_us=12000000', 'speed=1x', 'progress=continue'])
    expect(s!.outTimeSec).toBe(12)
    expect(s!.percent).toBe(12)
  })

  it('resets the block after each progress line', () => {
    const p = new ProgressParser(DURATION)
    feed(p, ['out_time_us=1000000', 'speed=1.0x', 'progress=continue'])
    const [s] = feed(p, ['progress=continue'])
    expect(s!.outTimeSec).toBe(0)
    expect(s!.speed).toBeNull()
  })

  it('clamps percent to 99.9 until progress=end', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['out_time_us=999999999', 'speed=1x', 'progress=continue'])
    expect(s!.percent).toBe(99.9)
    expect(s!.done).toBe(false)
  })

  it('forces 100% and eta 0 on progress=end', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['out_time_us=99000000', 'speed=1x', 'progress=end'])
    expect(s!.percent).toBe(100)
    expect(s!.done).toBe(true)
    expect(s!.etaSec).toBe(0)
  })

  it('handles N/A and negative out_time_us at stream start', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['out_time_us=N/A', 'speed=N/A', 'progress=continue'])
    expect(s!.outTimeSec).toBe(0)
    expect(s!.percent).toBe(0)
    expect(s!.speed).toBeNull()
    expect(s!.etaSec).toBeNull()
  })

  it('handles negative out_time_us', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['out_time_us=-5000', 'speed=1x', 'progress=continue'])
    expect(s!.outTimeSec).toBe(0)
    expect(Math.abs(s!.percent)).toBe(0)
  })

  it('yields percent 0 and no eta when duration is unknown (0)', () => {
    const p = new ProgressParser(0)
    const [s] = feed(p, ['out_time_us=5000000', 'speed=1x', 'progress=continue'])
    expect(s!.percent).toBe(0)
    expect(s!.etaSec).toBeNull()
  })

  it('yields no eta when speed is missing', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['out_time_us=5000000', 'progress=continue'])
    expect(s!.percent).toBe(5)
    expect(s!.speed).toBeNull()
    expect(s!.etaSec).toBeNull()
  })

  it('never returns a negative eta (speed estimates can overshoot)', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['out_time_us=120000000', 'speed=1x', 'progress=continue'])
    expect(s!.etaSec).toBe(0)
  })

  it('parses speed with trailing x only, not "N/A" or plain numbers', () => {
    const p = new ProgressParser(DURATION)
    const [a] = feed(p, ['speed=0.75x', 'progress=continue'])
    expect(a!.speed).toBe(0.75)
    const [b] = feed(p, ['speed=N/A', 'progress=continue'])
    expect(b!.speed).toBeNull()
    const [c] = feed(p, ['speed=0x', 'progress=continue'])
    expect(c!.speed).toBeNull()
  })

  it('ignores malformed lines without = and lines starting with =', () => {
    const p = new ProgressParser(DURATION)
    expect(p.feedLine('garbage')).toBeNull()
    expect(p.feedLine('=value')).toBeNull()
    expect(p.feedLine('')).toBeNull()
  })

  it('tolerates spaces around key and value', () => {
    const p = new ProgressParser(DURATION)
    const [s] = feed(p, ['  out_time_us = 2000000  ', 'progress = continue'])
    expect(s!.outTimeSec).toBe(2)
  })

  it('splits out_time fields when ffmpeg also emits out_time=HH:MM:SS.micro', () => {
    const p = new ProgressParser(DURATION)
    // ffmpeg prints both; we must prefer out_time_us and not choke on out_time
    const [s] = feed(p, [
      'out_time=00:00:05.000000',
      'out_time_us=5000000',
      'out_time_ms=5000000',
      'speed=1x',
      'progress=continue'
    ])
    expect(s!.outTimeSec).toBe(5)
  })
})

describe('LineBuffer + ProgressParser integration', () => {
  it('parses a realistic ffmpeg -progress stream split at arbitrary chunk boundaries', () => {
    const raw =
      'frame=30\n' +
      'fps=30.00\n' +
      'out_time_us=1000000\n' +
      'speed=3.0x\n' +
      'progress=continue\n' +
      'frame=60\n' +
      'fps=30.00\n' +
      'out_time_us=2000000\n' +
      'speed=3.1x\n' +
      'progress=continue\n' +
      'frame=90\n' +
      'out_time_us=3000000\n' +
      'speed=3.0x\n' +
      'progress=end\n'

    const lb = new LineBuffer()
    const parser = new ProgressParser(10)
    const snaps: NonNullable<ReturnType<ProgressParser['feedLine']>>[] = []

    // Feed 7 characters at a time to chop lines in the worst possible places
    for (let i = 0; i < raw.length; i += 7) {
      for (const line of lb.push(raw.slice(i, i + 7))) {
        const s = parser.feedLine(line)
        if (s) snaps.push(s)
      }
    }
    for (const line of lb.flush()) {
      const s = parser.feedLine(line)
      if (s) snaps.push(s)
    }

    expect(snaps).toHaveLength(3)
    expect(snaps.map((s) => s.percent)).toEqual([10, 20, 100])
    expect(snaps.map((s) => s.done)).toEqual([false, false, true])
    expect(snaps[0]!.speed).toBe(3)
    expect(snaps[0]!.etaSec).toBe(3)
  })
})
