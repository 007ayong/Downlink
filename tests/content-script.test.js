const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createElement({ href, target = '', download = undefined, ariaLabel = '', textContent = '' } = {}) {
  const attrs = {};
  if (download !== undefined) attrs.download = download;
  if (ariaLabel) attrs['aria-label'] = ariaLabel;
  return {
    href,
    target,
    textContent,
    parentElement: null,
    getAttribute(name) {
      if (name === 'download') return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      if (name === 'aria-label') return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      return null;
    },
    closest(selector) {
      return selector === 'a[href], area[href]' ? this : null;
    },
  };
}

function createClickEvent(target) {
  return {
    target,
    button: 0,
    detail: 1,
    defaultPrevented: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagationCalled: false,
    stopPropagation() {
      this.stopPropagationCalled = true;
    },
    stopImmediatePropagationCalled: false,
    stopImmediatePropagation() {
      this.stopImmediatePropagationCalled = true;
    },
  };
}

function flushAsyncHandlers() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function actionableMessages(messages) {
  return messages.filter((message) => message?.type !== 'REGISTER_SAFARI_PAGE_CONTEXT');
}

function loadContentScript({
  config = {},
  localConfig = {},
  syncGetError = false,
  sendMessage,
  runtimeUrl = 'chrome-extension://test/',
  initialLocation = 'https://page.example/current',
  referrer = '',
  isSubframe = false,
  title = '',
  mediaSessionTitle = '',
  querySelector = () => null,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  documentOverrides = {},
} = {}) {
  const listeners = {};
  let messageListener;
  let mutationListener;
  const storageChangeListeners = [];
  const openedWindows = [];
  let assignedLocation = initialLocation;
  let historyBackCount = 0;
  let windowCloseCount = 0;

  const context = {
    MutationObserver: class {
      constructor(listener) { mutationListener = listener; }
      observe() {}
      disconnect() {}
    },
    URL,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    window: {
      addEventListener(type, listener, options) {
        listeners[type] ||= [];
        listeners[type].push({ listener, options });
      },
      history: {
        length: 2,
        back() {
          historyBackCount += 1;
        },
      },
      open(url, target) {
        const openedWindow = {
          url,
          target,
          location: url,
        };
        openedWindows.push(openedWindow);
        return openedWindow;
      },
      close() {
        windowCloseCount += 1;
      },
    },
    location: {
      href: assignedLocation,
    },
    navigator: { mediaSession: { metadata: { title: mediaSessionTitle } } },
    document: {
      referrer,
      title,
      querySelector,
      addEventListener(type, listener, options) {
        listeners[type] ||= [];
        listeners[type].push({ listener, options });
      },
      ...documentOverrides,
    },
    chrome: {
      runtime: {
        onMessage: { addListener(listener) { messageListener = listener; } },
        getURL(resource = '') {
          return runtimeUrl + resource;
        },
        sendMessage: sendMessage || (async () => ({ ok: true })),
      },
      storage: {
        sync: {
          get(defaults, callback) {
            if (syncGetError) throw new Error('sync unavailable');
            callback?.(defaults == null ? { ...config } : Object.fromEntries(
              Object.entries(defaults).map(([key, fallback]) => [key, Object.prototype.hasOwnProperty.call(config, key) ? config[key] : fallback])
            ));
          },
        },
        local: {
          get(defaults, callback) {
            callback?.(defaults == null ? { ...localConfig } : Object.fromEntries(
              Object.entries(defaults).map(([key, fallback]) => [key, Object.prototype.hasOwnProperty.call(localConfig, key) ? localConfig[key] : fallback])
            ));
          },
        },
        onChanged: {
          addListener(listener) {
            storageChangeListeners.push(listener);
          },
        },
      },
    },
  };
  context.window.top = isSubframe ? {} : context.window;

  Object.defineProperty(context, 'location', {
    get() {
      return context.window.location;
    },
    set(value) {
      assignedLocation = String(value);
      context.window.location.href = assignedLocation;
    },
  });
  Object.defineProperty(context.window, 'location', {
    get() {
      return {
        get href() {
          return assignedLocation;
        },
        set href(value) {
          assignedLocation = String(value);
        },
        replace(value) {
          assignedLocation = String(value);
        },
      };
    },
    set(value) {
      assignedLocation = String(value);
    },
  });

  context.globalThis = context;
  context.self = context;
  const configDefaultsScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'config-defaults.js'), 'utf8');
  vm.runInNewContext(configDefaultsScript, context, { filename: 'lib/config-defaults.js' });
  const archiveVolumesScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'archive-volumes.js'), 'utf8');
  vm.runInNewContext(archiveVolumesScript, context, { filename: 'lib/archive-volumes.js' });
  const script = fs.readFileSync(path.join(__dirname, '..', 'content-script.js'), 'utf8');
  vm.runInNewContext(script, context, { filename: 'content-script.js' });

  async function dispatchClick(element, props = {}) {
    const event = { ...createClickEvent(element), ...props };
    for (const entry of listeners.click || []) {
      entry.listener(event);
      await Promise.resolve();
    }
    await Promise.resolve();
    await Promise.resolve();
    return event;
  }

  async function dispatchPointerdown(element, props = {}) {
    const event = { ...createClickEvent(element), ...props };
    for (const entry of listeners.pointerdown || []) {
      entry.listener(event);
      await Promise.resolve();
    }
    await Promise.resolve();
    return event;
  }

  return {
    navigateWithinPage(url, eventType) {
      context.window.location.href = url;
      for (const { listener } of listeners[eventType] || []) listener();
    },
    observeMutations(records) { mutationListener(records); },
    removeInlineScript(textContent) {
      mutationListener([{ addedNodes: [], removedNodes: [{ nodeName: 'SCRIPT', textContent }] }]);
    },
    readMediaPageTitle(cids, trackUrls) {
      let response;
      messageListener({ type: 'GET_MEDIA_PAGE_TITLE', cids, trackUrls }, {}, (value) => { response = value; });
      return response;
    },
    dispatchClick,
    dispatchPointerdown,
    dispatchStorageChange(changes, areaName = 'sync') {
      for (const listener of storageChangeListeners) listener(changes, areaName);
    },
    openedWindows,
    get locationHref() {
      return assignedLocation;
    },
    get historyBackCount() {
      return historyBackCount;
    },
    get windowCloseCount() {
      return windowCloseCount;
    },
  };
}

