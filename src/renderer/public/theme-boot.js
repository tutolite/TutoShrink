/**
 * 在 Vue 挂载前同步执行：读取持久化的主题偏好，立刻给 <html> 打上 data-theme，
 * 否则深色模式的用户每次启动都会看到一闪而过的白屏。
 *
 * 这段必须是普通脚本（不是 module），保证阻塞解析、先于样式生效。
 * CSP 用 script-src 'self'，所以不能写成内联。
 */
;(function () {
  try {
    var mode = localStorage.getItem('ts.theme') || 'system'
    var dark =
      mode === 'dark' ||
      (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.dataset.themeMode = mode
  } catch (e) {
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.themeMode = 'system'
  }
})()
