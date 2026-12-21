// Instagram supplies subsequent Reels through its feed responses. Pass only
// post metadata and the best playback URLs for restoring evicted tracks.
(() => {
  function inspect(data) {
    if (!data || typeof data !== 'object') return;
    const code = data.code || data.shortcode;
    const manifest = data.video_dash_manifest || data.dash_info?.video_dash_manifest;
    if (typeof code === 'string' && (manifest || data.video_versions || data.video_url)) {
      const files = [];
      const best = {};
      function add(url, kind = 'video', quality = 0) {
        try {
          const target = new URL(url.replace(/&amp;/g, '&'));
          if (/(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i.test(target.hostname)) {
            files.push(target.pathname.split('/').pop());
            if (!kind) {
              const encoded = target.searchParams.get('efg');
              const tag = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/'))).vencode_tag;
              kind = /_audio(?:_|$)/i.test(tag) ? 'audio' : 'video';
              quality = Number(tag.match(/_(\d+)p(?:_|$)/)?.[1]) || 0;
            }
            if (kind && (!best[kind] || quality > best[kind].quality)) best[kind] = { url: target.href, quality };
          }
        } catch {}
      }
      if (typeof manifest === 'string') {
        const xml = new DOMParser().parseFromString(manifest, 'application/xml');
        for (const base of xml.getElementsByTagName('BaseURL')) {
          const rep = base.closest('Representation');
          const group = base.closest('AdaptationSet');
          const audio = [rep, group].some(node => node && (
            node.getAttribute('contentType') === 'audio' ||
            node.getAttribute('mimeType')?.startsWith('audio/') ||
            /^(mp4a|opus)/i.test(node.getAttribute('codecs') || '') ||
            node.hasAttribute('audioSamplingRate')
          ));
          add(base.textContent.trim(), audio ? 'audio' : 'video', Number(rep?.getAttribute('bandwidth')) || 0);
        }
        if (!files.length) {
          for (const match of manifest.matchAll(/<BaseURL[^>]*>([^<]+)/g)) add(match[1], null);
        }
      }
      if (Array.isArray(data.video_versions)) data.video_versions.forEach(version => add(version?.url));
      if (data.video_url) add(data.video_url);
      if (files.length) document.dispatchEvent(new CustomEvent('downlink-ig-tracks', {
        detail: JSON.stringify({
          code, files: [...new Set(files)], video: best.video?.url, audio: best.audio?.url,
          username: data.user?.username || data.owner?.username,
          caption: (data.caption?.text || data.edge_media_to_caption?.edges?.[0]?.node?.text || '').slice(0, 160),
        }),
      }));
    }
    for (const child of Object.values(data)) inspect(child);
  }

  function parse(text) {
    if (!/video_dash_manifest|video_versions|video_url/.test(text)) return;
    for (const line of text.split('\n')) {
      try { inspect(JSON.parse(line.replace(/^for \(;;\);/, ''))); } catch {}
    }
  }
  function isFeed(url) {
    try {
      const target = new URL(url, location.href);
      return target.origin === location.origin && /^\/(?:api\/)?(?:graphql|v1\/(?:clips|feed|media))\//.test(target.pathname + '/');
    } catch { return false; }
  }
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      if (!isFeed(this.responseURL)) return;
      if (this.responseType === 'json') inspect(this.response);
      else if (!this.responseType || this.responseType === 'text') parse(this.responseText);
    }, { once: true });
    return send.apply(this, args);
  };
  const fetchPage = window.fetch;
  window.fetch = function (...args) {
    const request = fetchPage.apply(this, args);
    request.then(response => {
      if (isFeed(response.url)) return response.clone().text().then(parse);
    }).catch(() => {});
    return request;
  };
  // The compact page index is bounded too. Re-read only the visible
  // permalink when the user returns beyond that window.
  let lastRecovery = 0;
  let recoveryTimer;
  document.addEventListener('downlink-ig-recover', async () => {
    const path = location.pathname;
    if (!/^\/(?:reels?|p)\/[\w-]{1,20}\/?$/.test(path) || document.hidden) return;
    clearTimeout(recoveryTimer);
    const remaining = lastRecovery + 3000 - Date.now();
    if (remaining > 0) {
      recoveryTimer = setTimeout(() => {
        if (location.pathname === path) document.dispatchEvent(new CustomEvent('downlink-ig-recover'));
      }, remaining);
      return;
    }
    lastRecovery = Date.now();
    try {
      const response = await fetchPage.call(window, location.origin + '/p/' + path.split('/')[2] + '/', {
        mode: 'same-origin', headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return;
      const html = await response.text();
      if (location.pathname !== path) return;
      for (const [, json] of html.matchAll(/<script\b[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) parse(json);
    } catch {}
  });
  document.addEventListener('DOMContentLoaded', () => {
    for (const script of document.querySelectorAll('script[type="application/json"]')) parse(script.textContent);
  }, { once: true });
})();