test('Safari reports the current YouTube URL on load, in-app navigation and history traversal', () => {
  const urls = [];
  const home = 'https://www.youtube.com/';
  const video = 'https://www.youtube.com/watch?v=video';
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: home,
    sendMessage: async (message) => {
      if (message.type === 'REGISTER_SAFARI_PAGE_CONTEXT') urls.push(message.url);
      return { ok: true };
    },
  });
  runtime.navigateWithinPage(video, 'yt-navigate-finish');
  runtime.navigateWithinPage(video, 'yt-navigate-finish');
  runtime.navigateWithinPage(home, 'popstate');
  assert.deepEqual(urls, [home, video, home]);
});

test('Safari retries a failed YouTube page registration for the same URL', async () => {
  const url = 'https://www.youtube.com/watch?v=video';
  let attempts = 0;
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: url,
    sendMessage: async (message) => {
      if (message.type === 'REGISTER_SAFARI_PAGE_CONTEXT' && ++attempts === 1) {
        throw new Error('background unavailable');
      }
      return { ok: true };
    },
  });
  await flushAsyncHandlers();
  runtime.navigateWithinPage(url, 'yt-navigate-finish');
  await flushAsyncHandlers();
  runtime.navigateWithinPage(url, 'yt-navigate-finish');
  assert.equal(attempts, 2);
});

test('Safari local DNR bridge carries the original target to background before going back', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: 'http://127.0.0.1:49152/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/?url=https://files.example/release.zip?token=abc#https://files.example/release.zip?token=abc',
    referrer: 'https://page.example/current',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });

  await flushAsyncHandlers();

  assert.deepEqual(JSON.parse(JSON.stringify(actionableMessages(messages))), [{
    type: 'CAPTURE_LOCAL_DNR_BRIDGE',
    url: 'https://files.example/release.zip?token=abc',
    referrer: 'https://page.example/current',
  }]);
  assert.equal(runtime.historyBackCount, 1);
});

