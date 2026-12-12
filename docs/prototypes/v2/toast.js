// Prototype pages and their shared navigation report into the same live region.
(() => {
  let timer;
  window.showBatonToast = (message, tone = 'default', duration) => {
    const panel = document.getElementById('toast');
    if (!panel) return;
    panel.textContent = message;
    panel.dataset.tone = tone;
    panel.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(() => panel.classList.remove('show'), duration ?? Number(panel.dataset.duration ?? 2800));
  };
})();
