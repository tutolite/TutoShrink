import { describe, it, expect } from 'vitest'
import { buildArgs, parseProbeJson } from '../src/main/ffmpeg'

describe('buildArgs', () => {
  const base = {
    input: 'C:\\视频 目录\\我的 电影.mp4',
    output: 'C:\\视频 目录\\我的 电影_compressed.mp4',
    crf: 23,
    encoderPreset: 'veryfast' as const
  }

  it('returns an array (never a shell string)', () => {
    expect(Array.isArray(buildArgs(base))).toBe(true)
  })

  it('puts the input path in exactly one argv slot, unquoted', () => {
    const args = buildArgs(base)
    const i = args.indexOf('-i')
    expect(args[i + 1]).toBe(base.input)
    // 路径里的空格/反斜杠原样保留，不加工、不转义
    expect(args[i + 1]!.includes('"')).toBe(false)
  })

  it('emits the fixed contract flags', () => {
    const args = buildArgs(base).join(' ')
    expect(args).toContain('-hide_banner')
    expect(args).toContain('-nostats')
    expect(args).toContain('-progress pipe:1')
    expect(args).toContain('-map 0:v:0')
    expect(args).toContain('-map 0:a?')
    expect(args).toContain('-c:v libx264')
    expect(args).toContain('-pix_fmt yuv420p')
    expect(args).toContain('-c:a aac')
    expect(args).toContain('-b:a 128k')
    expect(args).toContain('-movflags +faststart')
  })

  it('always ends with -n <output> so we never overwrite the source', () => {
    const args = buildArgs(base)
    expect(args.slice(-2)).toEqual(['-n', base.output])
    expect(args).not.toContain('-y')
  })

  it('applies crf and encoder preset', () => {
    const args = buildArgs({ ...base, crf: 27, encoderPreset: 'medium' })
    expect(args[args.indexOf('-crf') + 1]).toBe('27')
    expect(args[args.indexOf('-preset') + 1]).toBe('medium')
  })

  it('does not map or copy subtitle/data streams', () => {
    const args = buildArgs(base)
    expect(args.join(' ')).not.toMatch(/-map 0:s/)
    expect(args.join(' ')).not.toMatch(/-c:s/)
    expect(args.join(' ')).not.toMatch(/-sn\b/)
  })

  it('does not use shell:true-ish constructs (no &&, |, > in any arg)', () => {
    for (const a of buildArgs(base)) {
      expect(a).not.toMatch(/[&|<>]/)
    }
  })
})

describe('parseProbeJson', () => {
  it('parses duration and size from ffprobe output', () => {
    const json = JSON.stringify({
      format: { duration: '120.533000', size: '73400320' },
      streams: [{ codec_type: 'video', codec_name: 'h264' }]
    })
    expect(parseProbeJson(json)).toEqual({ durationSec: 120.533, sizeBytes: 73400320 })
  })

  it('returns nulls when duration or size is N/A', () => {
    const json = JSON.stringify({ format: { duration: 'N/A', size: 'N/A' } })
    expect(parseProbeJson(json)).toEqual({ durationSec: null, sizeBytes: null })
  })

  it('returns nulls for missing format', () => {
    expect(parseProbeJson(JSON.stringify({}))).toEqual({ durationSec: null, sizeBytes: null })
  })

  it('does not throw on malformed JSON, returns nulls', () => {
    expect(parseProbeJson('not json')).toEqual({ durationSec: null, sizeBytes: null })
    expect(parseProbeJson('')).toEqual({ durationSec: null, sizeBytes: null })
  })

  it('treats 0 / negative duration as unknown', () => {
    expect(parseProbeJson(JSON.stringify({ format: { duration: '0' } }))).toEqual({
      durationSec: null,
      sizeBytes: null
    })
    expect(parseProbeJson(JSON.stringify({ format: { duration: '-1' } }))).toEqual({
      durationSec: null,
      sizeBytes: null
    })
  })
})