test('Safari forwards matching iframe sources from the parent page before any bridge document loads', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    localConfig: { effectiveSafariFrameDownloadRules: 'files.example/download/' },
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  await flushAsyncHandlers();

  const target = 'https://files.example/download/file?sig=a%2Fb&part=2';
  const frame = (src) => ({ localName: 'iframe', getAttribute: () => src });
  const overwritten = frame(target);
  runtime.observeMutations([
    { type: 'attributes', target: overwritten, oldValue: null },
    { type: 'attributes', target: overwritten, oldValue: 'https://files.example/download/stale' },
    { type: 'attributes', target: frame('about:blank'), oldValue: target },
    { type: 'childList', addedNodes: [frame(target), frame('https://files.example/preview/file')] },
  ]);
  await flushAsyncHandlers();

  assert.deepEqual(JSON.parse(JSON.stringify(actionableMessages(messages))), [{
    type: 'CAPTURE_SAFARI_IFRAME_NAVIGATION',
    url: target,
  }]);
});

test('Safari iframe bridge failure leaves the parent page history alone', async () => {
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: 'http://127.0.0.1:49152/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/#https://files.example/get',
    isSubframe: true,
    sendMessage: async () => ({ ok: false }),
  });

  await flushAsyncHandlers();

  assert.equal(runtime.locationHref, 'about:blank');
  assert.equal(runtime.historyBackCount, 0);
  assert.equal(runtime.windowCloseCount, 0);
});

test('Safari local DNR bridge resumes the original URL when background requests a bypass', async () => {
  const targetUrl = 'https://files.example/release.zip?token=abc';
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: `http://127.0.0.1:49152/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/#${targetUrl}`,
    sendMessage: async () => ({ ok: false, bypass: true, resumeUrl: targetUrl }),
  });

  await flushAsyncHandlers();

  assert.equal(runtime.locationHref, targetUrl);
  assert.equal(runtime.historyBackCount, 0);
});

test('Safari local DNR bridge does not go back when background closes a download tab', async () => {
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: 'http://127.0.0.1:49152/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/#https://files.example/release.zip',
    sendMessage: async () => ({ ok: true, pending: true, closeBridgeTab: true }),
  });

  await flushAsyncHandlers();

  assert.equal(runtime.historyBackCount, 0);
  assert.equal(runtime.windowCloseCount, 1);
});

test('Safari local DNR bridge does not replay redirect history when background restores the same tab', async () => {
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    initialLocation: 'http://127.0.0.1:49152/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/#https://files.example/release.zip',
    sendMessage: async () => ({
      ok: true,
      pending: true,
      bridgeHandled: true,
      closeBridgeTab: false,
      recoveryMode: 'replace',
    }),
  });

  await flushAsyncHandlers();

  assert.equal(runtime.historyBackCount, 0);
  assert.equal(runtime.windowCloseCount, 0);
});

for (const stylesheetEvent of ['load', 'error']) {
  test(`Safari retained bridge waits for stylesheet ${stylesheetEvent} before rendering`, async () => {
    const element = (tagName) => ({
      tagName,
      children: [],
      listeners: {},
      append(...children) { this.children.push(...children); },
      setAttribute() {},
      addEventListener(type, listener) { this.listeners[type] = listener; },
    });
    const head = element('head');
    const body = element('body');
    const runtime = loadContentScript({
      runtimeUrl: 'safari-web-extension://test/',
      initialLocation: 'http://127.0.0.1:49152/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/#https://files.example/release.zip',
      documentOverrides: { head, body, createElement: element },
      sendMessage: async () => ({ ok: true, bridgeHandled: true, recoveryMode: 'stay' }),
    });

    await flushAsyncHandlers();

    assert.equal(head.children.length, 1);
    assert.equal(head.children[0].tagName, 'link');
    assert.equal(head.children[0].rel, 'stylesheet');
    assert.equal(head.children[0].href, 'safari-web-extension://test/bridge-status.css');
    assert.equal(body.children.length, 0);
    head.children[0].listeners[stylesheetEvent]();
    assert.equal(body.children[0].className, 'downlink-bridge-status');
    head.children[0].listeners[stylesheetEvent === 'load' ? 'error' : 'load']();
    assert.equal(body.children.length, 1);
    assert.equal(runtime.historyBackCount, 0);
  });
}

