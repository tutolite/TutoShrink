<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import HeaderBar from './components/HeaderBar.vue'

const { t } = useI18n()

// 阶段 2 的探活：确认 preload → ipcRenderer → 主进程整条链路可用
const bridgeOk = ref<boolean | null>(null)
const bridgeError = ref('')

onMounted(async () => {
  try {
    const res = await window.api.probe(['C:\\示例 目录\\测试 视频.mp4'])
    bridgeOk.value = res.ok.length === 1
  } catch (e) {
    bridgeOk.value = false
    bridgeError.value = String(e)
  }
})
</script>

<template>
  <div class="app">
    <HeaderBar />

    <main class="body">
      <h1 class="tagline">{{ t('app.tagline') }}</h1>
      <p class="soon">{{ t('common.soon') }}</p>

      <p class="bridge" :data-ok="bridgeOk">
        <span v-if="bridgeOk === null">…</span>
        <span v-else-if="bridgeOk">IPC ok</span>
        <span v-else>{{ bridgeError }}</span>
      </p>
    </main>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.body {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
}
.tagline {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.6;
  max-width: 34em;
  text-align: center;
}
.soon {
  margin: 0;
  color: var(--text-dim);
}
.bridge {
  margin: 12px 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--text-faint);
}
.bridge[data-ok='false'] {
  color: var(--danger);
}
</style>
