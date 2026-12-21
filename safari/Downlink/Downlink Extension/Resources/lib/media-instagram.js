(function registerInstagram(global) {
  function instagramBasename({ username, caption, code }) {
    if (!code || !/^[\w-]{1,20}$/.test(code)) return '';
    const author = username && /^[a-z0-9_.]{1,30}$/i.test(username) ? '@' + username : 'Instagram';
    // Reserve space for the shortcode and track suffix even for long captions.
    const text = String(caption || '').split(/[\r\n]/)[0]
      .replace(/[\x00-\x1f\x7f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
    const excerpt = text.slice(0, Math.min(32, 60 - author.length - code.length))
      .replace(/[\ud800-\udbff]$/, '').trimEnd();
    return author + (excerpt ? ' - ' + excerpt : '') + ' [' + code + ']';
  }

  function instagramFullUrl(url) {
    if (!/[?&](?:bytestart|byteend)=/i.test(url)) return url;
    try {
      const target = new URL(url);
      if (!/(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i.test(target.hostname)) return url;
      // Keep the original encoding and order of signed CDN parameters.
      const [base, fragment] = url.split(/#(.*)/s);
      const index = base.indexOf('?');
      if (index < 0) return url;
      const query = base.slice(index + 1).split('&')
        .filter((part) => !/^(bytestart|byteend)=\d+$/i.test(part)).join('&');
      return base.slice(0, index) + (query ? '?' + query : '') +
        (fragment === undefined ? '' : '#' + fragment);
    } catch {
      return url;
    }
  }

  function metadata(resourceUrl) {
    try {
      const encoded = new URL(resourceUrl).searchParams.get('efg');
      if (!encoded) return {};
      const tag = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/'))).vencode_tag;
      const quality = Number(tag.match(/_(\d+)p(?:_|$)/)?.[1]) || 0;
      return /_audio(?:_|$)/i.test(tag) ? { kind: 'audio', quality } : { quality };
    } catch { return {}; }
  }

  function createSession({ visibleMedia, paused, publish, probeSize, saveTrack }) {
    // Hide preloads until the content script identifies the visible post.
    let active = { files: new Set() };

    function updatePlayer(post) {
      const { files } = post;
      if (!Array.isArray(files)) return;
      const last = active;
      if (post.revision && last?.revision >= post.revision) return;
      if (last?.code && last.code === post.code && last.video === post.video && last.audio === post.audio &&
          last.basename === instagramBasename(post) && files.length === last.files.size && files.every(file => last.files.has(file))) {
        last.revision = post.revision;
        scheduleProbe();
        return;
      }
      const current = {
        files: new Set(files), basename: instagramBasename(post), code: post.code,
        revision: post.revision, video: post.video, audio: post.audio,
      };
      if (last?.code === current.code && last?.cleared) current.cleared = true;
      last?.controller?.abort();
      active = current;
      clearTimeout(last?.timer);
      publish();
      scheduleProbe();
    }

    function scheduleProbe() {
      const post = active;
      if (!post?.code || !post.files.size || post.cleared || paused()) return;
      if (post.probing) {
        post.dirty = true;
        return;
      }
      if (post.timer) return;
      post.timer = setTimeout(() => {
        post.timer = null;
        if (active !== post || post.cleared || paused()) return;
        const visible = visibleMedia();
        post.probing = true;
        post.controller = new AbortController();
        const pending = [];
        for (const kind of ['video', 'audio']) {
          const item = visible.find(entry => entry.kind === kind);
          if (!item?.size && (item || post[kind])) pending.push(probeTrack(post, kind, item));
        }
        Promise.allSettled(pending).then(() => {
          post.probing = false;
          post.controller = null;
          if (post.dirty && active === post) {
            post.dirty = false;
            scheduleProbe();
          }
        });
      }, 180);
    }

    async function probeTrack(post, kind, item) {
      const pageUrl = 'https://www.instagram.com/reel/' + post.code + '/';
      const resourceUrl = item?.resourceUrl || instagramFullUrl(post[kind]);
      let target;
      try { target = new URL(resourceUrl); } catch { return; }
      // Page-provided URLs are untrusted. Never pass user headers, cookies
      // or redirects through a privileged background request.
      if (target.protocol !== 'https:' || target.port || target.username || target.password ||
          !/(^|\.)(cdninstagram\.com|fbcdn\.net)$/i.test(target.hostname) ||
          !/\.(mp4|m4a)$/i.test(target.pathname) || !post.files.has(target.pathname.split('/').pop())) return;
      const signal = post.controller.signal;
      const result = await probeSize(resourceUrl, signal);
      if (!result || signal.aborted || active !== post || post.cleared || paused()) return;
      if (!item && visibleMedia().some(entry => entry.kind === kind && entry.resourceUrl !== resourceUrl)) return;
      saveTrack({
        resourceUrl, pageUrl, pageTitle: 'Instagram', kind,
        mime: result.mime || kind + '/mp4', size: result.size,
        filename: target.pathname.split('/').pop(), ...metadata(resourceUrl),
        referrer: 'https://www.instagram.com/', origin: 'https://www.instagram.com',
      });
    }

    function select(visible) {
      const post = active;
      let video, audio;
      for (const item of visible) {
        const target = new URL(item.resourceUrl);
        if (!/(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i.test(target.hostname)
            || !post.files.has(target.pathname.split('/').pop())) continue;
        if (item.kind === 'audio') audio ??= item;
        else if (!video || (item.quality || 0) > (video.quality || 0)) video = item;
      }
      return [video, audio].filter(Boolean).map(item => post.basename
        ? { ...item, trackBasename: post.basename, playerKey: post.code }
        : item);
    }

    function cancel() {
      clearTimeout(active.timer);
      active.timer = null;
      active.controller?.abort();
    }

    return {
      select,
      updatePlayer,
      onCapture(item) {
        if (!active.files.has(new URL(item.resourceUrl).pathname.split('/').pop())) return;
        active.cleared = false;
        scheduleProbe();
      },
      pause: cancel,
      resume: scheduleProbe,
      clear() {
        active.cleared = true;
        cancel();
      },
    };
  }

  global.MediaAdapters.register({
    id: 'instagram',
    matchesPage: url => /^https:\/\/(?:[\w-]+\.)*instagram\.com\//i.test(url),
    playerKey: url => new URL(url).pathname.match(/^\/(?:reels?|p)\/([\w-]+)/)?.[1],
    cacheLimit: 300,
    normalizeUrl: instagramFullUrl,
    fullFileSizeOnly: true,
    metadata,
    createSession,
  });
})(globalThis);
