// ==UserScript==
// @name         BabeChat Markdown Video - Scroll & Loop
// @namespace    local.markdown-video
// @version      1.1.0
// @description  Inline looping video from Markdown URLs or vid:character/outfit/scene aliases.
// @match        https://babechat.ai/*
// @match        https://*.babechat.ai/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      raw.githubusercontent.com
// @downloadURL  https://raw.githubusercontent.com/lither090/unicornscript/main/babechat-markdown-video.user.js
// @updateURL    https://raw.githubusercontent.com/lither090/unicornscript/main/babechat-markdown-video.user.js
// ==/UserScript==

(() => {
  'use strict';
  const MIN_VISIBLE = 0.25;
  const UI = '[data-md-video-ui]';
  const SKIP = `${UI},pre,code,script,style,textarea,input,select,[contenteditable]:not([contenteditable="false"])`;
  const SELECTOR = 'img,a,button,[role="button"],p,div,span,li,blockquote';
  const CATALOG_URL = 'https://raw.githubusercontent.com/lither090/unicornscript/main/babechat-video-catalog.json';
  const LOCAL_KEY = 'mdVideoLocalCatalog';
  const CACHE_KEY = 'mdVideoRemoteCatalog';
  let localCatalog = new Map(), remoteCatalog = new Map(), catalog = new Map();
  let editor = null, requestId = 0, catalogStatus = 'GitHub 목록 로딩 전';
  const mixedSources = new Map();
  const sources = new Map();
  const players = new Map();
  let active = null, manual = null, frame = 0, timer = 0;

  function normalizeKey(value) {
    if (typeof value !== 'string') return null;
    const key = value.trim().replace(/^vid:/i, '');
    return /^[A-Za-z0-9_-]{1,64}(?:\/[A-Za-z0-9_-]{1,64}){1,2}$/.test(key) ? key : null;
  }
  function aliasURL(value) {
    return typeof value === 'string' && /^vid:/i.test(value.trim())
      ? catalog.get(normalizeKey(value)) || null : null;
  }
  function resolveRef(value) { return aliasURL(value) || mediaURL(value); }
  function parseCatalog(value) {
    if (typeof value === 'string') value = JSON.parse(value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('목록은 JSON 객체여야 합니다.');
    const result = new Map();
    for (const [rawKey, rawURL] of Object.entries(value)) {
      const key = normalizeKey(rawKey);
      const url = typeof rawURL === 'string' && /^https:\/\//i.test(rawURL.trim()) ? mediaURL(rawURL.trim()) : null;
      if (!key || !url || !url.startsWith('https://')) throw Error('잘못된 등록: ' + rawKey + ' (2~3단계 ID 및 HTTPS 영상 직접 주소 필요)');
      if (result.has(key)) throw Error('중복 ID: ' + key);
      result.set(key, url);
    }
    return result;
  }
  function readStored(key) {
    try { return parseCatalog(typeof GM_getValue === 'function' ? GM_getValue(key, '{}') : '{}'); }
    catch (e) { console.warn('[BabeChat Video] 저장 목록 오류', e); return new Map(); }
  }
  function refreshCatalog() {
    catalog = new Map([...remoteCatalog, ...localCatalog]);
    queueScan();
    if (editor) editor.status.textContent = catalogStatus + ' · 로컬 ' + localCatalog.size + '개 (로컬 우선)';
  }
  function loadRemoteCatalog() {
    const ticket = ++requestId;
    catalogStatus = 'GitHub 목록 불러오는 중';
    if (editor) editor.status.textContent = catalogStatus;
    function fail(reason) {
      if (ticket !== requestId) return;
      catalogStatus = 'GitHub 목록 오류: ' + reason + ' · 기존 목록 ' + remoteCatalog.size + '개 사용';
      console.warn('[BabeChat Video]', catalogStatus); refreshCatalog();
    }
    function success(body) {
      if (ticket !== requestId) return;
      try { remoteCatalog = parseCatalog(body); }
      catch (e) { fail(e.message); return; }
      try { GM_setValue(CACHE_KEY, JSON.stringify(Object.fromEntries(remoteCatalog))); } catch (_) {}
      catalogStatus = 'GitHub ' + remoteCatalog.size + '개 연결됨'; refreshCatalog();
    }
    const url = CATALOG_URL + '?t=' + Date.now();
    if (typeof GM_xmlhttpRequest === 'function') {
      try {
        GM_xmlhttpRequest({ method: 'GET', url, anonymous: true, timeout: 12000,
          onload: r => r.status >= 200 && r.status < 300 ? success(r.responseText) : fail('HTTP ' + r.status),
          onerror: () => fail('연결 실패'), ontimeout: () => fail('시간 초과'), onabort: () => fail('요청 취소') });
        return;
      } catch (_) {}
    }
    fetch(url, { credentials: 'omit', cache: 'no-store' })
      .then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r.text(); })
      .then(success, e => fail(e.message));
  }
  function parseEditorLines(text) {
    const obj = Object.create(null);
    for (const [i, raw] of text.split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = /^([^=]+?)\s*=\s*(.+)$/.exec(line);
      const key = m && normalizeKey(m[1]);
      if (!key) throw Error((i + 1) + '번째 줄: A/a/001 = https://...mp4 형식으로 입력하세요.');
      if (Object.prototype.hasOwnProperty.call(obj, key)) throw Error('중복 ID: ' + key);
      obj[key] = m[2].trim();
    }
    return parseCatalog(obj);
  }
  function openEditor() {
    if (editor) { editor.input.focus(); return; }
    const overlay = document.createElement('div');
    overlay.setAttribute('data-md-video-ui', '');
    Object.assign(overlay.style, { position: 'fixed', inset: '0', zIndex: '2147483647', padding: '12px',
      display: 'flex', justifyContent: 'center', alignItems: 'center', background: '#000a' });
    const panel = document.createElement('div');
    Object.assign(panel.style, { width: 'min(100%, 640px)', maxHeight: '85vh', overflow: 'auto',
      padding: '16px', background: '#222', color: '#fff', borderRadius: '12px', font: '14px/1.5 sans-serif', boxSizing: 'border-box' });
    const title = document.createElement('strong'); title.textContent = 'BabeChat 영상 주소 등록 / 편집';
    const hint = document.createElement('p');
    hint.textContent = '한 줄에 ID = 영상 주소 하나씩. 캐릭터/의상/상황 또는 캐릭터/상황. 대소문자와 앞자리 0을 구분합니다. 이 목록은 Tampermonkey에 저장되며 공개 GitHub 목록보다 우선합니다.';
    const status = document.createElement('p');
    const input = document.createElement('textarea'); input.rows = 10; input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off'); input.setAttribute('autocomplete', 'off');
    input.placeholder = 'A/a/001 = https://files.catbox.moe/xxxxxx.mp4\nA/002 = https://files.catbox.moe/yyyyyy.mp4';
    input.value = [...localCatalog].map(([key, url]) => key + ' = ' + url).join('\n');
    Object.assign(input.style, { width: '100%', boxSizing: 'border-box', background: '#111', color: '#fff',
      padding: '10px', font: '13px/1.5 monospace', border: '1px solid #888', borderRadius: '6px' });
    const error = document.createElement('p'); error.setAttribute('role', 'status'); error.style.color = '#ffb0a0';
    const actions = document.createElement('div'); Object.assign(actions.style, { display: 'flex', gap: '8px', flexWrap: 'wrap' });
    const close = () => { overlay.remove(); editor = null; };
    const button = (label, fn) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      Object.assign(b.style, { padding: '8px 12px', borderRadius: '6px', cursor: 'pointer', background: '#eee', color: '#111' });
      b.addEventListener('click', fn); actions.append(b);
    };
    button('저장', () => {
      try {
        const next = parseEditorLines(input.value);
        GM_setValue(LOCAL_KEY, JSON.stringify(Object.fromEntries(next)));
        localCatalog = next; close(); refreshCatalog();
      } catch (e) { error.textContent = e.message; }
    });
    button('GitHub 목록 새로고침', loadRemoteCatalog);
    button('닫기', close);
    panel.append(title, hint, status, input, error, actions); overlay.append(panel);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); e.stopPropagation(); });
    overlay.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    editor = { input, status };
    status.textContent = catalogStatus + ' · 로컬 ' + localCatalog.size + '개 (로컬 우선)';
    document.body.append(overlay); input.focus();
  }

  function mediaURL(value, depth = 0) {
    if (!value || depth > 1) return null;
    try {
      const url = new URL(value, location.href);
      if (!/^https?:$/.test(url.protocol)) return null;
      let path = url.pathname;
      try { path = decodeURIComponent(path); } catch (_) {}
      if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(path)) return url.href;
      // Recover direct media URLs from common image-proxy parameters.
      for (const key of ['url', 'src', 'image']) {
        const inner = url.searchParams.get(key);
        if (inner && /^https?:\/\//i.test(inner)) {
          const found = mediaURL(inner, depth + 1);
          if (found) return found;
        }
      }
    } catch (_) {}
    return null;
  }

  function imageURL(img) {
    for (const value of [img.getAttribute('src'), img.getAttribute('data-src'),
      img.getAttribute('data-original'), img.currentSrc]) {
      const url = resolveRef(value);
      if (url) return url;
    }
    return aliasURL(img.getAttribute('alt'));
  }

  function imageWrapper(img) {
    const parent = img.parentElement?.closest('a,button,[role="button"]');
    if (!parent) return null;
    if (parent.matches('a') && resolveRef(parent.getAttribute('href'))) return parent;
    return parent.querySelectorAll('img').length === 1 && !parent.textContent.trim()
      ? parent : null;
  }

  function parseParts(text) {
    if (!text || text.length > 30000 || (!text.includes('![') && !/vid:/i.test(text))) return null;
    const re = /!?\[[^\]\n]*\]\(\s*<?(https?:\/\/[^\s<>()]+|vid:[A-Za-z0-9_\/-]+)>?\s*\)|(?<![A-Za-z0-9_:\/.-])vid:([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,2})(?![A-Za-z0-9_\/-])/gi;
    const parts = [];
    let last = 0;
    for (const match of text.matchAll(re)) {
      const url = match[1] ? resolveRef(match[1]) : aliasURL('vid:' + match[2]);
      if (!url) continue;
      if (match.index > last) parts.push({ text: text.slice(last, match.index) });
      parts.push({ url });
      last = match.index + match[0].length;
    }
    if (!last) return null;
    if (last < text.length) parts.push({ text: text.slice(last) });
    return { key: 'text:' + JSON.stringify(parts), parts };
  }

  function candidate(el) {
    if (el.closest(SKIP)) return null;
    const tag = el.tagName;
    let url = null;
    if (tag === 'IMG') {
      if (imageWrapper(el)) return null;
      url = imageURL(el);
    } else if (el.matches('a,button,[role="button"]')) {
      if (tag === 'A') url = resolveRef(el.getAttribute('href'));
      if (!url) url = aliasURL(el.textContent.trim());
      if (!url && !el.textContent.trim() && el.querySelectorAll('img').length === 1) {
        const img = el.querySelector('img');
        if (imageWrapper(img) === el) url = imageURL(img);
      }
    }
    if (url) return { key: 'url:' + url, parts: [{ url }] };
    if (!el.matches('p,div,span,li,blockquote') || el.childNodes.length !== 1 ||
        el.firstChild.nodeType !== Node.TEXT_NODE) return null;
    return parseParts(el.textContent);
  }

  function eligible(p) {
    return p && p.video.isConnected && !p.failed && p.ratio >= MIN_VISIBLE && !document.hidden;
  }
  function stop(p) {
    if (!p.video.paused) {
      p.ignorePause++;
      p.video.pause();
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; choose(); });
  }
  function updateButton(p) {
    p.button.hidden = !(p.blocked || p.autoMuted) || p.failed;
    p.button.textContent = p.autoMuted ? '🔊 소리 켜고 재생' : '▶ 영상 재생';
  }

  async function start(p, force = false) {
    if (!eligible(p) || active !== p || (!force &&
      (p.pending || p.blocked || p.userPaused || !p.video.paused))) return;
    const ticket = ++p.ticket;
    p.pending = true;
    try {
      await p.video.play();
      if (ticket !== p.ticket) return;
      p.blocked = false;
    } catch (err) {
      if (ticket !== p.ticket || !eligible(p) || active !== p) return;
      if (err.name === 'NotAllowedError' && !p.video.muted) {
        p.autoMuted = true;
        p.video.muted = true;
        try { await p.video.play(); }
        catch (_) { if (ticket === p.ticket) p.blocked = true; }
      } else if (err.name !== 'AbortError') {
        p.blocked = true;
      }
    } finally {
      if (ticket === p.ticket) {
        p.pending = false;
        if (!eligible(p) || active !== p) stop(p);
        updateButton(p);
      }
    }
  }

  function choose() {
    if (!eligible(manual)) manual = null;
    let best = manual, score = Infinity;
    if (!best && !document.hidden) {
      for (const p of players.values()) {
        if (!eligible(p)) continue;
        const r = p.video.getBoundingClientRect();
        const distance = Math.abs((r.top + r.bottom) / 2 - innerHeight / 2);
        if (distance < score) { best = p; score = distance; }
      }
    }
    active = best;
    for (const p of players.values()) if (p !== best) stop(p);
    if (best) void start(best);
  }

  const intersection = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const p = players.get(entry.target);
      if (!p) continue;
      const wasVisible = p.ratio >= MIN_VISIBLE;
      p.ratio = entry.isIntersecting ? entry.intersectionRatio : 0;
      if (p.ratio < MIN_VISIBLE) {
        p.userPaused = false;
        if (manual === p) manual = null;
        stop(p);
      } else if (!wasVisible) {
        p.blocked = false;
      }
    }
    schedule();
  }, { threshold: [0, .1, .25, .5, .75, 1] });

  function createPlayer(url) {
    const box = document.createElement('span');
    box.setAttribute('data-md-video-ui', '');
    Object.assign(box.style, { display: 'block', width: '100%', maxWidth: '720px', margin: '8px auto' });
    const video = document.createElement('video');
    video.controls = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'none';
    video.setAttribute('webkit-playsinline', '');
    Object.assign(video.style, { display: 'block', width: '100%', maxHeight: '70vh',
      aspectRatio: 'auto 16 / 9', objectFit: 'contain', background: '#111', borderRadius: '8px' });
    const button = document.createElement('button');
    button.type = 'button';
    button.hidden = true;
    Object.assign(button.style, { margin: '6px 0', padding: '8px 12px', borderRadius: '6px', cursor: 'pointer' });
    const errorLink = document.createElement('a');
    errorLink.href = url;
    errorLink.target = '_blank';
    errorLink.rel = 'noopener noreferrer';
    errorLink.textContent = '영상 로드 실패 · 원본 영상 열기';
    errorLink.hidden = true;
    box.append(video, button, errorLink);
    const p = { video, button, ratio: 0, ticket: 0, pending: false, blocked: false,
      failed: false, autoMuted: false, userPaused: false, ignorePause: 0 };
    players.set(video, p);
    video.addEventListener('pause', () => {
      if (p.ignorePause) { p.ignorePause--; return; }
      if (active === p && eligible(p)) p.userPaused = true;
    });
    video.addEventListener('play', () => {
      p.userPaused = false;
      if (!eligible(p) || active !== p) stop(p);
    });
    video.addEventListener('volumechange', () => {
      if (!video.muted && p.autoMuted) { p.autoMuted = false; updateButton(p); }
    });
    video.addEventListener('error', () => {
      p.failed = true;
      button.hidden = true;
      errorLink.hidden = false;
      schedule();
    });
    box.addEventListener('pointerdown', () => {
      if (eligible(p)) { manual = p; choose(); }
    });
    // Prevent surrounding chat image click handlers from opening a lightbox.
    box.addEventListener('click', e => e.stopPropagation());
    button.addEventListener('click', () => {
      if (!eligible(p)) return;
      manual = p;
      active = p;
      for (const other of players.values()) if (other !== p) stop(other);
      p.userPaused = false; p.blocked = false; p.autoMuted = false;
      video.muted = false;
      updateButton(p);
      void start(p, true);
    });
    video.src = url;
    return { box, p };
  }

  function install(el, data) {
    const container = document.createElement('span');
    container.setAttribute('data-md-video-ui', '');
    Object.assign(container.style, { display: 'block', width: '100%', whiteSpace: 'pre-wrap' });
    const records = [];
    for (const part of data.parts) {
      if (part.url) {
        const { box, p } = createPlayer(part.url);
        container.append(box);
        records.push(p);
      } else container.append(document.createTextNode(part.text));
    }
    const display = el.style.getPropertyValue('display');
    const priority = el.style.getPropertyPriority('display');
    // Keep React/Vue's original element in the DOM instead of replacing it.
    el.after(container);
    el.style.setProperty('display', 'none', 'important');
    sources.set(el, { key: data.key, container, records, display, priority });
    for (const p of records) intersection.observe(p.video);
  }

  function remove(el, entry) {
    for (const p of entry.records) {
      stop(p);
      intersection.unobserve(p.video);
      players.delete(p.video);
      p.video.removeAttribute('src');
      p.video.load();
      if (active === p) active = null;
      if (manual === p) manual = null;
    }
    entry.container.remove();
    if (el.style.getPropertyValue('display') === 'none' && el.style.getPropertyPriority('display') === 'important') {
      if (entry.display) el.style.setProperty('display', entry.display, entry.priority);
      else el.style.removeProperty('display');
    }
    sources.delete(el);
  }

  function coveredBySource(el) {
    for (let p = el; p; p = p.parentElement) if (sources.has(p)) return true;
    return false;
  }
  // Preserve framework-owned mixed text nodes; show players alongside the token.
  function mixedCandidate(node) {
    const parent = node.parentElement;
    if (!node.isConnected || !parent || !/vid:/i.test(node.data) ||
        parent.closest(SKIP + ',a,button,[role="button"]') || coveredBySource(parent)) return null;
    return parseParts(node.data);
  }
  function installMixed(node, data) {
    const container = document.createElement('span'); container.setAttribute('data-md-video-ui', '');
    Object.assign(container.style, { display: 'block', width: '100%' });
    const records = [];
    for (const part of data.parts) {
      if (!part.url) continue;
      const { box, p } = createPlayer(part.url); container.append(box); records.push(p);
    }
    node.after(container);
    mixedSources.set(node, { key: data.key, container, records });
    for (const p of records) intersection.observe(p.video);
  }
  function removeMixed(node, entry) {
    for (const p of entry.records) {
      stop(p); intersection.unobserve(p.video); players.delete(p.video);
      p.video.removeAttribute('src'); p.video.load();
      if (active === p) active = null;
      if (manual === p) manual = null;
    }
    entry.container.remove(); mixedSources.delete(node);
  }
  function scanMixed() {
    for (const [node, entry] of mixedSources) {
      const data = mixedCandidate(node);
      if (!data || data.key !== entry.key || !entry.container.isConnected ||
          entry.container.parentNode !== node.parentNode) removeMixed(node, entry);
    }
    if (!catalog.size) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: node => !mixedSources.has(node) && /vid:/i.test(node.data)
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    const pending = [];
    while (walker.nextNode()) pending.push(walker.currentNode);
    for (const node of pending) {
      const data = mixedCandidate(node);
      if (data) installMixed(node, data);
    }
  }

  function scan() {
    for (const [el, entry] of sources) {
      const data = el.isConnected ? candidate(el) : null;
      if (!data || data.key !== entry.key || !entry.container.isConnected ||
          entry.container.parentNode !== el.parentNode) remove(el, entry);
      else if (el.style.getPropertyValue('display') !== 'none') el.style.setProperty('display', 'none', 'important');
    }
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (sources.has(el) || !el.isConnected) continue;
      const data = candidate(el);
      if (data && el.parentNode) install(el, data);
    }
    scanMixed();
    schedule();
  }
  function queueScan() {
    if (!timer) timer = setTimeout(() => { timer = 0; scan(); }, 100);
  }
  new MutationObserver(changes => {
    if (changes.some(c => !(c.target.nodeType === Node.ELEMENT_NODE ? c.target : c.target.parentElement)?.closest(UI))) queueScan();
  }).observe(document.body, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['src', 'srcset', 'href', 'alt', 'data-src', 'data-original'] });
  window.addEventListener('scroll', schedule, { capture: true, passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { active = manual = null; for (const p of players.values()) stop(p); }
    else schedule();
  });
  remoteCatalog = readStored(CACHE_KEY);
  localCatalog = readStored(LOCAL_KEY);
  catalog = new Map([...remoteCatalog, ...localCatalog]);
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('영상 주소 등록 / 편집', openEditor);
    GM_registerMenuCommand('GitHub 영상 목록 새로고침', loadRemoteCatalog);
  }
  scan();
  loadRemoteCatalog();
})();
