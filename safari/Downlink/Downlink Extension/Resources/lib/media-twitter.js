(function registerTwitter(global) {
  const matchesPage = url => /^https:\/\/(?:[\w-]+\.)*(?:x|twitter)\.com(?::443)?(?:[/?#]|$)/i.test(url);
  function parse(value) {
    if (typeof value !== 'string' || value.length > 8192) return;
    try {
      const url = new URL(value);
      if (url.origin !== 'https://video.twimg.com' || url.username || url.password) return;
      const path = /^\/(?:ext_tw_video|amplify_video|tweet_video)\/(\d+)\/(?:(?:pu|pr)\/)?(.+)$/.exec(url.pathname);
      if (!path) return;
      const [, id, file] = path;
      const mp4 = /^vid\/(?:avc1\/)?([1-9]\d{0,4})x([1-9]\d{0,4})\/[\w-]+\.mp4$/.exec(file);
      if (mp4) return { id, width: +mp4[1], height: +mp4[2], url: url.href };
      if (/^pl\/[\w-]+\.m3u8$/.test(file)) return { id, master: true };
      // Let the shared HLS probe merge EXTINF durations into the master.
      // Keep the rendition out of the visible list even before that merge.
      if (/^pl\/(?:[\w.-]+\/)?\d+x\d+\/[\w-]+\.m3u8$/.test(file)) return { rendition: true };
      if (/^vid\/.*\.(?:m4s|ts)$/.test(file)) return { id, fragment: true, segment: true };
      // HLS initialization files also end in .mp4, e.g. vid/avc1/0/0/1280x720/...
      if (/^(?:pl|vid|aud)\/.*\.(?:m3u8|m4s|ts|aac|m4a)$|^(?:vid|aud)\/(?:[\w.-]+\/)?\d+\/\d+\/.*\.mp4$/.test(file)) return { fragment: true };
    } catch {}
  }

  function createSession({ publish, saveTrack, paused, visibleMedia, probeSize }) {
    let active, lastSegmentId, revision = 0;
    const probes = new Map();
    function cancelProbe(url) {
      const probe = probes.get(url);
      clearTimeout(probe.timer);
      probe.controller.abort();
      probes.delete(url);
    }
    function cancelAll() {
      for (const url of probes.keys()) cancelProbe(url);
    }
    function syncSizes() {
      const targets = new Set();
      if (active?.size && !paused()) {
        for (const item of visibleMedia()) {
          const info = parse(item.resourceUrl);
          if (!item.size && info?.url && active.has(info.id)) targets.add(info.url);
        }
      }
      for (const url of probes.keys()) if (!targets.has(url)) cancelProbe(url);
      for (const url of targets) {
        if (probes.has(url)) continue;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
          const result = await probeSize(url, controller.signal);
          if (controller.signal.aborted || paused()) return;
          probes.delete(url);
          const current = visibleMedia().find(item => item.resourceUrl === url);
          if (result && current && !current.size) saveTrack({ resourceUrl: url, size: result.size });
        }, 180);
        probes.set(url, { timer, controller });
      }
    }
    // Home can mount a blob player without a poster. Prefer actual video
    // traffic over speculative playlist loads until the player identifies it.
    function ignoreResponse(url) {
      const info = parse(url);
      if (info?.segment && info.id !== lastSegmentId) {
        lastSegmentId = info.id;
        if (!active) publish();
      }
      return info?.fragment;
    }
    function updatePlayer(message) {
      if (paused() || message.revision <= revision) return;
      revision = message.revision;
      active = new Map();
      for (const entry of (Array.isArray(message.videos) ? message.videos.slice(0, 4) : [])) {
        if (!/^\d{1,22}$/.test(entry?.id) || active.has(entry.id)) continue;
        const title = global.BackgroundShared.sanitizeFilenamePart(String(entry.title || '').slice(0, 100));
        const duration = Number.isFinite(entry.duration) && entry.duration > 0 ? entry.duration : undefined;
        active.set(entry.id, { title: title || entry.id, duration });
        const best = (Array.isArray(entry.urls) ? entry.urls.slice(0, 24) : []).map(parse)
          .filter(info => info?.url && info.id === entry.id)
          .sort((a, b) => b.width * b.height - a.width * a.height)[0];
        if (best) saveTrack({
          resourceUrl: best.url, pageUrl: message.pageUrl, pageTitle: title,
          filename: best.url.split('?')[0].split('/').pop(), mime: 'video/mp4', kind: 'video',
          width: best.width, height: best.height, size: 0, detectedAt: Date.now(),
        });
      }
      if (!active.size && message.unidentified) active = undefined;
      publish();
      syncSizes();
    }
    function select(items) {
      const selected = new Map(), other = [];
      for (const item of items) {
        const info = parse(item.resourceUrl);
        if (!info) {
          if (!active) other.push(item);
          continue;
        }
        if (info.rendition || info.fragment || (active && !active.has(info.id))) continue;
        const score = info.width * info.height || 0;
        if (selected.get(info.id)?.score >= score) continue;
        const player = active?.get(info.id);
        const result = { ...item, pageTitle: player?.title || item.pageTitle };
        if (!item.isLive && !(item.duration > 0) && player?.duration) result.duration = player.duration;
        selected.set(info.id, { score, item: result });
      }
      if (!active && selected.has(lastSegmentId)) return [selected.get(lastSegmentId).item];
      const ordered = active ? [...active.keys()].map(id => selected.get(id)).filter(Boolean) : [...selected.values()];
      return ordered.map(entry => entry.item).concat(other);
    }
    return {
      select, updatePlayer, ignoreResponse, pause: cancelAll, resume: syncSizes,
      onCapture(item) { if (parse(item.resourceUrl)?.url) syncSizes(); },
      clear() {
        cancelAll();
        active = lastSegmentId = undefined;
        revision = 0;
      },
    };
  }
  global.MediaAdapters.register({
    id: 'twitter', matchesPage, createSession, fullFileSizeOnly: true,
    metadata(url) {
      const info = parse(url);
      return info?.width ? { width: info.width, height: info.height } : {};
    },
  });
})(globalThis);