test('direct file clicks are left to browser download creation', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/file.zip' });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(actionableMessages(messages), []);
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('download attribute links are left to browser download creation', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/generated', download: 'generated.zip' });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(actionableMessages(messages), []);
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('Safari captures direct file clicks before browser navigation', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true, pending: true };
    },
  });
  const link = createElement({
    href: 'https://files.example/file.zip',
    ariaLabel: '下载文件',
    textContent: '立即下载',
  });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, true);
  assert.equal(runtime.locationHref, 'https://page.example/current');
  assert.deepEqual(JSON.parse(JSON.stringify(actionableMessages(messages))), [{
    type: 'CAPTURE_LINK_DOWNLOAD',
    url: 'https://files.example/file.zip',
    referrer: 'https://page.example/current',
  }]);
});

test('Safari direct clicks send an explicit download filename instead of the link label', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true, pending: true };
    },
  });
  const url = 'https://files.example/fetch?id=42';
  await runtime.dispatchClick(createElement({ href: url, download: '报告.zip', textContent: '立即下载' }));
  assert.equal(actionableMessages(messages)[0]?.downloadFilename, '报告.zip');
});

test('Safari updates allowlisted download clicks when settings change', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    config: { safariDownloadAllowlist: 'cdn.example.com/file?action=download' },
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true, pending: true };
    },
  });
  await flushAsyncHandlers();

  const url = 'https://cdn.example.com/file?sig=a%2Fb&action=download';
  assert.equal((await runtime.dispatchClick(createElement({ href: url }))).defaultPrevented, true);
  assert.equal(actionableMessages(messages)[0]?.url, url);
  const preview = 'https://cdn.example.com/file?action=preview';
  assert.equal((await runtime.dispatchClick(createElement({ href: preview }))).defaultPrevented, false);

  runtime.dispatchStorageChange({ safariDownloadAllowlist: { newValue: '' } }, 'sync');
  assert.equal((await runtime.dispatchClick(createElement({ href: url }))).defaultPrevented, false);
  assert.equal(actionableMessages(messages).length, 1);
});

test('Safari restores navigation when direct link capture fails', async () => {
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async () => ({ ok: false }),
  });
  const link = createElement({ href: 'https://files.example/file.zip' });

  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.equal(runtime.locationHref, 'https://files.example/file.zip');
});

test('Safari waits for slow direct capture without restarting the browser download', async () => {
  let finishCapture;
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: (message) => message.type === 'CAPTURE_LINK_DOWNLOAD'
      ? new Promise((resolve) => { finishCapture = resolve; })
      : Promise.resolve({ ok: true }),
    setTimeoutFn(callback) {
      callback();
      return 1;
    },
    clearTimeoutFn() {},
  });
  const link = createElement({ href: 'https://files.example/file.zip' });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, true);
  assert.equal(runtime.locationHref, 'https://page.example/current');
  finishCapture({ ok: true });
  await flushAsyncHandlers();
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('Safari does not track opaque export endpoints from path or label guesses', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({
    href: 'https://files.example/export?id=42',
    textContent: '生成文件',
  });

  const event = await runtime.dispatchPointerdown(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(actionableMessages(messages), []);
});

test('Safari leaves opaque download endpoints to browser navigation', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true, pending: true };
    },
  });
  const link = createElement({
    href: 'https://files.example/download?id=42',
    textContent: '下载',
  });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.equal(runtime.locationHref, 'https://page.example/current');
  assert.deepEqual(actionableMessages(messages), []);
});

test('Safari leaves root file verification pages available to run their JavaScript challenge', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true, pending: true };
    },
  });
  const link = createElement({
    href: 'https://developer3.lanrar.com/file/?BWMCPAAxADFVXAI6UGVXO1doBT0AHQto',
    textContent: '获取文件',
  });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(JSON.parse(JSON.stringify(actionableMessages(messages))), []);
});

