// Loaded before the renderer so the window background and native controls start in its color scheme.
;(function () {
  var saved
  try { saved = localStorage.getItem('nt:app-color-scheme') } catch (_) {}
  var pinned = saved === 'light' || saved === 'dark'
  var scheme = pinned ? saved : 'light dark'
  var prefersDark = typeof matchMedia !== 'function' || matchMedia('(prefers-color-scheme: dark)').matches
  var root = document.documentElement
  root.dataset.theme = pinned ? saved : prefersDark ? 'dark' : 'light'
  root.style.colorScheme = scheme
  document.querySelector('meta[name="color-scheme"]').content = scheme
})()
