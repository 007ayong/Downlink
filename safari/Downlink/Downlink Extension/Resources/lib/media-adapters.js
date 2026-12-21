// Classic scripts are shared by Chromium workers, Firefox/Safari background
// pages and the popup. Definitions have no tab state. createSession() is
// called only by the background for adapters that follow a page's player.
(function initMediaAdapters(global) {
  const adapters = [];
  function forPage(pageUrl) {
    return adapters.find(adapter => adapter.matchesPage(pageUrl));
  }

  function forResponse(pageUrl, details) {
    // Embedded media may opt into stateless metadata parsing, never into the
    // top-level player's filtering, cache policy or navigation lifecycle.
    const page = forPage(pageUrl);
    if (page) return page;
    const source = adapters.find(adapter => adapter.matchesSource?.(details));
    return source && { metadata: source.metadata };
  }

  function register(adapter) {
    if (adapters.some(other => other.id === adapter.id)) throw new Error('Duplicate media adapter: ' + adapter.id);
    adapters.push(Object.freeze(adapter));
  }

  global.MediaAdapters = Object.freeze({ register, forPage, forResponse });
})(globalThis);