test('Safari does not infer an immediate-download link from its label alone', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true, pending: true };
    },
  });
  const link = createElement({
    href: 'https://cdn.example.com/signed-resource?id=42',
    textContent: '立即下载',
  });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(actionableMessages(messages), []);
});

test('non-Safari browsers do not track ordinary link navigations', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://example.com/account', textContent: 'Account' });

  await runtime.dispatchPointerdown(link);

  assert.deepEqual(actionableMessages(messages), []);
});

test('Safari does not intercept ordinary pages whose label only mentions download', async () => {
  const messages = [];
  const runtime = loadContentScript({
    runtimeUrl: 'safari-web-extension://test/',
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({
    href: 'https://docs.example/download/guide',
    textContent: 'Download documentation',
  });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(actionableMessages(messages), []);
});

test('suspicious download links are left to browser navigation and download creation', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/download?id=1' });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(messages, []);
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('normal clicks tolerate invalidated extension context', async () => {
  const runtime = loadContentScript({
    sendMessage() {
      throw new Error('Extension context invalidated.');
    },
  });
  const link = createElement({ href: 'https://files.example/file.zip' });

  const event = await runtime.dispatchClick(link);

  assert.equal(event.defaultPrevented, false);
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('direct file links with new-window targets are tracked before source-tab download navigation resumes', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/file.zip', target: '_blank' });

  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.equal(event.stopPropagationCalled, true);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://files.example/file.zip',
    filename: 'file.zip',
  }]);
  assert.deepEqual(runtime.openedWindows, []);
  assert.equal(runtime.locationHref, 'https://files.example/file.zip');
});

test('new-window links use shared default capture extensions for click intent tracking', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/client_zh-cn.esd', target: '_blank' });

  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://files.example/client_zh-cn.esd',
    filename: 'client_zh-cn.esd',
  }]);
  assert.equal(runtime.locationHref, 'https://files.example/client_zh-cn.esd');
});

test('new-window links track recognized archive volumes but not a bare number suffix', async () => {
  const messages = [];
  const runtime = loadContentScript({ sendMessage: async (message) => { messages.push(message); return { ok: true }; } });
  for (const name of ['backup.7z.001', 'backup.zip.002', 'backup.z01', 'backup.r00', 'backup.001']) {
    const event = await runtime.dispatchClick(createElement({ href: `https://files.example/${name}`, target: '_blank' }));
    assert.equal(event.defaultPrevented, name !== 'backup.001', name);
  }
  assert.equal(messages.filter((message) => message.type === 'TRACK_DOWNLOAD_CLICK').length, 4);
});

test('new-window links use stored capture extensions for click intent tracking', async () => {
  const messages = [];
  const runtime = loadContentScript({
    config: { captureExtensions: 'zip,custom' },
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  await flushAsyncHandlers();
  const link = createElement({ href: 'https://files.example/package.custom', target: '_blank' });

  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://files.example/package.custom',
    filename: 'package.custom',
  }]);
  assert.equal(runtime.locationHref, 'https://files.example/package.custom');
});

test('content script honors the background local storage fallback marker', async () => {
  const messages = [];
  const runtime = loadContentScript({
    config: { captureExtensions: 'zip' },
    localConfig: {
      __downlinkConfigStorageArea: 'local',
      captureExtensions: 'custom',
    },
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  await flushAsyncHandlers();
  await flushAsyncHandlers();

  const link = createElement({ href: 'https://files.example/package.custom', target: '_blank' });
  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://files.example/package.custom',
    filename: 'package.custom',
  }]);
});

test('sync-backed local cache keeps listening for sync recovery', async () => {
  const messages = [];
  const runtime = loadContentScript({
    syncGetError: true,
    localConfig: {
      __downlinkConfigStorageArea: 'sync',
      captureExtensions: 'custom',
    },
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  await flushAsyncHandlers();
  await flushAsyncHandlers();

  runtime.dispatchStorageChange({
    captureExtensions: { oldValue: 'custom', newValue: 'recovered' },
  }, 'sync');
  const link = createElement({ href: 'https://files.example/package.recovered', target: '_blank' });
  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.equal(messages[0]?.url, 'https://files.example/package.recovered');
});

test('capture extension storage changes update new-window click intent tracking', async () => {
  const messages = [];
  const runtime = loadContentScript({
    config: { captureExtensions: 'zip' },
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });

  runtime.dispatchStorageChange({
    captureExtensions: { oldValue: 'zip', newValue: 'custom' },
  });
  const link = createElement({ href: 'https://files.example/package.custom', target: '_blank' });

  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://files.example/package.custom',
    filename: 'package.custom',
  }]);
  assert.equal(runtime.locationHref, 'https://files.example/package.custom');
});

