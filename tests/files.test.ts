import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, writeFile, mkdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import {
  validateInputPath,
  validateInputPaths,
  nextOutputPath,
  isMeaningfullySmaller,
  MIN_SAVINGS_RATIO,
  VIDEO_EXTS,
  PathError
} from '../src/main/files'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tutoshrink-files-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function makeFile(name: string, bytes = 16): Promise<string> {
  const p = join(dir, name)
  await mkdir(join(p, '..'), { recursive: true })
  await writeFile(p, Buffer.alloc(bytes, 1))
  return p
}

describe('VIDEO_EXTS', () => {
  it('has no leading-dot-less entries', () => {
    for (const ext of VIDEO_EXTS) expect(ext.startsWith('.')).toBe(true)
  })
  it('is all lowercase', () => {
    for (const ext of VIDEO_EXTS) expect(ext).toBe(ext.toLowerCase())
  })
})

describe('validateInputPath', () => {
  it('accepts an existing video file and returns a normalized absolute path', async () => {
    const p = await makeFile('a.mp4')
    await expect(validateInputPath(p)).resolves.toBe(p)
  })

  it('accepts uppercase extensions', async () => {
    const p = await makeFile('b.MP4')
    await expect(validateInputPath(p)).resolves.toBe(p)
  })

  it('accepts Chinese file names and directories with spaces', async () => {
    const p = await makeFile(join('中文 目录', '我的 视频 (测试版).mkv'))
    await expect(validateInputPath(p)).resolves.toBe(p)
  })

  it('accepts emoji and other unicode in names', async () => {
    const p = await makeFile('🎬 clip — 测试 (1).webm')
    await expect(validateInputPath(p)).resolves.toBe(p)
  })

  it('normalizes ".." and duplicate separators', async () => {
    const p = await makeFile('c.mp4')
    const messy = `${dir}${sep}.${sep}${sep}c.mp4`
    const out = await validateInputPath(messy)
    expect(out).toBe(p)
    expect(out.includes(`.${sep}.`)).toBe(false)
  })

  it('rejects non-string input', async () => {
    for (const bad of [null, undefined, 42, {}, []]) {
      await expect(validateInputPath(bad as unknown)).rejects.toBeInstanceOf(PathError)
    }
  })

  it('rejects empty string', async () => {
    await expect(validateInputPath('')).rejects.toMatchObject({ reason: 'invalid' })
  })

  it('rejects relative paths', async () => {
    await expect(validateInputPath('video.mp4')).rejects.toMatchObject({ reason: 'not_absolute' })
  })

  it('rejects paths containing NUL', async () => {
    await expect(validateInputPath(`/tmp/a\0.mp4`)).rejects.toMatchObject({ reason: 'invalid' })
  })

  it('rejects a directory', async () => {
    const d = join(dir, 'folder.mp4')
    await mkdir(d)
    await expect(validateInputPath(d)).rejects.toMatchObject({ reason: 'not_a_file' })
  })

  it('rejects a missing file', async () => {
    await expect(validateInputPath(join(dir, 'nope.mp4'))).rejects.toMatchObject({
      reason: 'not_found'
    })
  })

  it('rejects a disallowed extension even if the file exists', async () => {
    const p = await makeFile('notes.txt')
    await expect(validateInputPath(p)).rejects.toMatchObject({ reason: 'unsupported_ext' })
  })

  it('rejects a file with no extension', async () => {
    const p = await makeFile('README')
    await expect(validateInputPath(p)).rejects.toMatchObject({ reason: 'unsupported_ext' })
  })

  it('rejects ".." as extension smuggling (video.mp4.txt)', async () => {
    const p = await makeFile('video.mp4.txt')
    await expect(validateInputPath(p)).rejects.toMatchObject({ reason: 'unsupported_ext' })
  })
})

describe('validateInputPaths', () => {
  it('splits good and bad paths, preserving order of good ones', async () => {
    const a = await makeFile('1.mp4')
    const b = await makeFile('2.mkv')
    const bad = join(dir, 'missing.mp4')
    const res = await validateInputPaths([a, bad, b, 42 as unknown as string])
    expect(res.ok).toEqual([a, b])
    expect(res.rejected).toHaveLength(2)
    expect(res.rejected[0]!.path).toBe(bad)
    expect(res.rejected[0]!.reason).toBe('not_found')
    expect(res.rejected[1]!.reason).toBe('invalid')
  })

  it('returns empty buckets for empty input', async () => {
    await expect(validateInputPaths([])).resolves.toEqual({ ok: [], rejected: [] })
  })

  it('deduplicates the same path', async () => {
    const a = await makeFile('dup.mp4')
    const res = await validateInputPaths([a, a])
    expect(res.ok).toEqual([a])
  })
})

