import { ref, computed, watchEffect } from 'vue'
import { THEME_KEY } from '../i18n'

export type ThemeMode = 'system' | 'light' | 'dark'

function readSavedMode(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    /* 忽略 */
  }
  return 'system'
}

// 模块级单例：主题是全局状态，多个组件调用 useTheme() 共享同一份
const mode = ref<ThemeMode>(readSavedMode())
const mql = window.matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(mql.matches)

mql.addEventListener('change', (e) => {
  systemDark.value = e.matches
})

const resolved = computed<'light' | 'dark'>(() =>
  mode.value === 'system' ? (systemDark.value ? 'dark' : 'light') : mode.value
)

// 唯一写 DOM 的地方：来源（system/light/dark）与结果（light/dark）都记在 <html> 上
watchEffect(() => {
  document.documentElement.dataset.theme = resolved.value
  document.documentElement.dataset.themeMode = mode.value
})

export function useTheme() {
  function setMode(next: ThemeMode): void {
    mode.value = next
    try {
      localStorage.setItem(THEME_KEY, next)
    } catch {
      /* 忽略 */
    }
  }
  return { mode, resolved, setMode }
}