test('modified clicks on new-window download links still resume in the source tab', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/file.zip', target: '_blank' });

  const event = await runtime.dispatchClick(link, { altKey: true });
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://files.example/file.zip',
    filename: 'file.zip',
  }]);
  assert.deepEqual(runtime.openedWindows, []);
  assert.equal(runtime.locationHref, 'https://files.example/file.zip');
});

test('ordinary new-window links are not intercepted', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({ href: 'https://files.example/readme', target: '_blank' });

  const event = await runtime.dispatchClick(link);
  await flushAsyncHandlers();

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(messages, []);
  assert.deepEqual(runtime.openedWindows, []);
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('new-window artifact links report their source tab without intercepting navigation', async () => {
  const messages = [];
  const runtime = loadContentScript({
    sendMessage: async (message) => {
      messages.push(message);
      return { ok: true };
    },
  });
  const link = createElement({
    href: 'https://github.com/oceandrift7/YTLocalQueue/actions/runs/26190396891/artifacts/7121736843',
    target: '_blank',
    ariaLabel: 'Download YTLocalQueue-deb (opens in a new tab)',
    textContent: 'YTLocalQueue-deb',
  });

  const event = await runtime.dispatchPointerdown(link);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(messages.map(message => ({ ...message })), [{
    type: 'TRACK_DOWNLOAD_CLICK',
    url: 'https://github.com/oceandrift7/YTLocalQueue/actions/runs/26190396891/artifacts/7121736843',
    filename: 'YTLocalQueue-deb',
  }]);
  assert.deepEqual(runtime.openedWindows, []);
  assert.equal(runtime.locationHref, 'https://page.example/current');
});

test('active Bilibili part supplies the title even when browser and player metadata are stale', () => {
  let partTitle = 'Part One';
  const url = 'https://www.bilibili.com/video/BV123';
  const page = loadContentScript({
    initialLocation: url,
    title: 'Part One - Bilibili',
    mediaSessionTitle: 'Part One',
    querySelector(selector) {
      return selector.includes('.cur-list li.on .part') ? { textContent: partTitle } : null;
    },
  });
  assert.equal(page.readMediaPageTitle().title, 'Part One');
  partTitle = 'Part Two';
  assert.equal(page.readMediaPageTitle().title, 'Part Two');
  assert.equal(page.readMediaPageTitle().url, url);
});

test('Bilibili titles are read from a removed initialization script without executing it', () => {
  const page = loadContentScript({
    initialLocation: 'https://www.bilibili.com/video/BV13wiLe5ELS',
    title: 'Current title',
  });
  const first = '500001636716833';
  const second = '500001646121947';
  const related = '30620780023';
  const data = { related: [{ cid: Number(related), title: '敬 妃 被 告 发' }], videoData: {
    cid: Number(first),
    title: '小镇姑娘',
    ugc_season: { sections: [{ episodes: [{ cid: Number(second), title: '七里香 \"}\"' }] }] },
  } };
  page.removeInlineScript(`window.__INITIAL_STATE__=${JSON.stringify(data)};(function(){throw new Error('must not run')})();`);
  const response = page.readMediaPageTitle([first, second, related, '123']);
  assert.deepEqual(JSON.parse(JSON.stringify(response.titlesByCid)), [
    [first, '小镇姑娘'], [second, data.videoData.ugc_season.sections[0].episodes[0].title],
    [related, '敬 妃 被 告 发'],
  ]);
});

test('Bilibili keeps mappings from later inline video state alongside older tracks', () => {
  const page = loadContentScript({ initialLocation: 'https://www.bilibili.com/video/BV13wiLe5ELS' });
  page.removeInlineScript('window.__INITIAL_STATE__={"videoData":{"cid":1,"title":"First"}};');
  page.removeInlineScript('window.__INITIAL_STATE__={"videoData":{"cid":2,"title":"Later"}};');
  const response = page.readMediaPageTitle(['1', '2']);
  assert.deepEqual(JSON.parse(JSON.stringify(response.titlesByCid)), [['1', 'First'], ['2', 'Later']]);
});

test('Bilibili bangumi names the initial player CID from the server-rendered episode title', () => {
  const page = loadContentScript({
    initialLocation: 'https://www.bilibili.com/bangumi/play/ep314796',
    title: '哆啦A梦 第一季第1集-番剧-全集-高清正版在线观看-bilibili-哔哩哔哩',
  });
  page.removeInlineScript('const playurlSSRData = {"data":{"result":{"arc":{"cid":815297421}}}};');
  const response = page.readMediaPageTitle(['815297421', '123']);
  assert.deepEqual(JSON.parse(JSON.stringify(response.titlesByCid)), [['815297421', '哆啦A梦 第一季第1集']]);
});

test('Safari captures extensionless GitHub release assets but leaves release pages alone', async () => {
  for (const path of [
    'download/v1.2.18/software-info-api-v1.2.18-linux-amd64',
    'latest/download/software-info-api-linux-amd64',
    'tag/v1.2.18',
    'download/v1.2.18',
  ]) {
    const messages = [];
    const runtime = loadContentScript({
      runtimeUrl: 'safari-web-extension://test/',
      sendMessage: async (message) => { messages.push(message); return { ok: true }; },
    });
    await flushAsyncHandlers();
    const url = `https://github.com/WinApps-share/software-info-api/releases/${path}`;
    const event = await runtime.dispatchClick(createElement({ href: url }));
    const isAsset = path.includes('/software-info-api');
    assert.equal(event.defaultPrevented, isAsset, path);
    assert.equal(actionableMessages(messages).some((message) => message.type === 'CAPTURE_LINK_DOWNLOAD'), isAsset, path);
  }
});

test('Bilibili reports requested DASH track ownership from inline player data', () => {
  const page = loadContentScript({ initialLocation: 'https://www.bilibili.com/video/BV123' });
  const video = 'https://one.bilivideo.com/opaque-video?token=one';
  const mirror = 'https://two.bilivideo.com/different-path?token=two';
  const audio = 'https://one.bilivideo.com/opaque-audio?token=three';
  const other = 'https://one.bilivideo.com/other-audio';
  const unused = 'https://one.bilivideo.com/not-captured';
  const dash = {
    video: [{ base_url: video, backup_url: [mirror] }, { baseUrl: unused }],
    dolby: { audio: [{ baseUrl: audio }] },
  };
  page.removeInlineScript(`window.__playinfo__=${JSON.stringify({ data: { dash } })};throw Error('must not run');`);
  page.removeInlineScript(`window.__playinfo__=${JSON.stringify({ data: { dash } })};`);
  page.removeInlineScript(`const playurlSSRData=${JSON.stringify({
    data: { result: { arc: { cid: 123 }, video_info: { dash: { audio: [{ baseUrl: other }] } } } },
  })};`);

  const rows = JSON.parse(JSON.stringify(page.readMediaPageTitle([], [video, mirror, audio, other]).playerTracks));
  assert.deepEqual(rows.map(row => row[0]), [video, mirror, audio, other]);
  assert.deepEqual(rows.map(row => row[2]), ['video', 'video', 'audio', 'audio']);
  assert.equal(rows[0][1], rows[2][1]);
  assert.equal(rows[0][3], rows[1][3]);
  assert.equal(rows[3][1], 'cid:123');
  assert.notEqual(rows[0][1], rows[3][1]);

  page.removeInlineScript(`window.__playinfo__=${JSON.stringify({ data: { cid: 999, dash: { audio: [{ baseUrl: audio }] } } })};`);
  const afterConflict = page.readMediaPageTitle([], [audio, audio + '&different=1']).playerTracks;
  assert.equal(afterConflict.length, 0);
});
