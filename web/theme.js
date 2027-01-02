/* 流雲官網共用：主題選單、記住選擇、跨分頁同步。 */
(() => {
  'use strict';

  const KEY = 'liuyun-theme';
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const pickers = Array.from(document.querySelectorAll('.theme-picker'));
  const choices = Array.from(document.querySelectorAll('[data-theme-value]'));
  const meta = document.querySelector('meta[name="theme-color"]');
  const labels = { system: '跟隨系統', light: '淺色', dark: '深色' };
  const translate = (value) => (
    window.LiuYunI18n && typeof window.LiuYunI18n.t === 'function'
      ? window.LiuYunI18n.t(value)
      : value
  );

  function readSaved() {
    try {
      const value = localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch (error) {
      return null;
    }
  }

  function apply(theme) {
    if (theme) root.setAttribute('data-theme', theme);
    else root.removeAttribute('data-theme');

    const current = theme || 'system';
    for (const choice of choices) {
      choice.setAttribute('aria-pressed', choice.dataset.themeValue === current ? 'true' : 'false');
    }
    for (const picker of pickers) {
      const summary = picker.querySelector('summary');
      if (summary) summary.setAttribute('aria-label', translate('色彩主題：' + labels[current]));
    }
    if (meta) {
      const dark = theme === 'dark' || (!theme && media.matches);
      meta.setAttribute('content', dark ? '#0d1724' : '#f3f7fb');
    }
  }

  function save(theme) {
    try {
      if (theme) localStorage.setItem(KEY, theme);
      else localStorage.removeItem(KEY);
    } catch (error) {
      /* 無痕模式或封鎖 storage 時，仍可切換這一頁。 */
    }
    apply(theme);
  }

  for (const choice of choices) {
    choice.addEventListener('click', () => {
      const value = choice.dataset.themeValue;
      save(value === 'system' ? null : value);
      const picker = choice.closest('.theme-picker');
      if (picker) {
        picker.open = false;
        const summary = picker.querySelector('summary');
        if (summary) summary.focus();
      }
    });
  }

  for (const picker of pickers) {
    picker.addEventListener('click', (event) => {
      if (event.target === picker) picker.open = false;
    });
  }

  document.addEventListener('click', (event) => {
    for (const picker of pickers) {
      if (picker.open && !picker.contains(event.target)) picker.open = false;
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const picker of pickers) {
      if (!picker.open) continue;
      picker.open = false;
      const summary = picker.querySelector('summary');
      if (summary) summary.focus();
      event.preventDefault();
    }
  });

  media.addEventListener('change', () => apply(readSaved()));
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) apply(readSaved());
  });

  apply(readSaved());
})();
