// ==UserScript==
// @name         BabeChat Markdown Video - Scroll & Loop
// @namespace    local.markdown-video
// @version      1.0.0
// @description  Turn Markdown video links into inline looping players; play only near viewport center.
// @match        https://babechat.ai/*
// @match        https://*.babechat.ai/*
// @run-at       document-idle
// @noframes
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/lither090/unicornscript/main/babechat-markdown-video.user.js
// @updateURL    https://raw.githubusercontent.com/lither090/unicornscript/main/babechat-markdown-video.user.js
// ==/UserScript==

(() => {
  'use strict';
  const MIN_VISIBLE = 0.25;
  const UI = '[data-md-video-ui]';
  const SKIP = `${UI},pre,code,script,style,textarea,input,select,[contenteditable]:not([contenteditable="false"])`;
  const SELECTOR = 'img,a,button,[role="button"],p,div,span,li,blockquote';
  const sources = new Map();
  const players = new Map();
  let active = null, manual = null, frame = 0, timer = 0;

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
      const url = mediaURL(value);
      if (url) return url;
    }
    return null;
  }

  function imageWrapper(img) {
    const parent = img.parentElement?.closest('a,button,[role="button"]');
    if (!parent) return null;
    if (parent.matches('a') && mediaURL(parent.getAttribute('href'))) return parent;
    return parent.querySelectorAll('img').length === 1 && !parent.textContent.trim()
      ? parent : null;
  }

  function candidate(el) {
    if (el.closest(SKIP)) return null;
    const tag = el.tagName;
    let url = null;
    if (tag === 'IMG') {
      if (imageWrapper(el)) return null;
      url = imageURL(el);
    } else if (el.matches('a,button,[role="button"]')) {
      if (tag === 'A') url = mediaURL(el.getAttribute('href'));
      if (!url && !el.textContent.trim() && el.querySelectorAll('img').length === 1) {
        const img = el.querySelector('img');
        if (imageWrapper(img) === el) url = imageURL(img);
      }
    }
    if (url) return { key: `url:${url}`, parts: [{ url }] };
    if (!el.matches('p,div,span,li,blockquote') || el.childNodes.length !== 1 ||
        el.firstChild.nodeType !== Node.TEXT_NODE) return null;
    // Also support literal Markdown left as a text-only message/line.
    const text = el.textContent;
    if (!text.includes('![') || text.length > 30000) return null;
    const re = /!\[[^\]\n]*\]\(\s*<?(https?:\/\/[^\s<>()]+)>?\s*\)/gi;
    const parts = [];
    let last = 0;
    for (const match of text.matchAll(re)) {
      const direct = mediaURL(match[1]);
      if (!direct) continue;
      if (match.index > last) parts.push({ text: text.slice(last, match.index) });
      parts.push({ url: direct });
      last = match.index + match[0].length;
    }
    if (!last) return null;
    if (last < text.length) parts.push({ text: text.slice(last) });
    return { key: `text:${text}`, parts };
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
    schedule();
  }
  function queueScan() {
    if (!timer) timer = setTimeout(() => { timer = 0; scan(); }, 100);
  }
  new MutationObserver(changes => {
    if (changes.some(c => !(c.target.nodeType === Node.ELEMENT_NODE ? c.target : c.target.parentElement)?.closest(UI))) queueScan();
  }).observe(document.body, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['src', 'srcset', 'href', 'data-src', 'data-original'] });
  window.addEventListener('scroll', schedule, { capture: true, passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { active = manual = null; for (const p of players.values()) stop(p); }
    else schedule();
  });
  scan();
})();
