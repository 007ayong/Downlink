(function registerDouyin(global) {
  function matchesPage(value) {
    return /^https:\/\/(?:www\.|live\.)?douyin\.com(?::443)?(?:[/?#]|$)/i.test(value);
  }

  // Live FLV dimensions are declared in the delivery URL. No extra
  // request to the stream is necessary.
  function dimensions(resourceUrl) {
    try {
      const url = new URL(resourceUrl);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
      const direct = /(?:^|\.)douyincdn\.com$/i.test(url.hostname);
      const proxy = /\.v\.smtcdns\.net$/i.test(url.hostname);
      const livePath = direct ? url.pathname : proxy
        ? /^\/pull-flv(?:-[a-z0-9-]+)?\.douyincdn\.com(\/.*)$/i.exec(url.pathname)?.[1] || ''
        : '';
      if (!/^\/stage\/stream-[\w-]+\.flv$/i.test(livePath) ||
          url.searchParams.get('biz_protocol') !== 'flv') return null;
      const values = url.searchParams.getAll('biz_resolution');
      const match = values.length === 1 && /^([1-9]\d{0,4})x([1-9]\d{0,4})$/i.exec(values[0]);
      if (!match || Number(match[1]) > 32768 || Number(match[2]) > 32768) return null;
      return { width: Number(match[1]), height: Number(match[2]) };
    } catch { return null; }
  }

  global.MediaAdapters.register({
    id: 'douyin',
    matchesPage,
    matchesSource: details => [details.documentUrl, details.initiator, details.originUrl].some(matchesPage),
    metadata(resourceUrl, kind) {
      const size = kind === 'video' && dimensions(resourceUrl);
      return size ? { ...size, isLive: true, metadataFailed: false, metadataProbed: true } : {};
    },
  });
})(globalThis);
