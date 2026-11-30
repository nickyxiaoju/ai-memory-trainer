/* Loaded in <head>: restoring the palette doesn't wait for CSS or app startup. */
const UI = (() => {
  const root = document.documentElement;
  const key = 'memtrainer_theme';
  let theme = 'light';
  try { if (localStorage.getItem(key) === 'dark') theme = 'dark'; } catch { /* Private storage may be unavailable. */ }
  root.dataset.theme = theme;

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 700px)');
  const editable = 'input, textarea, select, [contenteditable="true"]';
  const running = new Map();
  let bound = false;
  let heroSeen = false;

  function cancel(el) {
    const animation = running.get(el);
    if (animation) { animation.cancel(); running.delete(el); }
  }
  function animate(el, frames, duration, delay = 0) {
    if (!el) return;
    cancel(el);
    if (reduce.matches || !el.animate || el.matches(editable) || el.querySelector(editable)) return;
    const a = el.animate(frames, { duration, delay, fill: 'backwards', easing: 'cubic-bezier(.2,.8,.2,1)' });
    running.set(el, a);
    const forget = () => { if (running.get(el) === a) running.delete(el); };
    a.onfinish = forget;
    a.oncancel = forget;
  }
  function rise(el, pixels, duration, delay = 0) {
    animate(el, [{ opacity: .25, transform: `translateY(${pixels}px)` }, { opacity: 1, transform: 'none' }], duration, delay);
  }
  function enter(el) {
    if (!el) return;
    if (el.id === 'screen-workbench') {
      if (!heroSeen) {
        heroSeen = true;
        rise(el.querySelector('.hero-title'), 16, 420);
        rise(el.querySelector('.cycle-art'), 16, 420, 60);
      }
      return;
    }
    // Animate an independent heading, not an input, its screen or its form.
    rise(el.querySelector('h1'), 8, 180);
  }
  function panelOpen(dialog) {
    if (!dialog) return;
    dialog.toggleAttribute('data-slide', !dialog.querySelector(editable));
    if (!dialog.hasAttribute('data-slide')) {
      const heading = dialog.querySelector('h2,h3');
      const from = narrow.matches ? 'translateY(20px)' : 'translateX(16px)';
      animate(heading, [{ opacity: .4, transform: from }, { opacity: 1, transform: 'none' }], 240);
    }
  }
  function panelClose(dialog) {
    if (dialog) cancel(dialog.querySelector('h2,h3'));
    // Native close() is immediate; CSS owns the noninteractive visual exit.
  }
  function pass(icon) {
    animate(icon, [{ transform: 'scale(.8)' }, { transform: 'scale(1.08)', offset: .62 }, { transform: 'scale(1)' }], 260);
  }
  function reveal(el) { animate(el, [{ opacity: .2 }, { opacity: 1 }], 160); }
  function syncToggle() {
    const dark = root.dataset.theme === 'dark';
    const button = document.getElementById('themeToggle');
    const label = document.getElementById('themeLabel');
    const action = '切换到' + (dark ? '浅色' : '深色') + '主题';
    if (label) label.textContent = action;
    if (button) {
      button.setAttribute('aria-label', action);
      button.title = action;
    }
  }
  function init() {
    if (bound) return;
    bound = true;
    syncToggle();
    document.getElementById('themeToggle')?.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(key, root.dataset.theme); } catch { /* Session-only when persistence is denied. */ }
      syncToggle();
    });
    reduce.addEventListener('change', () => {
      if (reduce.matches) for (const el of running.keys()) cancel(el);
    });
    enter(document.querySelector('.screen.on:not([hidden])'));
  }
  return { init, enter, panelOpen, panelClose, pass, reveal };
})();
