<script setup lang="ts">
import { useTheme } from '@/composables/useTheme'
import { useLocale } from '@/composables/useLocale'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const { mode: themeMode, setMode: setThemeMode } = useTheme()
const { pref: localePref, locales, setPref: setLocalePref } = useLocale()
</script>

<template>
  <header class="bar">
    <div class="brand">
      <span class="logo" aria-hidden="true">▚</span>
      <span class="name">{{ t('app.name') }}</span>
    </div>

    <div class="controls">
      <select
        class="ctl"
        :value="localePref"
        :aria-label="t('locale.label')"
        @change="setLocalePref(($event.target as HTMLSelectElement).value as typeof localePref)"
      >
        <option value="system">{{ t('locale.system') }}</option>
        <option v-for="l in locales" :key="l.id" :value="l.id">{{ l.label }}</option>
      </select>

      <select
        class="ctl"
        :value="themeMode"
        :aria-label="t('theme.label')"
        @change="setThemeMode(($event.target as HTMLSelectElement).value as typeof themeMode)"
      >
        <option value="system">{{ t('theme.system') }}</option>
        <option value="light">{{ t('theme.light') }}</option>
        <option value="dark">{{ t('theme.dark') }}</option>
      </select>
    </div>
  </header>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}
.logo {
  color: var(--accent);
  font-size: 16px;
}
.controls {
  display: flex;
  gap: 8px;
}
.ctl {
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  border-radius: var(--radius-sm);
  padding: 4px 8px;
  font-size: 13px;
}
</style>
