/* 流雲官網共用：繁體中文／简体中文／English。
 *
 * 靜態文案在第一次繪製前用字典翻譯；動態加入的文案由 MutationObserver 補上。
 * 選了語言之後記在 localStorage，也可以用 ?lang=zh-Hant|zh-Hans|en 指定。
 */
(() => {
  'use strict';

  const SUPPORTED = ['zh-Hant', 'zh-Hans', 'en'];
  const DEFAULT_LANG = 'zh-Hant';
  const STORAGE_KEY = 'liuyun-lang';
  const root = document.documentElement;
  const data = window.LIUYUN_I18N_DATA || {};
  const english = data.en || {};
  const hans = data.hans || { phrases: {}, chars: {} };
  const attrNames = ['aria-label', 'alt', 'title', 'placeholder'];

  function normalise(value) {
    return String(value).replace(/\s+/g, ' ').trim();
  }

  function readLanguage() {
    let fromQuery = null;
    try {
      fromQuery = new URLSearchParams(location.search).get('lang');
    } catch (error) {
      /* 某些 file:// 環境可能不支援 URLSearchParams；後面的預設值仍可用。 */
    }
    if (SUPPORTED.includes(fromQuery)) {
      // ?lang=... 是分享連結；記住它，之後按站內連結（冇 query）都會沿用同一語言。
      try {
        if (fromQuery === DEFAULT_LANG) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, fromQuery);
      } catch (error) {
        /* 無法儲存時，仍用 query 指定的語言。 */
      }
      return fromQuery;
    }
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (SUPPORTED.includes(saved)) return saved;
    } catch (error) {
      /* 無痕模式或封鎖 storage 時，用頁面本身的語言。 */
    }
    return DEFAULT_LANG;
  }

  const lang = readLanguage();

  const escapeRegExp = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const englishTemplates = Object.entries(english)
    .filter(([key]) => /\{\d+\}/.test(key))
    .map(([key, value]) => ({
      re: new RegExp('^' + key.split(/\{\d+\}/).map(escapeRegExp).join('(.+?)') + '$', 'su'),
      order: [...key.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])),
      value,
    }));

  function englishFor(source) {
    if (Object.prototype.hasOwnProperty.call(english, source)) return english[source];
    for (const { re, order, value } of englishTemplates) {
      const match = re.exec(source);
      if (!match) continue;
      const args = {};
      order.forEach((index, i) => {
        const captured = match[i + 1];
        args[index] = Object.prototype.hasOwnProperty.call(english, captured) ? english[captured] : captured;
      });
      return value.replace(/\{(\d+)\}/g, (whole, index) => args[index] ?? whole);
    }
    return null;
  }

  function simplifiedFor(source) {
    if (Object.prototype.hasOwnProperty.call(hans.phrases || {}, source)) return hans.phrases[source];
    let out = '';
    for (const ch of source) out += (hans.chars || {})[ch] || ch;
    return out;
  }

  function translateCore(source) {
    if (!source || lang === 'zh-Hant' || !/\p{Script=Han}/u.test(source)) return source;
    if (lang === 'en') return englishFor(source) || source;
    return simplifiedFor(source);
  }

  function trimBounds(value) {
    let start = 0;
    let end = value.length;
    while (start < end && /\s/.test(value[start])) start++;
    while (end > start && /\s/.test(value[end - 1])) end--;
    return [start, end];
  }

  // 給 theme.js 等動態文案用；保留原文的頭尾空白。
  function t(value) {
    if (typeof value !== 'string') return value;
    const source = normalise(value);
    const translated = translateCore(source);
    if (translated === source) return value;
    const [start, end] = trimBounds(value);
    return value.slice(0, start) + translated + value.slice(end);
  }

  function translateTextNode(node) {
    if (!node || node.nodeType !== 3) return;
    const value = node.nodeValue;
    if (!value || !/\S/.test(value)) return;
    const source = normalise(value);
    const translated = translateCore(source);
    if (translated === source) return;
    const [start, end] = trimBounds(value);
    const next = value.slice(0, start) + translated + value.slice(end);
    if (next !== value) node.nodeValue = next;
  }

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'SVG', 'PATH']);
  const SKIP_ATTR = 'translate';

  function translateElement(element) {
    if (!element || element.nodeType !== 1) return;
    if (element.closest('[translate="no"]')) return;
    for (const name of attrNames) {
      const value = element.getAttribute(name);
      if (!value || !/[\p{Script=Han}]/u.test(value)) continue;
      const next = t(value);
      if (next !== value) element.setAttribute(name, next);
    }
    if (element.matches('meta[content]')) {
      const value = element.getAttribute('content');
      if (value && /[\p{Script=Han}]/u.test(value)) {
        const next = t(value);
        if (next !== value) element.setAttribute('content', next);
      }
    }
    for (const child of element.childNodes) {
      if (child.nodeType === 3) translateTextNode(child);
      else if (child.nodeType === 1 && !SKIP_TAGS.has(child.tagName)) translateElement(child);
    }
  }

  function setLanguage(choice) {
    if (!SUPPORTED.includes(choice)) return;
    try {
      if (choice === DEFAULT_LANG) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, choice);
    } catch (error) {
      /* 照樣切換這一頁。 */
    }
    try {
      const url = new URL(location.href);
      if (choice === DEFAULT_LANG) url.searchParams.delete('lang');
      else url.searchParams.set('lang', choice);
      location.assign(url.href);
    } catch (error) {
      location.reload();
    }
  }

  function setPressedState() {
    for (const button of document.querySelectorAll('[data-lang-choice]')) {
      button.setAttribute('aria-pressed', button.dataset.langChoice === lang ? 'true' : 'false');
    }
  }

  function bindChoices(scope) {
    for (const button of scope.querySelectorAll('[data-lang-choice]')) {
      button.addEventListener('click', () => {
        if (button.dataset.langChoice === lang) {
          const picker = button.closest('.lang-picker');
          if (picker) picker.open = false;
          return;
        }
        setLanguage(button.dataset.langChoice);
      });
    }
  }

  function languageButton(choice, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.langChoice = choice;
    button.lang = choice;
    button.setAttribute('translate', 'no');
    button.textContent = label;
    return button;
  }

  function languageMenu() {
    const group = document.createElement('div');
    group.className = 'theme-panel lang-panel';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '語言');
    const head = document.createElement('p');
    head.className = 'theme-head';
    head.textContent = '語言';
    group.append(head);
    group.append(languageButton('zh-Hant', '繁體中文'));
    group.append(languageButton('zh-Hans', '简体中文'));
    group.append(languageButton('en', 'English'));
    return group;
  }

  function addLanguageUI() {
    const actions = document.querySelector('.head-actions');
    if (actions && !actions.querySelector('.lang-picker')) {
      const picker = document.createElement('details');
      picker.className = 'lang-picker';
      picker.id = 'lang-picker';
      const summary = document.createElement('summary');
      summary.className = 'theme-btn';
      summary.setAttribute('aria-label', '語言');
      summary.innerHTML =
        '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">' +
        '<circle cx="9" cy="9" r="6.25" stroke="currentColor" stroke-width="1.5"/>' +
        '<path d="M2.9 9h12.2M9 2.75c3.5 3.9 3.5 8.6 0 12.5M9 2.75c-3.5 3.9-3.5 8.6 0 12.5" stroke="currentColor" stroke-width="1.2"/>' +
        '</svg><span class="sr-only">語言</span>';
      picker.append(summary, languageMenu());
      const anchor = actions.querySelector('.theme-picker');
      actions.insertBefore(picker, anchor || actions.firstChild);
    }

    const mobileNav = document.querySelector('#mobile-menu nav');
    if (mobileNav && !mobileNav.querySelector('.mobile-lang')) {
      const group = document.createElement('div');
      group.className = 'mobile-lang';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', '語言');
      for (const [choice, label] of [
        ['zh-Hant', '繁體中文'],
        ['zh-Hans', '简体中文'],
        ['en', 'English'],
      ]) group.append(languageButton(choice, label));
      mobileNav.append(group);
    }

    setPressedState();
    bindChoices(document);
  }

  // 第一次翻譯：DOM 已經 parse 好先執行（script 在 body 最後）。
  root.lang = lang;
  root.setAttribute('data-lang', lang);
  addLanguageUI();
  for (const child of root.childNodes) {
    if (child.nodeType === 1 && !SKIP_TAGS.has(child.tagName)) translateElement(child);
  }

  // 轉換器／主題選單會用 JS 再改 DOM，稍後加入的文字都要跟住語言。
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') translateTextNode(mutation.target);
      for (const node of mutation.addedNodes) {
        if (node.nodeType === 3) translateTextNode(node);
        else if (node.nodeType === 1) translateElement(node);
      }
    }
  }).observe(root, { childList: true, subtree: true, characterData: true });

  document.addEventListener('click', (event) => {
    for (const picker of document.querySelectorAll('.lang-picker[open]')) {
      if (!picker.contains(event.target)) picker.open = false;
    }
  });

  window.LiuYunI18n = { lang, t, setLanguage };
})();
