// Isolated world. Only this script talks to the extension; the page
// observer cannot call extension APIs or choose the sender tab.
(function watchInstagramPlayer() {
  async function sendRuntimeMessage(message) {
    return chrome.runtime.sendMessage(message);
  }

  const tracks = new Map();
  const routeCode = () => location.pathname.match(/^\/(?:reels?|p)\/([\w-]+)/)?.[1] || '';
  let previous = '';
  let timer, settled, retry, recover;
  let revision = 0;
  function publish(message, force = false) {
    const state = JSON.stringify(message);
    if (!force && previous === state) return;
    previous = state;
    clearTimeout(retry);
    clearTimeout(recover);
    const request = { type: 'MEDIA_PLAYER_UPDATE', adapter: 'instagram', ...message, revision: ++revision };
    sendRuntimeMessage(request).then(response => {
      if (!response?.ok) throw new Error('Not synchronized');
      if (response.enabled && request.revision === revision && message.code && !message.files.length) {
        recover = setTimeout(() => {
          if (routeCode() === message.code && !tracks.has(message.code)) {
            document.dispatchEvent(new CustomEvent('downlink-ig-recover'));
          }
        }, 900);
      }
    }).catch(() => {
      if (revision !== request.revision) return;
      previous = '';
      retry = setTimeout(() => sendRuntimeMessage(request).catch(() => {}), 500);
    });
  }
  publish({ files: [], newDocument: true });

  document.addEventListener('downlink-ig-tracks', event => {
    try {
      const { code, files, username, caption, video, audio } = JSON.parse(event.detail);
      if (typeof code !== 'string' || !/^[\w-]{1,20}$/.test(code) || !Array.isArray(files)) return;
      const known = tracks.get(code) || { files: new Set() };
      if (typeof username === 'string' && /^[a-z0-9_.]{1,30}$/i.test(username)) known.username = username;
      if (typeof caption === 'string' && caption.trim()) known.caption = caption.slice(0, 160);
      for (const file of files.slice(0, 100)) {
        if (typeof file === 'string' && file.length < 512 && known.files.size < 100) known.files.add(file);
      }
      if (typeof video === 'string' && video.length <= 8192) known.video = video;
      if (typeof audio === 'string' && audio.length <= 8192) known.audio = audio;
      tracks.set(code, known);
      if (tracks.size > 150) tracks.delete(tracks.keys().next().value);
      schedule();
    } catch {}
  });

  function update(force = false) {
    let bestArea = 0;
    let active;
    for (const video of document.querySelectorAll('video')) {
      const rect = video.getBoundingClientRect();
      const width = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
      const height = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
      if (width * height > bestArea) {
        bestArea = width * height;
        active = video;
      }
    }
    const link = active?.closest('article')?.querySelector('a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"]');
    const code = routeCode() || link?.pathname.match(/\/(?:reels?|p)\/([\w-]+)/)?.[1] || '';
    const post = tracks.get(code);
    if (post) {
      tracks.delete(code);
      tracks.set(code, post);
    }
    const files = [...(post?.files || [])];
    // A transitioning player can still expose the previous Reel's src.
    if (!code && active?.currentSrc?.startsWith('https://')) files.push(new URL(active.currentSrc).pathname.split('/').pop());
    publish({ files, code, username: post?.username, caption: post?.caption,
      video: post?.video, audio: post?.audio }, force);
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(update, 80);
    clearTimeout(settled);
    settled = setTimeout(update, 550);
  }
  function navigate() {
    publish({ files: [], code: routeCode() });
    schedule();
  }
  window.navigation?.addEventListener('currententrychange', navigate);
  window.addEventListener('popstate', navigate);
  for (const name of ['scroll', 'playing', 'loadedmetadata', 'pageshow']) {
    window.addEventListener(name, schedule, true);
  }
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type !== 'SYNC_MEDIA_PLAYER') return;
    update(true);
    respond({ ok: true });
  });
  document.addEventListener('DOMContentLoaded', schedule);
  schedule();
})();
