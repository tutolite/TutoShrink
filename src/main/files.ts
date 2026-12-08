/**
 * 文件系统侧的逻辑：输入路径校验、输出命名、压缩效果判定。
 *
 * 所有来自渲染进程的路径都必须先过 validateInputPath —— preload 只负责把 File 换成
 * 真实路径，路径内容本身不被信任。
 */
import { stat } from 'node:fs/promises'
import { isAbsolute, join, normalize, parse, extname } from 'node:path'

export const VIDEO_EXTS = new Set([
  '.mp4',
  '.m4v',
  '.mov',
  '.mkv',
  '.avi',
  '.wmv',
  '.flv',
  '.webm',
  '.ts',
  '.mts',
  '.m2ts',
  '.3gp',
  '.mpg',
  '.mpeg',
  '.ogv'
])

/** 输出体积必须 < 原文件的 95%，否则视为"这个文件已经够小了" */
export const MIN_SAVINGS_RATIO = 0.95

export type PathErrorReason =
  | 'invalid'
  | 'not_absolute'
  | 'not_found'
  | 'not_a_file'
  | 'unsupported_ext'

export class PathError extends Error {
  constructor(
    readonly reason: PathErrorReason,
    readonly input?: string
  ) {
    super(`${reason}`)
    this.name = 'PathError'
  }
}

export interface RejectedPath {
  path: string
  reason: PathErrorReason
}

/**
 * 校验并规范化一个输入路径。
 * @throws {PathError}
 */
export async function validateInputPath(input: unknown): Promise<string> {
  if (typeof input !== 'string' || input.length === 0) throw new PathError('invalid')
  // NUL 会在某些底层 API 处截断路径，直接拒绝
  if (input.includes('\0')) throw new PathError('invalid', input)

  if (!isAbsolute(input)) throw new PathError('not_absolute', input)

  const p = normalize(input)
  if (!VIDEO_EXTS.has(extname(p).toLowerCase())) throw new PathError('unsupported_ext', input)

  const st = await stat(p).catch(() => null)
  if (!st) throw new PathError('not_found', input)
  if (!st.isFile()) throw new PathError('not_a_file', input)

  return p
}

/** 批量校验：好的一批保持原顺序并去重，坏的带上原因 */
export async function validateInputPaths(
  inputs: unknown[]
): Promise<{ ok: string[]; rejected: RejectedPath[] }> {
  const ok: string[] = []
  const rejected: RejectedPath[] = []
  const seen = new Set<string>()

  for (const input of inputs) {
    try {
      const p = await validateInputPath(input)
      if (seen.has(p)) continue
      seen.add(p)
      ok.push(p)
    } catch (e) {
      if (e instanceof PathError) rejected.push({ path: String(input), reason: e.reason })
      else rejected.push({ path: String(input), reason: 'invalid' })
    }
  }

  return { ok, rejected }
}

export type ExistsFn = (p: string) => Promise<boolean>

const defaultExists: ExistsFn = async (p) => {
  const st = await stat(p).catch(() => null)
  return st !== null
}

/**
 * 输出路径：同目录下 `<原名>_compressed.mp4`，已存在则 `… (1).mp4`、`… (2).mp4` 递增。
 * 用 -n 保证 ffmpeg 绝不覆盖，所以这里必须挑一个确实不存在的名字。
 */
export async function nextOutputPath(inputPath: string, exists: ExistsFn = defaultExists): Promise<string> {
  const { dir, name } = parse(inputPath)
  const base = join(dir, `${name}_compressed`)

  const first = `${base}.mp4`
  if (!(await exists(first))) return first

  for (let i = 1; i < 10000; i++) {
    const candidate = `${base} (${i}).mp4`
    if (!(await exists(candidate))) return candidate
  }
  throw new Error('too many output collisions')
}

/**
 * 压缩是否"有意义"：输出存在、非空、且小于原文件的 95%。
 * 不满足时调用方应删除输出并保留原文件，避免用户吐槽"压完反而更大"。
 */
export function isMeaningfullySmaller(outputBytes: number, originalBytes: number): boolean {
  if (!Number.isFinite(outputBytes) || !Number.isFinite(originalBytes)) return false
  if (outputBytes <= 0 || originalBytes <= 0) return false
  return outputBytes < originalBytes * MIN_SAVINGS_RATIO
}

/** 给界面用的体积百分比变化，例如 -66 */
export function savingsPercent(originalBytes: number, outputBytes: number): number {
  if (originalBytes <= 0) return 0
  return Math.round(((outputBytes - originalBytes) / originalBytes) * 100)
}
