/**
 * 三个压缩档位。只有三个，刻意不做更多——这是产品的核心承诺。
 * CRF 越大体积越小、画质越差；libx264 的 23 是通用意义上的"视觉无损"起点。
 */
export type PresetId = 'recommended' | 'extreme' | 'high'

export interface PresetSpec {
  id: PresetId
  crf: number
  /** -preset 值，影响速度与压缩率 */
  encoderPreset: 'veryfast' | 'medium'
  /** 界面文案的 i18n key */
  labelKey: string
  descKey: string
}

export const PRESETS: readonly PresetSpec[] = [
  {
    id: 'recommended',
    crf: 23,
    encoderPreset: 'veryfast',
    labelKey: 'preset.recommended.label',
    descKey: 'preset.recommended.desc'
  },
  {
    id: 'extreme',
    crf: 27,
    encoderPreset: 'medium',
    labelKey: 'preset.extreme.label',
    descKey: 'preset.extreme.desc'
  },
  {
    id: 'high',
    crf: 20,
    encoderPreset: 'veryfast',
    labelKey: 'preset.high.label',
    descKey: 'preset.high.desc'
  }
] as const

export const DEFAULT_PRESET_ID: PresetId = 'recommended'

/** 高级滑杆范围（含端点） */
export const CRF_MIN = 18
export const CRF_MAX = 32

export function getPreset(id: PresetId): PresetSpec {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0]
}
