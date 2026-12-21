// Only observe responses the site already requested. Export media URLs, never the tweet payload.
(function observeTwitter() {
  const timeline = url => /^https:\/\/(?:api\.)?(?:x|twitter)\.com\/(?:i\/api\/)?graphql\//.test(url);
  function scan(root) {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== 'object') continue;
      const variants = node.video_info?.variants;
      if (Array.isArray(variants)) {
        const urls = variants.map(v => v?.url).filter(url => /^https:\/\/video\.twimg\.com\/.*\.mp4(?:\?|$)/.test(url)).slice(0, 24);
        const id = urls[0]?.split('/')[4];
        if (id) document.dispatchEvent(new CustomEvent('downlink-x-video', {
          detail: JSON.stringify({ id, urls, poster: node.media_url_https?.split('?')[0] }),
        }));
      }
      for (const child of Object.values(node)) if (child && typeof child === 'object') pending.push(child);
    }
  }
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      if (!timeline(this.responseURL)) return;
      try { scan(this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); } catch {}
    }, { once: true });
    return send.apply(this, args);
  };
  const fetch = window.fetch;
  window.fetch = function (...args) {
    const request = fetch.apply(this, args);
    request.then(response => {
      if (timeline(response.url)) return response.clone().json().then(scan);
    }).catch(() => {});
    return request;
  };
})();
