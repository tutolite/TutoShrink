/**
 * 集成测试：真的起 ffmpeg 子进程。
 * 需要机器上装了 ffmpeg（dev 模式下 resolveBinaries 走 PATH）。
 * 没装就整组跳过，CI 的 windows runner 自带 ffmpeg 但不在 PATH 的稳定位置，
 * 所以这里显式检测。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, rm, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Ffmpeg } from '../src/main/ffmpeg'
import { validateInputPath, validateInputPaths } from '../src/main/files'

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0

function makeVideo(path: string, seconds = 3): boolean {
  const r = spawnSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-f', 'lavfi', '-i', `testsrc2=size=320x240:rate=15:duration=${seconds}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-an', '-y', path
    ],
    { stdio: 'ignore' }
  )
  return r.status === 0
}

describe.skipIf(!hasFfmpeg)('Ffmpeg integration (real subprocess)', () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tutoshrink-it-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('probes duration and size', async () => {
    const p = join(dir, 'probe.mp4')
    expect(makeVideo(p, 2)).toBe(true)
    const info = await new Ffmpeg().probe(p)
    expect(info.durationSec).toBeGreaterThan(1.5)
    expect(info.durationSec).toBeLessThan(2.5)
    expect(info.sizeBytes).toBeGreaterThan(0)
  })

  it('compresses a Chinese-named file in a Chinese directory with spaces', async () => {
    const sub = join(dir, '中文 目录')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(sub, { recursive: true })
    const input = join(sub, '我的 电影（测试版）.mp4')
    expect(makeVideo(input, 3)).toBe(true)

    const ok = await validateInputPath(input)
    expect(ok).toBe(input)

    const snaps: number[] = []
    const f = new Ffmpeg()
    const info = await f.probe(input)
    const res = await f.compress({
      input,
      crf: 30,
      encoderPreset: 'medium',
      durationSec: info.durationSec ?? 0,
      onProgress: (s) => snaps.push(s.percent)
    })

    expect(res.status).toBe('done')
    if (res.status !== 'done') return
    expect(res.outputPath).toBe(join(sub, '我的 电影（测试版）_compressed.mp4'))
    expect(res.outputBytes).toBeLessThan(res.originalBytes)
    expect(res.savedPercent).toBeLessThan(0)
    // 进度必须单调不减，且以 100 收尾
    expect(snaps.length).toBeGreaterThan(0)
    for (let i = 1; i < snaps.length; i++) expect(snaps[i]).toBeGreaterThanOrEqual(snaps[i - 1]!)
    expect(snaps[snaps.length - 1]).toBe(100)
  })

  it('never overwrites: second run picks the incremented name', async () => {
    const input = join(dir, 'twice.mp4')
    expect(makeVideo(input, 2)).toBe(true)
    const f = new Ffmpeg()
    const a = await f.compress({ input, crf: 30, encoderPreset: 'veryfast', durationSec: 2 })
    const b = await f.compress({ input, crf: 30, encoderPreset: 'veryfast', durationSec: 2 })
    expect(a.status).toBe('done')
    expect(b.status).toBe('done')
    if (a.status !== 'done' || b.status !== 'done') return
    expect(a.outputPath).not.toBe(b.outputPath)
    expect(b.outputPath.endsWith('twice_compressed (1).mp4')).toBe(true)
  })

  it('keeps the original and deletes the output when the result is not smaller', async () => {
    // 极小的源文件：再压几乎不可能小 5% 以上
    const input = join(dir, 'tiny.mp4')
    const r = spawnSync(
      'ffmpeg',
      ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=5:duration=1',
       '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '51', '-pix_fmt', 'yuv420p', '-an', '-y', input],
      { stdio: 'ignore' }
    )
    expect(r.status).toBe(0)

    const res = await new Ffmpeg().compress({
      input,
      crf: 23,
      encoderPreset: 'veryfast',
      durationSec: 1
    })
    expect(res.status).toBe('kept_original')
    // 输出文件被删，只剩原文件
    const files = (await readdir(dir)).filter((n) => n.startsWith('tiny'))
    expect(files).toEqual(['tiny.mp4'])
  })

  it('cancels and removes the partial output', async () => {
    const input = join(dir, 'cancel.mp4')
    expect(makeVideo(input, 10)).toBe(true)
    const f = new Ffmpeg()
    const p = f.compress({
      input,
      crf: 18,
      encoderPreset: 'medium',
      durationSec: 10,
      onProgress: (s) => {
        if (s.percent > 5) f.cancel()
      }
    })
    const res = await p
    expect(res.status).toBe('cancelled')
    const files = (await readdir(dir)).filter((n) => n.startsWith('cancel'))
    expect(files).toEqual(['cancel.mp4'])
  })

  it('rejects a second concurrent task (serial guarantee)', async () => {
    const a = join(dir, 's1.mp4')
    const b = join(dir, 's2.mp4')
    expect(makeVideo(a, 5)).toBe(true)
    expect(makeVideo(b, 5)).toBe(true)
    const f = new Ffmpeg()
    const first = f.compress({ input: a, crf: 30, encoderPreset: 'veryfast', durationSec: 5 })
    await expect(
      f.compress({ input: b, crf: 30, encoderPreset: 'veryfast', durationSec: 5 })
    ).rejects.toThrow(/already running/)
    expect((await first).status).toBe('done')
    // 前一个结束后可以继续
    expect((await f.compress({ input: b, crf: 30, encoderPreset: 'veryfast', durationSec: 5 })).status).toBe('done')
  })

  it('fails cleanly on a missing input', async () => {
    const res = await new Ffmpeg().compress({
      input: join(dir, 'nope.mp4'),
      crf: 23,
      encoderPreset: 'veryfast',
      durationSec: 0
    })
    expect(res.status).toBe('failed')
  })

  it('handles a >200 char path', async () => {
    const longDir = join(dir, 'd'.repeat(120))
    const { mkdir } = await import('node:fs/promises')
    await mkdir(longDir, { recursive: true })
    const input = join(longDir, `${'f'.repeat(80)}.mp4`)
    expect(input.length).toBeGreaterThan(200)
    expect(makeVideo(input, 2)).toBe(true)
    const res = await new Ffmpeg().compress({
      input,
      crf: 30,
      encoderPreset: 'veryfast',
      durationSec: 2
    })
    expect(res.status).toBe('done')
  })
})
