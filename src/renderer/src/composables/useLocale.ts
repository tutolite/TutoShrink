import { ref, computed, watch } from 'vue'
import { i18n, LOCALES, initialLocalePref, setLocale, type LocaleId, type LocalePref } from '../i18n'

// 同样做成模块级单例：界面上的语言下拉与 i18n 实例保持同一份来源
const pref = ref<LocalePref>(initialLocalePref())

const current = computed<LocaleId>(() => i18n.global.locale.value as LocaleId)

// 立即同步一次（首屏语言由 i18n/index.ts 初始化时已决定），之后跟随下拉变化
watch(pref, (p) => setLocale(p), { flush: 'sync' })

export function useLocale() {
  return { pref, current, locales: LOCALES, setPref: (p: LocalePref) => (pref.value = p) }
}
