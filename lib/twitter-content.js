(function watchTwitter() {
  const index = new Map();
  let previous, timer, revision = 0;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  async function sendUpdate(message) {
    try {
      // Reloading the extension can make sendMessage throw before it returns a Promise.
      await chrome.runtime.sendMessage(message);
    } catch (error) {
      if (/extension context invalidated/i.test(error?.message || '') || !globalThis.chrome?.runtime?.id) {
        lifecycle.abort();
        observer.disconnect();
        clearTimeout(timer);
        index.clear();
      } else if (message.revision === revision) {
        previous = undefined;
      }
    }
  }
  document.addEventListener('downlink-x-video', event => {
    try {
      if (typeof event.detail !== 'string' || event.detail.length > 210000) return;
      const { id, urls, poster } = JSON.parse(event.detail);
      if (typeof id !== 'string' || !/^\d{1,22}$/.test(id) || !Array.isArray(urls)) return;
      const data = { id, urls: urls.slice(0, 24).filter(url =>
        typeof url === 'string' && url.length <= 8192 && url.startsWith('https://video.twimg.com/')) };
      if (!data.urls.length) return;
      const keys = [id];
      if (typeof poster === 'string' && poster.length <= 2048 && poster.startsWith('https://pbs.twimg.com/')) keys.push(poster);
      for (const key of keys) {
        index.set(key, data);
        if (index.size > 300) index.delete(index.keys().next().value);
      }
      schedule();
    } catch {}
  }, { signal });
  // Direct visits may hydrate the thread without a TweetDetail request.
  // Read only CDN candidates from inline text, never execute page scripts.
  document.addEventListener('DOMContentLoaded', () => {
    const groups = new Map();
    for (const script of document.querySelectorAll('script:not([src])')) {
      const raw = script.textContent;
      if (!raw.includes('video.twimg.com')) continue;
      const text = raw.replace(/\\+(?:u002[fF]|\/)/g, '/').replace(/\\+u0026/g, '&').replace(/\\+u003[dD]/g, '=');
      const pattern = /https:\/\/video\.twimg\.com\/(?:ext_tw_video|amplify_video)\/(\d{1,22})\/(?:(?:pu|pr)\/)?vid\/(?:avc1\/)?\d+x\d+\/[\w-]+\.mp4(?:\?[^"'\\\s<>]*)?/g;
      for (const [url, id] of text.matchAll(pattern)) {
        if (url.length > 8192 || (!groups.has(id) && groups.size >= 150)) continue;
        if (!groups.has(id)) groups.set(id, new Set(index.get(id)?.urls || []));
        const urls = groups.get(id);
        if (urls.size < 24) urls.add(url);
      }
    }
    for (const [id, urls] of groups) {
      index.set(id, { id, urls: [...urls] });
      if (index.size > 300) index.delete(index.keys().next().value);
    }
    schedule();
  }, { once: true, signal });
  function update(force = false, newDocument = false) {
    if (signal.aborted) return;
    let current, best = 0;
    for (const video of document.querySelectorAll('video')) {
      const r = video.getBoundingClientRect();
      const area = Math.max(0, Math.min(innerWidth, r.right) - Math.max(0, r.left)) *
        Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top));
      const score = area && area + (video.paused ? 0 : innerWidth * innerHeight);
      if (score > best) { current = video; best = score; }
    }
    const article = current?.closest('article');
    const status = article?.querySelector('time')?.closest('a')?.pathname ||
      article?.querySelector('a[href*="/status/"]')?.pathname || location.pathname;
    const author = status.match(/^\/([\w]+)\/status\//)?.[1];
    // X also renders translated posts without time or tweetText markers.
    const body = article?.querySelector('[data-testid="tweetText"]') ||
      article?.querySelector('div[dir="auto"]:not(a *, button *, [role="button"] *)');
    const text = body?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 70);
    const videos = [];
    for (const video of article ? article.querySelectorAll('video') : current ? [current] : []) {
      const poster = video.poster.split('?')[0];
      const key = (poster || video.currentSrc).match(/\/(?:ext_tw_video|amplify_video)(?:_thumb)?\/(\d+)\//)?.[1];
      const data = index.get(key) || index.get(poster);
      const id = data?.id || key;
      if (id) {
        const name = [author, text || id].filter(Boolean).join(' - ').slice(0, 76);
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
        videos.push({ id, duration, urls: data?.urls, title: name + ' - ' + (videos.length + 1) });
      }
    }
    const unidentified = !!current && !videos.length;
    const state = JSON.stringify([location.href, videos, unidentified]);
    if (!force && previous === state) return;
    previous = state;
    void sendUpdate({ type: 'MEDIA_PLAYER_UPDATE', adapter: 'twitter', newDocument,
      revision: ++revision, videos, unidentified, pageUrl: location.href });
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(update, 100);
  }
  for (const name of ['scroll', 'playing', 'loadedmetadata', 'durationchange', 'pageshow', 'popstate', 'resize']) {
    window.addEventListener(name, schedule, { capture: true, signal });
  }
  window.navigation?.addEventListener('currententrychange', schedule, { signal });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'SYNC_MEDIA_PLAYER') return;
    update(true);
    respond({ ok: true });
  });
  const observer = new MutationObserver(schedule);
  observer.observe(document, {
    subtree: true, attributes: true, attributeFilter: ['poster'],
  });
  update(true, true);
})();
