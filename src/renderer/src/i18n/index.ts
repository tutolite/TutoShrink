import { createI18n } from 'vue-i18n'
import zhCN from './zh-CN'
import en from './en'

/**
 * 语言注册表。加一门新语言 = 新建一个 `<locale>.ts` + 在 LOCALES 里加一行，
 * 其余代码不用动（界面里的语言下拉自动读这张表）。
 */
export const LOCALES = [
  { id: 'zh-CN', label: '简体中文' },
  { id: 'en', label: 'English' }
] as const

export type LocaleId = (typeof LOCALES)[number]['id']
export type LocalePref = LocaleId | 'system'

export const THEME_KEY = 'ts.theme'
export const LOCALE_KEY = 'ts.locale'

const SUPPORTED = LOCALES.map((l) => l.id) as string[]

/** 把 navigator.language（zh-CN / zh-Hans-CN / en-US …）收敛到我们支持的 id */
function normalizeLocale(tag: string): LocaleId | null {
  const lower = tag.toLowerCase()
  if (lower.startsWith('zh')) return 'zh-CN'
  if (lower.startsWith('en')) return 'en'
  return null
}

function detectSystemLocale(): LocaleId {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined
  const candidates = nav?.languages?.length ? [...nav.languages] : nav?.language ? [nav.language] : []
  for (const tag of candidates) {
    const hit = normalizeLocale(tag)
    if (hit) return hit
  }
  return 'en'
}

export function resolveLocale(pref: LocalePref): LocaleId {
  return pref === 'system' ? detectSystemLocale() : pref
}

function initialPref(): LocalePref {
  try {
    const saved = localStorage.getItem(LOCALE_KEY)
    if (saved === 'system' || SUPPORTED.includes(saved ?? '')) return saved as LocalePref
  } catch {
    /* localStorage 不可用就用系统语言 */
  }
  return 'system'
}

export const i18n = createI18n({
  legacy: false,
  locale: resolveLocale(initialPref()),
  fallbackLocale: 'en',
  messages: { 'zh-CN': zhCN, en }
})

export function setLocale(pref: LocalePref): void {
  i18n.global.locale.value = resolveLocale(pref)
  try {
    localStorage.setItem(LOCALE_KEY, pref)
  } catch {
    /* 忽略 */
  }
  document.documentElement.lang = i18n.global.locale.value
}

export { initialPref as initialLocalePref, detectSystemLocale }
