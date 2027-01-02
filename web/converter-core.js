/*
 * 流雲方案轉換器的純邏輯：不碰 DOM、不做網路請求。
 * 以 classic script 載入（掛在 globalThis.ConverterCore），Node 測試可直接 import。
 * 這裡的規則必須和 src/lib/custom-scheme.ts、src/lib/zip-read.ts、
 * src/engine/worker.js 的匯入器限制保持一致；改了一邊要同步另一邊。
 */
(function (root) {
  'use strict';

  const LIMITS = Object.freeze({
    maxFiles: 4000,
    maxFileBytes: 24 * 1024 * 1024,
    maxTotalBytes: 96 * 1024 * 1024,
    maxZipBytes: 64 * 1024 * 1024,
    maxPatterns: 256,
    maxPatternLength: 256,
  });

  const isLicense = (name) => /(^|\/)(licen[cs]e|copying|notice)([-._][^/]*)?$/i.test(name);

  /** 與 worker 的 safeRelativePath、zip-read 的 isValidZipPath 取交集：不合格就丟。 */
  function importablePath(name) {
    const s = String(name || '');
    if (!s || s.startsWith('/') || s.includes('\\') || s.includes('\0')) return null;
    if (/^[a-zA-Z]:/.test(s)) return null;
    if (s.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
    return s;
  }

  // ---------- 解析輸入 ----------
  function parseRepoInput(raw) {
    const original = String(raw == null ? '' : raw).trim();
    if (!original) throw new Error('請先貼上 GitHub 倉庫');

    let owner = '';
    let repo = '';
    let ref = '';
    const urlLike = /^https?:\/\//i.test(original) || /^(?:www\.)?github\.com\//i.test(original);

    if (urlLike) {
      let url;
      try {
        url = new URL(/^https?:\/\//i.test(original) ? original : `https://${original}`);
      } catch {
        throw new Error('看不懂這個網址；請用 owner/repo 或 GitHub 倉庫網址');
      }
      if (!/^(?:www\.)?github\.com$/i.test(url.hostname)) {
        throw new Error('只支援 github.com 的倉庫網址');
      }
      let parts;
      try {
        parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      } catch {
        throw new Error('網址含有無效的百分號編碼');
      }
      if (parts.length < 2) throw new Error('網址裡找不到 owner/repo');
      owner = parts[0];
      repo = parts[1];
      const at = repo.lastIndexOf('@');
      if (at >= 0) {
        ref = repo.slice(at + 1);
        repo = repo.slice(0, at);
      }
      if (parts.length > 2) {
        if (parts[2] !== 'tree' || parts.length !== 4) {
          throw new Error('只支援倉庫網址或 /tree/<分支>（不支援子目錄）；分支含斜線請用 owner/repo@分支');
        }
        if (ref) throw new Error('分支只能指定一次');
        ref = parts[3];
      }
    } else {
      let text = original;
      const at = text.lastIndexOf('@');
      if (at >= 0) {
        if (at === 0 || at === text.length - 1) throw new Error('@ 後面要寫分支名稱');
        ref = text.slice(at + 1);
        text = text.slice(0, at);
      }
      const m = text.match(/^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)$/);
      if (!m) throw new Error('看不懂這個格式；請用 owner/repo、owner/repo@分支 或 GitHub 網址');
      owner = m[1];
      repo = m[2];
    }

    repo = repo.replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)) throw new Error(`owner 名稱不合法：${owner}`);
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') {
      throw new Error(`repo 名稱不合法：${repo}`);
    }
    if (ref && (ref.length > 200 || /[\s?#\x00-\x1f\x7f]/.test(ref))) {
      throw new Error(`分支名稱不合法：${ref}`);
    }
    return { owner, repo, ref };
  }

  // ---------- glob（線性 DP，沒有正則回溯）----------
  function compileGlob(pattern) {
    const original = String(pattern == null ? '' : pattern).trim();
    if (!original) throw new Error('recipe 裡有空的檔案 pattern');
    if (original.length > LIMITS.maxPatternLength) {
      throw new Error(`recipe 的 pattern 太長（上限 ${LIMITS.maxPatternLength} 字元）：${original.slice(0, 40)}…`);
    }
    const g = original.replace(/^\.\//, '');
    const tokens = [];
    for (let i = 0; i < g.length;) {
      const ch = g[i];
      if (ch === '*') {
        if (g[i + 1] === '*') {
          let j = i;
          while (g[j] === '*') j += 1;
          if (g[j] === '/') {
            tokens.push({ type: 'globstarDir' });
            i = j + 1;
          } else {
            tokens.push({ type: 'globstar' });
            i = j;
          }
        } else {
          tokens.push({ type: 'star' });
          i += 1;
        }
      } else if (ch === '?') {
        tokens.push({ type: 'qmark' });
        i += 1;
      } else if (ch === '[') {
        let j = i + 1;
        if (j < g.length && (g[j] === '!' || g[j] === '^')) j += 1;
        if (j < g.length && g[j] === ']') j += 1;
        while (j < g.length && g[j] !== ']') j += 1;
        if (j >= g.length) {
          tokens.push({ type: 'char', value: '[' });
          i += 1;
        } else {
          let body = g.slice(i + 1, j);
          let neg = false;
          if (body[0] === '!' || body[0] === '^') {
            neg = true;
            body = body.slice(1);
          }
          tokens.push({ type: 'class', body, neg });
          i = j + 1;
        }
      } else if (ch === '\\' && i + 1 < g.length) {
        tokens.push({ type: 'char', value: g[i + 1] });
        i += 2;
      } else {
        tokens.push({ type: 'char', value: ch });
        i += 1;
      }
    }
    return tokens;
  }

  function classMatches(body, ch) {
    for (let i = 0; i < body.length;) {
      const start = body[i];
      if (i + 2 < body.length && body[i + 1] === '-') {
        const end = body[i + 2];
        if (ch >= start && ch <= end) return true;
        i += 3;
      } else {
        if (ch === start) return true;
        i += 1;
      }
    }
    return false;
  }

  function matchGlobTokens(tokens, name) {
    const n = name.length;
    let dp = new Uint8Array(n + 1);
    dp[0] = 1;

    for (const tok of tokens) {
      const next = new Uint8Array(n + 1);
      if (tok.type === 'char') {
        for (let i = 0; i < n; i += 1) if (dp[i] === 1 && name[i] === tok.value) next[i + 1] = 1;
      } else if (tok.type === 'qmark') {
        for (let i = 0; i < n; i += 1) if (dp[i] === 1 && name[i] !== '/') next[i + 1] = 1;
      } else if (tok.type === 'class') {
        for (let i = 0; i < n; i += 1) {
          if (dp[i] !== 1 || name[i] === '/') continue;
          if (classMatches(tok.body, name[i]) !== tok.neg) next[i + 1] = 1;
        }
      } else if (tok.type === 'star') {
        for (let i = 0; i <= n; i += 1) {
          if (dp[i] === 1) next[i] = 1;
          if (i > 0 && next[i - 1] === 1 && name[i - 1] !== '/') next[i] = 1;
        }
      } else if (tok.type === 'globstar') {
        for (let i = 0; i <= n; i += 1) {
          if (dp[i] === 1) next[i] = 1;
          if (i > 0 && next[i - 1] === 1) next[i] = 1;
        }
      } else if (tok.type === 'globstarDir') {
        // `**/` 代表零個或多個完整目錄；不能只吃半個目錄名稱。
        next.set(dp);
        for (let k = 0; k <= n; k += 1) {
          if (dp[k] !== 1) continue;
          for (let j = k + 1; j <= n; j += 1) if (name[j - 1] === '/') next[j] = 1;
        }
      }
      dp = next;
    }
    return dp[n] === 1;
  }

  function globMatches(pattern, name) {
    return matchGlobTokens(compileGlob(pattern), String(name));
  }

  // ---------- recipe.yaml / Plum 配方 ----------
  function stripComment(line) {
    let quote = '';
    let out = '';
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote) {
        out += ch;
        if (quote === '"' && ch === '\\' && i + 1 < line.length) {
          out += line[i + 1];
          i += 1;
        } else if (ch === quote) {
          if (quote === "'" && line[i + 1] === "'") {
            out += line[i + 1];
            i += 1;
          } else {
            quote = '';
          }
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
      } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        break;
      } else {
        out += ch;
      }
    }
    return out;
  }

  function unquote(value) {
    const t = value.trim();
    if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
      try { return JSON.parse(t); } catch { return t.slice(1, -1); }
    }
    if (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") {
      return t.slice(1, -1).replace(/''/g, "'");
    }
    return t;
  }

  function splitFlowItems(text) {
    const items = [];
    let quote = '';
    let current = '';
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        current += ch;
        if (ch === '\\' && quote === '"' && i + 1 < text.length) {
          current += text[i + 1];
          i += 1;
        } else if (ch === quote) {
          quote = '';
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
      } else if (ch === ',') {
        items.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    items.push(current);
    return items.map(unquote).map((s) => s.trim()).filter(Boolean);
  }

  function flowBracketBalance(text) {
    let quote = '';
    let depth = 0;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\' && quote === '"') i += 1;
        else if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '[') {
        depth += 1;
      } else if (ch === ']') {
        depth -= 1;
      }
    }
    return depth;
  }

  /**
   * 只讀頂層 `install_files:`。支援 block scalar（|、>）、縮排清單（- item）
   * 與跨行的 flow list（[a, b]）。`provides` 不是 Plum recipe 的欄位，忽略。
   */
  function parseRecipe(text) {
    const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/);
    const patterns = [];
    let i = 0;
    while (i < lines.length) {
      const key = lines[i].match(/^install_files\s*:\s*(.*)$/);
      if (!key) {
        i += 1;
        continue;
      }
      const inline = stripComment(key[1]).trim();
      i += 1;

      if (inline.startsWith('[')) {
        let buf = inline;
        while (flowBracketBalance(buf) > 0 && i < lines.length) {
          buf += '\n' + stripComment(lines[i]);
          i += 1;
        }
        const close = buf.lastIndexOf(']');
        if (close < 0) throw new Error('recipe 的 install_files 清單沒有關閉的 ]');
        for (const item of splitFlowItems(buf.slice(1, close))) patterns.push(item);
        continue;
      }

      if (inline && !/^[|>][+-]?\d*$/.test(inline)) {
        const one = unquote(inline);
        if (one) patterns.push(one);
        continue;
      }

      // 空值、block scalar、或 `- item` 清單：收下後續所有縮排行。
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
          i += 1;
          continue;
        }
        if (!/^\s/.test(line)) break;
        let t = stripComment(line).trim();
        i += 1;
        if (!t) continue;
        if (t.startsWith('- ') || t === '-') t = t.slice(1).trim();
        if (t) patterns.push(unquote(t));
      }
    }
    return [...new Set(patterns)];
  }

  // ---------- 挑檔案 ----------
  // 沒有 recipe 時的保守過濾：只收 Rime 會讀的資料檔。
  function heuristicInclude(name) {
    if (/(^|\/)(\.git|\.github|\.vscode|build|node_modules|dist|screenshots?|assets?)\//i.test(name)) return false;
    if (/\.(bin|gram|ocd2|userdb|zip|7z|tar|gz|png|jpe?g|gif|webp|svg|ico|mp4|mov|webm|ttf|otf|woff2?|wasm|pdf|exe|dll|so|dylib|lock)$/i.test(name)) return false;
    if (/(^|\/)(package(-lock)?\.json|tsconfig.*\.json|\.eslintrc.*|\.prettierrc.*|\.gitignore|\.gitattributes)$/i.test(name)) return false;
    if (/(^|\/)[^/]+\.recipe\.ya?ml$/i.test(name)) return false;
    if (/\.(schema\.yaml|dict\.yaml|yaml|yml|txt|lua|json)$/i.test(name)) return true;
    if (/^opencc\//i.test(name)) return true;
    return false;
  }

  /**
   * 依 recipe（或保守過濾）挑檔：清單說要打包的檔案全部收下，不改名、不剔除
   * （原本的 zip 有什麼，這裡就有什麼）；授權檔也一併附上。只略過會讓 zip
   * 路徑穿越的不安全路徑（例如 ../、絕對路徑或反斜線）——那不是可以匯入的路徑；
   * 中文、空格等正常檔名照收。
   * 同名檔案該不該覆蓋，由擴充的匯入器在匯入時詢問使用者。
   */
  function selectFiles(listing, patterns) {
    const items = Array.isArray(listing) ? listing : [];
    if (patterns.length > LIMITS.maxPatterns) {
      throw new Error(`recipe 的 pattern 太多（${patterns.length} 個，上限 ${LIMITS.maxPatterns}）`);
    }
    const matchers = patterns.map(compileGlob);
    const usedRecipe = matchers.length > 0;
    const excluded = { unsafe: [] };
    const files = [];
    const seen = new Set();

    for (const item of items) {
      const name = String(item && item.name ? item.name : '');
      if (!name) continue;
      const matched = usedRecipe
        ? matchers.some((tokens) => matchGlobTokens(tokens, name))
        : heuristicInclude(name);
      if (!matched && !isLicense(name)) continue;

      if (importablePath(name) === null) {
        excluded.unsafe.push(name);
        continue;
      }
      if (seen.has(name)) continue;
      seen.add(name);
      files.push({ name, size: Number(item.size) || 0 });
    }

    if (files.length > LIMITS.maxFiles) {
      throw new Error(`檔案太多（${files.length} 個，匯入上限 ${LIMITS.maxFiles} 個）`);
    }
    let totalBytes = 0;
    for (const file of files) {
      if (file.size > LIMITS.maxFileBytes) {
        throw new Error(`檔案太大：${file.name}（${file.size} bytes，單檔上限 ${LIMITS.maxFileBytes} bytes）`);
      }
      totalBytes += file.size;
    }
    if (totalBytes > LIMITS.maxTotalBytes) {
      throw new Error(`檔案總量太大（${totalBytes} bytes，匯入上限 ${LIMITS.maxTotalBytes} bytes）`);
    }

    return { files, usedRecipe, excluded, totalBytes };
  }

  // ---------- CRC32 / ZIP ----------
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      return null;
    }
  }

  function dosDateTime(date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
  }

  /** 經典 ZIP（無 ZIP64）。超過 ZIP32 的容量或 entry 數就明確拒絕，不寫壞檔。 */
  async function buildZip(entries) {
    if (entries.length > 0xffff) throw new Error(`ZIP entry 太多（${entries.length}，上限 65535）`);
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const { time, day } = dosDateTime(new Date());

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      if (nameBytes.length > 0xffff) throw new Error(`檔名太長：${entry.name}`);
      const data = entry.data;
      if (data.length > 0xffffffff) throw new Error(`檔案太大（ZIP32 上限 4 GB）：${entry.name}`);
      let comp = await deflateRaw(data);
      let method = 8;
      if (!comp || comp.length >= data.length) { comp = data; method = 0; }
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint16(8, method, true);
      local.setUint16(10, time, true);
      local.setUint16(12, day, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, comp.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), nameBytes, comp);

      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(10, method, true);
      cd.setUint16(12, time, true);
      cd.setUint16(14, day, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, comp.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, nameBytes.length, true);
      cd.setUint16(30, 0, true);
      cd.setUint16(32, 0, true);
      cd.setUint16(34, 0, true);
      cd.setUint16(36, 0, true);
      cd.setUint32(38, 0o100644 * 0x10000, true); // external attrs: regular file 0644
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), nameBytes);

      offset += 30 + nameBytes.length + comp.length;
      if (offset > 0xffffffff) throw new Error('ZIP 太大（ZIP32 上限 4 GB）');
    }

    const centralSize = central.reduce((n, c) => n + c.length, 0);
    if (centralSize > 0xffffffff) throw new Error('ZIP 中央目錄太大（ZIP32 上限 4 GB）');
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);

    const blob = new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
    if (blob.size > LIMITS.maxZipBytes) {
      throw new Error(`zip 太大（${(blob.size / 1048576).toFixed(1)} MB，匯入上限 ${LIMITS.maxZipBytes / 1048576} MB）`);
    }
    return blob;
  }

  root.ConverterCore = Object.freeze({
    LIMITS,
    isLicense,
    importablePath,
    parseRepoInput,
    compileGlob,
    matchGlobTokens,
    globMatches,
    parseRecipe,
    heuristicInclude,
    selectFiles,
    crc32,
    buildZip,
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