describe('nextOutputPath', () => {
  it('uses <name>_compressed.mp4 in the same directory', async () => {
    const input = join(dir, 'movie.mov')
    await expect(nextOutputPath(input)).resolves.toBe(join(dir, 'movie_compressed.mp4'))
  })

  it('increments with " (1)", " (2)" … when the target exists', async () => {
    const input = join(dir, 'movie.mov')
    await writeFile(join(dir, 'movie_compressed.mp4'), '')
    await expect(nextOutputPath(input)).resolves.toBe(join(dir, 'movie_compressed (1).mp4'))
    await writeFile(join(dir, 'movie_compressed (1).mp4'), '')
    await expect(nextOutputPath(input)).resolves.toBe(join(dir, 'movie_compressed (2).mp4'))
  })

  it('skips over an existing gap instead of stopping at the first free slot? (fills first free slot)', async () => {
    const input = join(dir, 'movie.mov')
    await writeFile(join(dir, 'movie_compressed (2).mp4'), '')
    await expect(nextOutputPath(input)).resolves.toBe(join(dir, 'movie_compressed.mp4'))
  })

  it('keeps dots in the original name (only the last extension is replaced)', async () => {
    const input = join(dir, 'S01E02.final.mkv')
    await expect(nextOutputPath(input)).resolves.toBe(join(dir, 'S01E02.final_compressed.mp4'))
  })

  it('works with Chinese names and spaces', async () => {
    const input = join(dir, '我的 电影.mp4')
    await expect(nextOutputPath(input)).resolves.toBe(join(dir, '我的 电影_compressed.mp4'))
  })

  it('does not collide when the input itself is already *_compressed.mp4', async () => {
    const input = join(dir, 'x_compressed.mp4')
    // 输入文件本身存在（它就是要被处理的原文件）
    await writeFile(input, '')
    const out = await nextOutputPath(input)
    expect(out).toBe(join(dir, 'x_compressed_compressed.mp4'))
  })

  it('respects an explicit "already exists" probe (dependency injection)', async () => {
    const input = join(dir, 'y.mp4')
    const taken = new Set([join(dir, 'y_compressed.mp4'), join(dir, 'y_compressed (1).mp4')])
    const out = await nextOutputPath(input, async (p) => taken.has(p))
    expect(out).toBe(join(dir, 'y_compressed (2).mp4'))
  })
})

describe('isMeaningfullySmaller', () => {
  const ORIGINAL = 1000

  it('rejects output >= 95% of original (the "already small enough" case)', () => {
    expect(MIN_SAVINGS_RATIO).toBe(0.95)
    expect(isMeaningfullySmaller(950, ORIGINAL)).toBe(false)
    expect(isMeaningfullySmaller(951, ORIGINAL)).toBe(false)
    expect(isMeaningfullySmaller(1000, ORIGINAL)).toBe(false)
    expect(isMeaningfullySmaller(5000, ORIGINAL)).toBe(false)
  })

  it('accepts output < 95% of original', () => {
    expect(isMeaningfullySmaller(949, ORIGINAL)).toBe(true)
    expect(isMeaningfullySmaller(1, ORIGINAL)).toBe(true)
  })

  it('rejects an empty or missing output (0 bytes)', () => {
    expect(isMeaningfullySmaller(0, ORIGINAL)).toBe(false)
  })

  it('rejects when either side is unknown/NaN', () => {
    expect(isMeaningfullySmaller(Number.NaN, ORIGINAL)).toBe(false)
    expect(isMeaningfullySmaller(100, Number.NaN)).toBe(false)
    expect(isMeaningfullySmaller(100, 0)).toBe(false)
    expect(isMeaningfullySmaller(-1, ORIGINAL)).toBe(false)
  })

  it('saves ratio is computed correctly at the boundary', async () => {
    const a = join(dir, 'a.mp4')
    await writeFile(a, Buffer.alloc(1000, 1))
    const s = await stat(a)
    expect(isMeaningfullySmaller(s.size * 0.94, s.size)).toBe(true)
    expect(isMeaningfullySmaller(s.size * 0.95, s.size)).toBe(false)
  })
})
