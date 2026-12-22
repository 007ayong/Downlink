const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createElementStub(tagName = 'div') {
  const classes = new Set();
  const listeners = {};
  let innerHTML = '';
  const normalizedTagName = String(tagName || 'div').toLowerCase();
  const hasClass = (element, className) => String(element.className || '').split(/\s+/).includes(className)
    || element._classes?.has(className);
  const matchesSelector = (element, selector) => {
    if (!selector) return false;
    if (selector.startsWith('.')) return hasClass(element, selector.slice(1));
    if (selector.startsWith('[') && selector.endsWith(']')) {
      const attr = selector.slice(1, -1);
      if (attr.startsWith('data-')) {
        const key = attr.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
        return Object.prototype.hasOwnProperty.call(element.dataset || {}, key);
      }
      return false;
    }
    return String(element.tagName || '').toLowerCase() === selector.toLowerCase();
  };
  const findFirst = (element, parts) => {
    const [part, ...rest] = parts;
    for (const child of element.children || []) {
      if (matchesSelector(child, part)) {
        if (!rest.length) return child;
        const nested = findFirst(child, rest);
        if (nested) return nested;
      }
      const descendant = findFirst(child, parts);
      if (descendant) return descendant;
    }
    return null;
  };
  const findAll = (element, selector, results = []) => {
    for (const child of element.children || []) {
      if (matchesSelector(child, selector)) results.push(child);
      findAll(child, selector, results);
    }
    return results;
  };
  const element = {
    tagName: normalizedTagName,
    style: {
      setProperty(name, value) {
        this[name] = value;
      },
    },
    dataset: {},
    value: '',
    checked: false,
    textContent: '',
    disabled: false,
    className: '',
    src: '',
    alt: '',
    children: [],
    _queryMap: new Map(),
    offsetHeight: normalizedTagName === 'audio' ? 42 : 0,
    classList: {
      add(...tokens) {
        tokens.forEach((token) => classes.add(token));
      },
      remove(...tokens) {
        tokens.forEach((token) => classes.delete(token));
      },
      toggle(token, force) {
        if (force === true) {
          classes.add(token);
          return true;
        }
        if (force === false) {
          classes.delete(token);
          return false;
        }
        if (classes.has(token)) {
          classes.delete(token);
          return false;
        }
        classes.add(token);
        return true;
      },
      contains(token) {
        return hasClass(element, token);
      },
    },
    addEventListener(type, handler) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(handler);
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    replaceChildren(...children) {
      this.children = [];
      children.forEach((child) => this.appendChild(child));
    },
    remove() {},
    contains(node) {
      if (node === this) return true;
      return (this.children || []).some((child) => child?.contains?.(node));
    },
    focus() {},
    select() {},
    getBoundingClientRect() {
      return { left: 20, top: 40, right: 340, bottom: 120, width: 320, height: 80 };
    },
    setAttribute(name, value) {
      if (name === 'class') this.className = String(value);
      else if (name === 'aria-label') this.ariaLabel = String(value);
      else if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
        this.dataset[key] = String(value);
      } else {
        this[name] = String(value);
      }
    },
    click() {
      (listeners.click || []).forEach((handler) => handler({ currentTarget: this, target: this }));
    },
    querySelector(selector) {
      return this._queryMap.get(selector) || findFirst(this, String(selector).trim().split(/\s+/)) || createElementStub();
    },
    querySelectorAll(selector) {
      return findAll(this, selector);
    },
    closest(selector) {
      let current = this;
      while (current) {
        if (matchesSelector(current, selector)) return current;
        current = current.parentElement;
      }
      return null;
    },
    _classes: classes,
    _listeners: listeners,
  };
  Object.defineProperty(element, 'innerHTML', {
    get() {
      return innerHTML;
    },
    set(value) {
      innerHTML = value;
      this._queryMap.clear();
      if (!String(value).includes('pending-fname')) return;

      const input = createElementStub();
      const valueMatch = String(value).match(/class="pending-fname"[^>]*value="([^"]*)"/);
      input.value = valueMatch ? valueMatch[1] : '';
      this._queryMap.set('.pending-fname', input);
      if (String(value).includes('aria2-single-thread')) {
        this._queryMap.set('.aria2-single-thread', createElementStub());
      }
      this._queryMap.set('.confirm-btn', createElementStub());
      this._queryMap.set('.reject-btn', createElementStub());
    },
  });
  return element;
}

function loadPopupRuntime(options = {}) {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, createElementStub());
    return elements.get(id);
  };

  const document = {
    body: createElementStub(),
    getElementById(id) {
      return getElement(id);
    },
    querySelector() {
      return createElementStub();
    },
    querySelectorAll(selector) {
      return options.querySelectorAll?.(selector) || [];
    },
    createElement(tagName) {
      return createElementStub(tagName);
    },
    createElementNS(_namespace, tagName) {
      return createElementStub(tagName);
    },
    createDocumentFragment() {
      return createElementStub('fragment');
    },
    execCommand() {
      return true;
    },
  };

  const chrome = {
    _listeners: {},
    _sentMessages: [],
    _tabMessages: [],
    _createdTabs: [],
    runtime: {
      lastError: null,
      sendMessage(message, callback) {
        chrome._sentMessages.push(message);
        if (message?.type === 'GET_STATE') {
          callback?.({
            tasks: options.state?.tasks || {},
            pending: options.state?.pending || {},
            media: options.state?.media || {},
            pausedTabs: options.state?.pausedTabs || [],
            mediaBlacklistBlockedTabs: options.state?.mediaBlacklistBlockedTabs || [],
            config: options.state?.config || {},
            hiddenTaskGids: options.state?.hiddenTaskGids || [],
            uiAlert: options.state?.uiAlert || null,
          });
          return;
        }
        if (message?.type === 'TEST_CONNECTION') {
          callback?.(options.testConnectionResult || { ok: false, error: 'stubbed' });
          return;
        }
        if (options.messageResponses && Object.prototype.hasOwnProperty.call(options.messageResponses, message?.type)) {
          const response = options.messageResponses[message.type];
          callback?.(typeof response === 'function' ? response(message) : response);
          return;
        }
        callback?.({ ok: true });
      },
      getURL(value) {
        return `${options.runtimeUrl || ''}${value}`;
      },
      getManifest() {
        return { version: options.manifestVersion || '1.3.3' };
      },
      getBrowserInfo: options.browserInfo ? (() => Promise.resolve(options.browserInfo)) : undefined,
      onMessage: {
        addListener(callback) {
          chrome._listeners.runtimeOnMessage = callback;
        },
      },
    },
    permissions: options.permissions,
    tabs: {
      onUpdated: {
        addListener(callback) {
          chrome._listeners.tabUpdated = callback;
        },
      },
      query(_query, callback) {
        callback?.([{ id: 1, title: options.tabTitle, url: options.tabUrl }]);
      },
      create(_opts, callback) {
        chrome._createdTabs.push(_opts);
        callback?.({ id: 2 });
      },
      sendMessage(tabId, message, optionsOrCallback, callback = optionsOrCallback) {
        chrome._tabMessages.push({ tabId, message });
        const response = typeof options.tabMessageResponse === 'function'
          ? options.tabMessageResponse(tabId, message)
          : options.tabMessageResponse;
        callback?.(response);
      },
    },
    scripting: options.scriptingExecuteScript ? {
      executeScript(details, callback) {
        const response = options.scriptingExecuteScript(details);
        Promise.resolve(response).then((result) => callback?.([{ result }]));
      },
    } : undefined,
  };

  const context = {
    console,
    Buffer,
    ArrayBuffer,
    DataView,
    Uint8Array,
    TextDecoder,
    XMLHttpRequest: options.XMLHttpRequest,
    fetch: options.fetch,
    AbortController,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    document,
    chrome,
    navigator: {
      clipboard: {
        writeText: async () => {},
      },
    },
    location: {
      search: '',
    },
    browser: options.browser,
    globalThis: null,
    self: null,
    window: null,
    FilenameLogic: require('../filename-logic.js'),
  };

  context.globalThis = context;
  context.self = context;
  context.window = context;

  const configDefaultsScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'config-defaults.js'), 'utf8');
  vm.runInNewContext(configDefaultsScript, context, { filename: 'lib/config-defaults.js' });
  const backgroundSharedScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'background-shared.js'), 'utf8');
  vm.runInNewContext(backgroundSharedScript, context, { filename: 'lib/background-shared.js' });
  for (const file of ['media-adapters.js', 'media-instagram.js', 'media-douyin.js', 'media-twitter.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8'), context, { filename: file });
  }
  const popupUiScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'popup-ui.js'), 'utf8');
  vm.runInNewContext(popupUiScript, context, { filename: 'lib/popup-ui.js' });
  const downloaderPickerScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'downloader-picker.js'), 'utf8');
  vm.runInNewContext(downloaderPickerScript, context, { filename: 'lib/downloader-picker.js' });
  const script = fs.readFileSync(path.join(__dirname, '..', 'popup.js'), 'utf8');
  vm.runInNewContext(script, context, { filename: 'popup.js' });
  const popupSettingsScript = fs.readFileSync(path.join(__dirname, '..', 'lib', 'popup-settings.js'), 'utf8');
  vm.runInNewContext(popupSettingsScript, context, { filename: 'lib/popup-settings.js' });
  const popupAppScript = fs.readFileSync(path.join(__dirname, '..', 'popup-app.js'), 'utf8');
  vm.runInNewContext(popupAppScript, context, { filename: 'popup-app.js' });
  return context;
}

function loadPopupSettingsRuntime(options = {}) {
  const listenersById = new Map();
  const elements = new Map();
  const sentMessages = [];
  const getElement = (id) => {
    if (!elements.has(id)) {
      const listeners = {};
      listenersById.set(id, listeners);
      const element = createElementStub();
      const originalAddEventListener = element.addEventListener;
      element.addEventListener = function addEventListener(type, handler) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(handler);
        originalAddEventListener.call(this, type, handler);
      };
      elements.set(id, element);
    }
    return elements.get(id);
  };

  const context = {
    console,
    URL,
    setTimeout,
    clearTimeout,
    document: {
      getElementById(id) {
        return getElement(id);
      },
      querySelectorAll(selector) {
        return selector === '[data-small-download-setting]'
          ? (options.smallDownloadSettingElements || [])
          : [];
      },
      createElement(tagName) {
        return createElementStub(tagName);
      },
    },
    chrome: {
      runtime: {
        sendMessage(message, callback) {
          sentMessages.push(message);
          callback?.({ ok: true });
        },
      },
    },
    globalThis: null,
    self: null,
    window: null,
  };

  context.globalThis = context;
  context.self = context;
  context.window = context;

  const localization = fs.readFileSync(path.join(__dirname, '..', 'lib', 'i18n.js'), 'utf8');
  vm.runInNewContext(localization, context, { filename: 'lib/i18n.js' });
  const volumes = fs.readFileSync(path.join(__dirname, '..', 'lib', 'archive-volumes.js'), 'utf8');
  vm.runInNewContext(volumes, context, { filename: 'lib/archive-volumes.js' });
  const script = fs.readFileSync(path.join(__dirname, '..', 'lib', 'popup-settings.js'), 'utf8');
  vm.runInNewContext(script, context, { filename: 'lib/popup-settings.js' });
  return { context, listenersById, sentMessages };
}

test('auto-switches when new media is found and there are no pending confirmations', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.shouldAutoSwitchToMediaPanel({
      mediaCount: 1,
      previousMediaCount: 0,
      pendingCount: 0,
      currentTab: 'tasks',
      lastAutoSwitchedMediaCount: 0,
    }),
    true
  );
});

test('still auto-switches even when historical tasks exist elsewhere in popup state', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.shouldAutoSwitchToMediaPanel({
      mediaCount: 3,
      previousMediaCount: 2,
      pendingCount: 0,
      currentTab: 'tasks',
      lastAutoSwitchedMediaCount: 2,
    }),
    true
  );
});

test('does not auto-switch when user is already on the media tab', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.shouldAutoSwitchToMediaPanel({
      mediaCount: 2,
      previousMediaCount: 1,
      pendingCount: 0,
      currentTab: 'media',
      lastAutoSwitchedMediaCount: 1,
    }),
    false
  );
});

test('does not auto-switch when there are pending confirmation cards', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.shouldAutoSwitchToMediaPanel({
      mediaCount: 2,
      previousMediaCount: 1,
      pendingCount: 1,
      currentTab: 'tasks',
      lastAutoSwitchedMediaCount: 1,
    }),
    false
  );
});

test('blacklisted current website greys media tab and disables media controls', async () => {
  const popup = loadPopupRuntime({
    state: {
      config: { mediaSniffingBlacklist: 'youtube.com' },
      mediaBlacklistBlockedTabs: [1],
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const mediaTab = popup.document.getElementById('mediaTab');
  const toggleSniffingBtn = popup.document.getElementById('toggleSniffingBtn');
  const clearMediaBtn = popup.document.getElementById('clearMediaBtn');
  const addSiteToMediaBlacklistBtn = popup.document.getElementById('addSiteToMediaBlacklistBtn');
  const mediaSummary = popup.document.getElementById('mediaSummary');
  const mediaEmptyImage = popup.document.getElementById('mediaEmptyImage');

  assert.equal(mediaTab.classList.contains('disabled'), true);
  assert.equal(toggleSniffingBtn.disabled, true);
  assert.equal(toggleSniffingBtn.classList.contains('btn-primary'), true);
  assert.equal(toggleSniffingBtn.classList.contains('btn-ghost'), false);
  assert.equal(
    toggleSniffingBtn.children[0].children[0].d,
    'M5.4 3.5c0-.7.76-1.13 1.36-.76l5.6 3.5c.56.35.56 1.17 0 1.52l-5.6 3.5c-.6.37-1.36-.06-1.36-.76v-7Z'
  );
  assert.equal(clearMediaBtn.disabled, true);
  assert.equal(addSiteToMediaBlacklistBtn.disabled, false);
  assert.equal(addSiteToMediaBlacklistBtn.textContent, '从黑名单中删除');
  assert.equal(mediaSummary.textContent, '当前网站已在媒体嗅探黑名单中');
  assert.equal(mediaEmptyImage.src, 'assets/empty-media-sniffing-disabled.png');
});

test('YouTube shows page information and sends the page URL from the media panel', async () => {
  const url = 'https://www.youtube.com/shorts/short-id';
  const popup = loadPopupRuntime({
    tabUrl: url,
    tabTitle: 'Short title - YouTube',
    state: {
      config: { downloaderType: 'gopeed', mediaSniffingBlacklist: '*' },
      mediaBlacklistBlockedTabs: [1],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const element = (id) => popup.document.getElementById(id);
  assert.equal(element('youtubePageMedia').hidden, false);
  assert.equal(element('youtubePageTitle').textContent, 'Short title');
  assert.equal(element('youtubePageType').textContent, 'YouTube Shorts');
  assert.equal(element('youtubePageUrl').textContent, url);
  assert.equal(element('mediaTab').classList.contains('disabled'), false);
  assert.equal(element('toggleSniffingBtn').disabled, true);
  const button = element('sendYouTubePageBtn');
  assert.equal(button.disabled, false);
  assert.equal(element('mediaBadge').textContent, '1');
  assert.equal(element('mediaBadge').style.display, 'inline-block');
  button.click();
  const message = popup.chrome._sentMessages.find(({ type }) => type === 'ADD_URL');
  assert.equal(message?.url, url);
  assert.equal(message?.youTubePage, true);
  assert.equal(popup.chrome._tabMessages.length, 0);

  popup.renderState({
    config: { downloaderType: 'abdownload', mediaSniffingBlacklist: '*' },
    mediaBlacklistBlockedTabs: [1],
  });
  assert.equal(element('youtubePageMedia').hidden, true);
  assert.equal(element('mediaBadge').textContent, '0');
  assert.equal(element('mediaBadge').style.display, 'none');

  popup.renderState({
    config: { downloaderType: 'fluxdown', mediaSniffingBlacklist: '*' },
    mediaBlacklistBlockedTabs: [1],
  });
  assert.equal(element('youtubePageMedia').hidden, false);
  assert.equal(element('mediaBadge').textContent, '1');
  assert.equal(button.textContent, '发送到 FluxDown');
  button.click();
  const fluxdownMessage = popup.chrome._sentMessages.findLast(({ type }) => type === 'ADD_URL');
  assert.equal(fluxdownMessage.downloaderType, 'fluxdown');
  assert.equal(fluxdownMessage.filename, 'Short title');
});

test('media tab can add the current site to the sniffing blacklist', async () => {
  const popup = loadPopupRuntime({
    messageResponses: {
      ADD_SITE_TO_MEDIA_BLACKLIST: { ok: true, hostname: 'example.com' },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  popup.document.getElementById('addSiteToMediaBlacklistBtn').click();

  const message = popup.chrome._sentMessages.findLast((item) => item?.type === 'ADD_SITE_TO_MEDIA_BLACKLIST');
  assert.deepEqual(JSON.parse(JSON.stringify(message)), {
    type: 'ADD_SITE_TO_MEDIA_BLACKLIST',
    tabId: 1,
  });
});

test('media tab can remove the current site from the sniffing blacklist', async () => {
  const popup = loadPopupRuntime({
    state: {
      mediaBlacklistBlockedTabs: [1],
      config: { mediaSniffingBlacklist: 'example.com' },
    },
    messageResponses: {
      REMOVE_SITE_FROM_MEDIA_BLACKLIST: { ok: true, hostname: 'example.com' },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  popup.document.getElementById('addSiteToMediaBlacklistBtn').click();

  const message = popup.chrome._sentMessages.findLast((item) => item?.type === 'REMOVE_SITE_FROM_MEDIA_BLACKLIST');
  assert.deepEqual(JSON.parse(JSON.stringify(message)), {
    type: 'REMOVE_SITE_FROM_MEDIA_BLACKLIST',
    tabId: 1,
  });
});

test('header shows extension version for debug information', () => {
  const popup = loadPopupRuntime({ manifestVersion: '9.8.7' });

  assert.equal(popup.document.getElementById('extensionVersionValue').textContent, '9.8.7');
});

test('task card switches Aria2 pause and resume while keeping external downloader actions', () => {
  const popup = loadPopupRuntime();
  const taskList = popup.document.getElementById('taskList');
  const task = {
    gid: 'file',
    filename: 'file.zip',
    status: 'active',
    completedLength: 1024,
    totalLength: 4096,
    downloadSpeed: 1024,
  };

  for (const [status, action, message] of [
    ['active', 'pause', 'PAUSE_TASK'],
    ['paused', 'resume', 'RESUME_TASK'],
  ]) {
    popup.renderTasks({ file: { ...task, provider: 'aria2', status } }, {});
    const card = taskList.children[0];
    assert.equal(card.className, 'task-card');
    assert.equal(card.querySelector('.progress-fill').style.width, '25%');
    assert.equal(card.querySelectorAll('.task-details').length, status === 'active' ? 1 : 0);
    const buttons = card.querySelectorAll('[data-action]');
    assert.deepEqual(Array.from(buttons, (button) => button.dataset.action), ['remove', action]);
    buttons[1].click();
    assert.equal(popup.chrome._sentMessages.at(-1).type, message);
    assert.equal(popup.chrome._sentMessages.at(-1).gid, 'file');
  }

  for (const [status, canPause, action, message] of [
    ['active', true, 'pause', 'PAUSE_TASK'],
    ['waiting', true, 'pause', 'PAUSE_TASK'],
    ['paused', false, 'resume', 'RESUME_TASK'],
  ]) {
    popup.renderTasks({ file: { ...task, provider: 'motrix', status, canPause } }, {});
    const [button] = taskList.children[0].querySelectorAll('[data-action]');
    assert.equal(button.dataset.action, action);
    button.click();
    assert.equal(popup.chrome._sentMessages.at(-1).type, message);
    assert.equal(popup.chrome._sentMessages.at(-1).gid, 'file');
  }

  popup.renderTasks({ file: { ...task, provider: 'motrix' } }, {});
  const card = taskList.children[0];
  assert.equal(card.className, 'task-card');
  assert.equal(card.querySelectorAll('[data-action]').length, 0);

  popup.renderTasks({ file: { ...task, provider: 'motrix', status: 'complete' } }, {});
  const [reveal] = taskList.children[0].querySelectorAll('[data-action]');
  assert.equal(reveal.dataset.action, 'motrix-reveal');
  assert.equal(reveal.textContent, '在文件管理器中显示');
  reveal.click();
  assert.equal(popup.chrome._sentMessages.at(-1).type, 'REVEAL_MOTRIX_TASK');
  assert.equal(popup.chrome._sentMessages.at(-1).gid, 'file');
});

test('active task metadata has placeholders before download stats arrive', () => {
  const popup = loadPopupRuntime();
  const taskList = popup.document.getElementById('taskList');
  const task = { gid: 'file', filename: 'file.zip', provider: 'motrix', status: 'active' };

  popup.renderTasks({ file: task }, {});
  let meta = taskList.children[0].querySelector('.task-meta');
  assert.equal(meta.querySelector('.task-size').textContent, '0 B / —');
  assert.match(meta.querySelector('.task-details').textContent, /^— · .+ —$/);

  popup.renderTasks({ file: { ...task, completedLength: 1024, totalLength: 4096, downloadSpeed: 1024 } }, {});
  meta = taskList.children[0].querySelector('.task-meta');
  assert.equal(meta.querySelector('.task-size').textContent, '1.0 KB / 4.0 KB');
  assert.match(meta.querySelector('.task-details').textContent, /^1.0 KB\/s · .+ 3s$/);
});

test('pending confirmation filename edit survives state re-render', () => {
  const popup = loadPopupRuntime();
  const pending = {
    task1: {
      key: 'task1',
      url: 'https://example.com/file.zip',
      filename: 'file.zip',
    },
  };
  const pendingList = popup.document.getElementById('pendingList');

  popup.renderTasks({}, pending);
  assert.equal(pendingList.children.length, 1);

  const card = pendingList.children[0];
  const input = card.querySelector('.pending-fname');
  assert.equal(input.value, 'file.zip');

  input.value = 'renamed.zip';
  input._listeners.input[0]({ currentTarget: input });
  popup.renderTasks({}, pending);

  assert.equal(pendingList.children.length, 1);
  assert.strictEqual(pendingList.children[0], card);
  assert.equal(card.querySelector('.pending-fname').value, 'renamed.zip');
});

test('pending filename detection updates in place and preserves filename edits and options', () => {
  const popup = loadPopupRuntime();
  Object.assign(popup.currentConfig, { downloaderType: 'aria2' });
  const item = {
    key: 'task1',
    url: 'https://example.com/file?id=42',
    filenameResolving: true,
    autoDetectFilename: true,
  };
  const pending = { task1: item };
  popup.renderTasks({}, pending);
  const card = popup.document.getElementById('pendingList').children[0];
  const input = card.querySelector('.pending-fname');
  const confirm = card.querySelector('.confirm-btn');
  const singleThread = card.querySelector('.aria2-single-thread');
  assert.equal(input.value, '');
  assert.match(input.placeholder, /正在识别|Detecting/);
  assert.equal(confirm.disabled, true);
  confirm.click();
  assert.equal(popup.chrome._sentMessages.some(({ type }) => type === 'CONFIRM_DOWNLOAD'), false);
  singleThread.checked = true;

  popup.renderTasks({}, { task1: { ...item, filenameResolving: false, autoDetectFilename: false, filename: '报告.zip' } });
  assert.strictEqual(popup.document.getElementById('pendingList').children[0], card);
  assert.equal(input.value, '报告.zip');
  assert.equal(confirm.disabled, false);
  assert.equal(singleThread.checked, true);

  popup.renderTasks({}, pending);
  input.value = '自定义.zip';
  input._listeners.input[0]({ currentTarget: input });
  popup.renderTasks({}, { task1: { ...item, filenameResolving: false, autoDetectFilename: false, filename: '报告.zip' } });
  assert.equal(input.value, '自定义.zip');
  confirm.click();
  assert.equal(popup.chrome._sentMessages.at(-1).filename, '自定义.zip');
});

test('aria2 pending confirmation can force single threaded download options', () => {
  const popup = loadPopupRuntime();
  Object.assign(popup.currentConfig, { downloaderType: 'aria2' });
  const pending = {
    task1: {
      key: 'task1',
      url: 'https://example.com/file.zip',
      filename: 'file.zip',
      addedAt: 1,
    },
  };

  popup.renderTasks({}, pending);
  const card = popup.document.getElementById('pendingList').children[0];
  card.querySelector('.aria2-single-thread').checked = true;
  card.querySelector('.confirm-btn').click();

  const message = popup.chrome._sentMessages.at(-1);
  assert.equal(message.type, 'CONFIRM_DOWNLOAD');
  assert.equal(message.key, 'task1');
  assert.deepEqual(JSON.parse(JSON.stringify(message.opts)), {
    split: '1',
    'max-connection-per-server': '1',
    'min-split-size': '1024M',
  });

  popup.renderTasks({}, {
    task2: { key: 'task2', url: 'https://example.com/next.zip', filename: 'next.zip', addedAt: 2 },
  });
  const nextCard = popup.document.getElementById('pendingList').children[0];
  assert.ok(!nextCard.querySelector('.aria2-single-thread').checked);
  nextCard.querySelector('.confirm-btn').click();
  const nextMessage = popup.chrome._sentMessages.at(-1);
  assert.equal(nextMessage.key, 'task2');
  assert.deepEqual(JSON.parse(JSON.stringify(nextMessage.opts)), {});

});

test('pending confirmation connection failure shows a localized inline alert', () => {
  const popup = loadPopupRuntime({
    messageResponses: {
      CONFIRM_DOWNLOAD: {
        ok: false,
        error: 'Failed to connect to Aria2. Check whether Aria2 is running.',
      },
    },
  });
  Object.assign(popup.currentConfig, { language: 'zh-CN', downloaderType: 'aria2' });
  popup.renderTasks({}, {
    task1: {
      key: 'task1',
      url: 'https://example.com/file.zip',
      filename: 'file.zip',
      addedAt: 1,
    },
  });

  popup.document.getElementById('pendingList').children[0].querySelector('.confirm-btn').click();

  const alert = popup.document.getElementById('taskAlert');
  assert.equal(alert.textContent, '与 Aria2 连接失败，检查 Aria2 是否正在运行');
  assert.equal(alert.classList.contains('show'), true);
  assert.equal(popup.document.getElementById('toast').classList.contains('show'), false);
});

test('aria2 pending confirmation sends selected custom save location', () => {
  const popup = loadPopupRuntime();
  Object.assign(popup.currentConfig, {
    downloaderType: 'aria2',
    aria2CustomSaveEnabled: true,
    aria2SaveLocations: [
      { name: '默认', path: '/downloads/default', color: '#ff9500' },
      { name: '视频', path: '/downloads/video', color: '#007aff' },
    ],
  });
  const pending = {
    task1: {
      key: 'task1',
      url: 'https://example.com/file.zip',
      filename: 'file.zip',
      addedAt: 1,
    },
  };

  popup.renderTasks({}, pending);
  const card = popup.document.getElementById('pendingList').children[0];
  const menu = card.querySelector('.pending-save-location-menu');
  assert.equal(menu.dataset.value, '/downloads/default');

  const items = card.querySelectorAll('.pending-save-location-item');
  assert.equal(items.length, 2);
  menu._listeners.click[0]({ target: items[1] });
  assert.equal(menu.dataset.value, '/downloads/video');
  card.querySelector('.confirm-btn').click();

  const message = popup.chrome._sentMessages.at(-1);
  assert.equal(message.type, 'CONFIRM_DOWNLOAD');
  assert.deepEqual(JSON.parse(JSON.stringify(message.opts)), {
    dir: '/downloads/video',
  });
});

test('does not auto-switch again for the same media count', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.shouldAutoSwitchToMediaPanel({
      mediaCount: 2,
      previousMediaCount: 1,
      pendingCount: 0,
      currentTab: 'tasks',
      lastAutoSwitchedMediaCount: 2,
    }),
    false
  );
});

test('popup applies the default master switch on its first config update', () => {
  const popup = loadPopupRuntime();
  popup.renderState({ config: {} });

  assert.equal(popup.document.getElementById('cfgAutoCapture').checked, true);
  assert.equal(popup.document.getElementById('cfgMediaSniffingEnabled').checked, false);
});

test('popup auto capture switch follows background config updates', () => {
  const popup = loadPopupRuntime();
  const autoCapture = popup.document.getElementById('cfgAutoCapture');
  popup.renderState({ config: { autoCapture: true, mediaSniffingEnabled: true } });

  popup.chrome._listeners.runtimeOnMessage({
    type: 'TASKS_UPDATE',
    tasks: {},
    pending: {},
    media: {},
    pausedTabs: [],
    hiddenTaskGids: [],
    config: { autoCapture: false, mediaSniffingEnabled: false },
  });

  assert.equal(autoCapture.checked, false);
  assert.equal(popup.document.getElementById('cfgMediaSniffingEnabled').checked, false);
});

test('tab-scoped media updates merge without dropping the current list', () => {
  const popup = loadPopupRuntime();
  popup.renderState({
    tasks: {},
    pending: {},
    media: { 1: [{ id: 'media_1', resourceUrl: 'https://cdn.example.com/one.mp4', filename: 'one.mp4', kind: 'video' }] },
  });

  popup.renderState({
    type: 'TASKS_UPDATE',
    tasks: {},
    pending: {},
    mediaPatch: true,
    media: { 2: [{ id: 'media_2', resourceUrl: 'https://cdn.example.com/two.mp4', filename: 'two.mp4', kind: 'video' }] },
  });

  assert.equal(popup.currentState.media[1][0].id, 'media_1');
  assert.equal(popup.currentState.media[2][0].id, 'media_2');
});

test('customize shortcut button opens Chromium shortcut settings by default', async () => {
  const popup = loadPopupRuntime();
  popup.document.getElementById('customizeShortcutBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(popup.chrome._createdTabs.at(-1)?.url, 'chrome://extensions/shortcuts');
});

test('customize shortcut button uses Firefox shortcut settings API when available', async () => {
  let opened = false;
  const popup = loadPopupRuntime({
    browserInfo: { name: 'Firefox' },
    browser: {
      commands: {
        openShortcutSettings: async () => {
          opened = true;
        },
      },
    },
  });
  popup.document.getElementById('customizeShortcutBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(opened, true);
  assert.equal(popup.chrome._createdTabs.length, 0);
});

test('customize shortcut button falls back to Firefox add-ons manager when API is unavailable', async () => {
  const popup = loadPopupRuntime({ browserInfo: { name: 'Firefox' } });
  popup.document.getElementById('customizeShortcutBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(popup.chrome._createdTabs.at(-1)?.url, 'about:addons');
});

test('Safari hides shortcut customization because it has no shortcut settings entry point', async () => {
  const popup = loadPopupRuntime({ runtimeUrl: 'safari-web-extension://test/' });
  const shortcutRow = createElementStub();
  popup.document.querySelectorAll = (selector) => (
    selector === '.shortcut-settings-row' ? [shortcutRow] : []
  );

  popup.updateSettingsVisibility('aria2');
  popup.document.getElementById('customizeShortcutBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(shortcutRow.classList.contains('settings-hidden'), true);
  assert.equal(popup.chrome._createdTabs.length, 0);
});

test('Safari applies shortcut customization visibility before the deferred state refresh', () => {
  const shortcutRow = createElementStub();
  loadPopupRuntime({
    runtimeUrl: 'safari-web-extension://test/',
    querySelectorAll: (selector) => (selector === '.shortcut-settings-row' ? [shortcutRow] : []),
  });

  assert.equal(shortcutRow.classList.contains('settings-hidden'), true);
});

test('popup display filename decoder handles Chinese encoded words', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.decodeDisplayFilename('=?UTF-8?B?5Lit5paH5rWL6K+VLm1wNA==?='),
    '中文测试.mp4'
  );
});

test('video resolution label shows Chinese placeholder before metadata arrives', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.mediaResolutionLabel({ kind: 'video', width: 0, height: 0 }),
    '分辨率待识别'
  );
});

test('failed media metadata no longer stays in pending state', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.mediaResolutionLabel({ kind: 'video', width: 0, height: 0, metadataFailed: true }),
    '无法识别分辨率'
  );
});

test('media metadata can refine audio-only mp4 resources', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.inferMediaKindFromMetadata({ kind: 'video', mime: 'video/mp4' }, { loaded: true, width: 0, height: 0 }),
    'audio'
  );
  assert.equal(
    popup.inferMediaKindFromMetadata({ kind: 'media', mime: 'application/octet-stream' }, { loaded: true, width: 0, height: 0 }),
    'audio'
  );
  assert.equal(
    popup.inferMediaKindFromMetadata({ kind: 'video', mime: 'video/mp4' }, { loaded: true, width: 1920, height: 1080 }),
    'video'
  );
  assert.equal(
    popup.inferMediaKindFromMetadata({ kind: 'media', mime: 'application/octet-stream' }, { loaded: true, width: 1920, height: 1080 }),
    'video'
  );
  assert.equal(
    popup.inferMediaKindFromMetadata({ kind: 'video', streamProtocol: 'hls' }, { loaded: true, width: 0, height: 0 }),
    'video'
  );
  assert.equal(
    popup.inferMediaKindFromMetadata({ kind: 'media', streamProtocol: 'dash' }, { loaded: true, width: 0, height: 0 }),
    'video'
  );
});

test('Rayburst media list enables smart merge for one selected video and audio', async () => {
  const video = {
    id: 'video_1', resourceUrl: 'https://cdn.example/video.m4s', filename: 'movie.mp4',
    kind: 'video', mime: 'video/mp4', width: 1920, height: 1080,
    pageTitle: 'Previous Page Title',
    pageUrl: 'https://example.com/watch?v=a',
    referrer: 'https://example.com/watch?v=b',
  };
  const audio = {
    id: 'audio_1', resourceUrl: 'https://cdn.example/audio.m4s', filename: 'audio.m4a',
    kind: 'audio', mime: 'audio/mp4', pageTitle: 'Previous Page Title',
  };
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'motrixnext', motrixNextPort: '29110', motrixNextSecret: 'secret' }, media: { 1: [video, audio] } },
    tabTitle: 'Example: Current / Page Title',
    tabUrl: 'https://example.com/watch?v=b',
    messageResponses: { ADD_RAYBURST_MEDIA_COLLECTION: { ok: true, gid: 'merged' } },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const cards = popup.document.getElementById('mediaList').children;
  const mergeBar = popup.document.getElementById('rayburstMergeBar');
  assert.equal(mergeBar.hidden, true);
  const videoCheckbox = cards[0].querySelector('[data-select-media-id]');
  const audioCheckbox = cards[1].querySelector('[data-select-media-id]');
  videoCheckbox.checked = true;
  videoCheckbox._listeners.change[0]();
  assert.equal(mergeBar.hidden, false);
  audioCheckbox.checked = true;
  audioCheckbox._listeners.change[0]();

  const mergeButton = popup.document.getElementById('mergeRayburstMediaBtn');
  assert.equal(mergeButton.disabled, false);
  const filenameInput = popup.document.getElementById('rayburstMergeFilename');
  const formatSelect = popup.document.getElementById('rayburstMergeFormat');
  assert.equal(filenameInput.value, 'Example Current Page Title');
  assert.equal(formatSelect.value, 'mp4');

  const defaultBasename = (track) => popup.rayburstDefaultMergeBasename([track, audio]);
  assert.equal(defaultBasename({ ...video, referrer: video.pageUrl }), 'Previous Page Title');
  assert.equal(defaultBasename({ ...video, referrer: 'https://example.com/' }), 'Previous Page Title');
  assert.equal(defaultBasename({ ...video, referrer: '' }), 'Previous Page Title');
  assert.equal(defaultBasename({
    ...video, referrer: 'https://example.com/', pageUrl: video.referrer,
    pageTitle: 'Example: Current / Page Title',
  }), 'Example Current Page Title');
  assert.equal(defaultBasename({
    ...video, pageUrl: video.referrer, pageTitle: 'Title captured at the same URL',
  }), 'Title captured at the same URL');

  const currentVideo = { ...video, id: 'new_video', pageUrl: video.referrer, referrer: '' };
  const currentAudio = { ...audio, id: 'new_audio', pageUrl: video.referrer };
  const latestTracks = [currentVideo, currentAudio, video, audio];
  assert.equal(popup.rayburstDefaultMergeBasename([currentVideo, currentAudio], latestTracks), 'Example Current Page Title');
  assert.equal(popup.rayburstDefaultMergeBasename([{ ...video, referrer: '' }, audio], latestTracks), 'Previous Page Title');

  popup.chrome._listeners.tabUpdated(1, { url: 'https://example.com/watch?v=c' });
  assert.equal(filenameInput.value, 'Previous Page Title');
  popup.chrome._listeners.tabUpdated(1, { title: 'Example: Current / Page Title' });
  assert.equal(filenameInput.value, 'Previous Page Title');
  popup.chrome._listeners.tabUpdated(1, { url: 'https://example.com/watch?v=b' }, {
    url: 'https://example.com/watch?v=b', title: 'Example: Current / Page Title',
  });
  assert.equal(filenameInput.value, 'Example Current Page Title');
  popup.chrome._listeners.tabUpdated(2, { title: 'Another Tab' });
  assert.equal(filenameInput.value, 'Example Current Page Title');
  popup.chrome._listeners.tabUpdated(1, { title: 'Autoplay / Next Video' });
  assert.equal(filenameInput.value, 'Autoplay Next Video');
  filenameInput.value = 'renamed-output.mp4';
  popup.chrome._listeners.tabUpdated(1, { title: 'Updated Video Title' });
  assert.equal(filenameInput.value, 'renamed-output.mp4');
  formatSelect.value = 'mkv';
  mergeButton.click();
  const message = popup.chrome._sentMessages.findLast((item) => item?.type === 'ADD_RAYBURST_MEDIA_COLLECTION');
  assert.deepEqual(JSON.parse(JSON.stringify(message)), {
    type: 'ADD_RAYBURST_MEDIA_COLLECTION',
    ids: ['video_1', 'audio_1'],
    filename: 'renamed-output',
    format: 'mkv',
    connectionConfig: { motrixNextPort: '29110', motrixNextSecret: 'secret' },
  });
});

test('Rayburst matches after duration metadata arrives and lets the user override the match', async () => {
  const pageUrl = 'https://example.com/watch';
  const track = (id, kind, duration, width, height) => ({
    id, kind, duration, width, height, filename: `${id}.mp4`,
    pageUrl, pageTitle: 'Example', resourceUrl: `https://${id}.example/track.mp4`,
  });
  const audio = track('audio', 'audio', 60);
  const low = track('low', 'video', 60, 1280, 720);
  const high = track('high', 'video', 60.08, 1920, 1080);
  const otherPage = { ...high, id: 'other', duration: 60, pageUrl: pageUrl + '/other' };
  const duplicateAudio = { ...audio, id: 'duplicate', resourceUrl: 'https://backup.example/audio.mp4' };
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'motrixnext' }, media: { 1: [{ ...audio, duration: 0, metadataProbed: true }, low, high, otherPage] } },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const getCheckbox = (index) => popup.document.getElementById('mediaList')
    .children[index].querySelector('[data-select-media-id]');
  const setChecked = (index, checked) => {
    const checkbox = getCheckbox(index);
    checkbox.checked = checked;
    checkbox._listeners.change[0]();
  };
  const mergeButton = popup.document.getElementById('mergeRayburstMediaBtn');
  setChecked(0, true);
  assert.equal(mergeButton.disabled, true);
  popup.renderState({ media: { 1: [audio, low, high, otherPage] } });
  assert.equal(getCheckbox(2).checked, true);
  assert.equal(getCheckbox(3).checked, false);
  assert.equal(mergeButton.disabled, false);

  setChecked(1, true);
  assert.equal(getCheckbox(1).checked, true);
  assert.equal(getCheckbox(2).checked, false);
  setChecked(1, false);
  popup.renderState({ media: { 1: [audio, low, high, otherPage] } });
  assert.equal(mergeButton.disabled, true);

  assert.equal(popup.findRayburstCompanion(low, [audio]).id, audio.id);
  assert.equal(popup.findRayburstCompanion(low, [audio, duplicateAudio]), null);
  assert.equal(popup.findRayburstCompanion(low, [{ ...audio, duration: 62 }]), null);
  const shortVideo = { ...low, duration: 30 };
  const shortAudio = { ...audio, duration: 30.302 };
  assert.equal(popup.findRayburstCompanion(shortVideo, [shortAudio]), null);
  assert.equal(popup.findRayburstCompanion(shortAudio, [shortVideo]), null);

});

test('Rayburst drops an automatic Bilibili match when late durations disagree', async () => {
  const track = (id, kind, duration, representation) => ({
    id, kind, duration, metadataProbed: true,
    resourceUrl: `https://cdn.bilivideo.com/123456/123456-1-${representation}.m4s`,
  });
  const video = track('video', 'video', 60, 100026);
  const audio = track('audio', 'audio', 0, 30280);
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'motrixnext' }, media: { 1: [video, audio] } },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const checkbox = (index) => popup.document.getElementById('mediaList')
    .children[index].querySelector('[data-select-media-id]');
  const select = (index) => {
    const input = checkbox(index);
    input.checked = true;
    input._listeners.change[0]();
  };
  const button = popup.document.getElementById('mergeRayburstMediaBtn');
  select(0);
  assert.equal(checkbox(1).checked, true);
  assert.equal(button.disabled, false);

  const updatedMedia = [video, { ...audio, duration: 75 }];
  popup.renderState({ media: { 1: updatedMedia } });
  assert.equal(checkbox(0).checked, true);
  assert.equal(checkbox(1).checked, false);
  assert.equal(button.disabled, true);

  select(1);
  assert.equal(checkbox(0).checked, true);
  assert.equal(checkbox(1).checked, false);
  assert.equal(button.disabled, true);

  const compatibleAudio = track('compatible', 'audio', 60, 30232);
  popup.renderState({ media: { 1: [...updatedMedia, compatibleAudio] } });
  assert.equal(checkbox(2).checked, true);
  select(1);
  assert.equal(checkbox(1).checked, false);
  assert.equal(checkbox(2).checked, true);
  assert.equal(button.disabled, false);
});

test('Rayburst uses Bilibili collection CID titles for retained tracks across CDN hosts', async () => {
  const pageUrl = 'https://www.bilibili.com/video/BV13wiLe5ELS';
  const track = (cid, kind, host) => ({
    id: `${cid}-${kind}`, kind, duration: 422, pageUrl, pageTitle: 'Stale title',
    width: kind === 'video' ? 1920 : 0, height: kind === 'video' ? 1080 : 0,
    resourceUrl: `https://${host}.bilivideo.com/upgcxcode/33/68/${cid}/${cid}-1-${kind === 'video' ? '30080' : '30280'}.m4s`,
  });
  const first = 500001646121947;
  const second = 500001636716833;
  const media = [track(second, 'video', 'cdn-one'), track(second, 'audio', 'cdn-two'),
    track(first, 'video', 'cdn-three'), track(first, 'audio', 'cdn-four')];
  const requests = [];
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'motrixnext' }, media: { 1: media } },
    tabUrl: pageUrl,
    tabTitle: 'Stale title',
    tabMessageResponse: (_tabId, message) => {
      if (message.type !== 'GET_MEDIA_PAGE_TITLE') return null;
      requests.push(Array.from(message.cids));
      return { url: pageUrl, title: 'Stale title', titlesByCid: [
        [String(second), 'Second episode'], [String(first), 'First episode'],
      ] };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(requests, [[String(second), String(first)]]);
  assert.equal(popup.rayburstDefaultMergeBasename([
    { ...track(123, 'video', 'cdn-five'), filename: 'unknown.m4s', pageTitle: '' },
  ]), 'unknown');
  assert.equal(popup.rayburstDefaultMergeBasename(media.slice(0, 2)), 'Second episode');
  assert.equal(popup.rayburstDefaultMergeBasename(media.slice(2)), 'First episode');
  assert.equal(popup.getMediaDisplayFilename(media[0]), 'Second episode');
  const numericTrack = {
    filename: '43831265202-1-100026.m4s',
    resourceUrl: 'https://mcdn.bilivideo.cn/v1/resource/43831265202-1-100026.m4s',
    pageTitle: 'Captured page',
  };
  assert.equal(popup.bilibiliTrackCid(numericTrack), '43831265202');
  const daTrack = {
    ...numericTrack,
    kind: 'video',
    filename: '354880018_da2-1-100113.m4s',
    resourceUrl: 'https://mcdn.bilivideo.cn/v1/resource/354880018_da2-1-100113.m4s',
  };
  const daAudio = track(354880018, 'audio', 'cdn-two');
  assert.equal(popup.bilibiliTrackCid(daTrack), '354880018');
  assert.equal(popup.findRayburstCompanion(daTrack, [daTrack, daAudio]).id, daAudio.id);
  assert.equal(popup.getMediaDisplayFilename(daTrack), 'Captured page');

  assert.equal(popup.getMediaDisplayFilename(numericTrack), 'Captured page');

  assert.equal(popup.getMediaDisplayFilename(media[3]), 'First episode');
  assert.equal(popup.getMediaDisplayFilename({ filename: '抖音视频.mp4' }), '抖音视频.mp4');
  const genericMedia = { filename: 'server-name.mp4', pageTitle: '网页标题' };
  assert.equal(popup.getMediaDisplayFilename(genericMedia), '网页标题');
  assert.equal(popup.getMediaDownloadFilename(genericMedia), '网页标题.mp4');
  assert.equal(popup.getMediaDownloadFilename({ ...genericMedia, pageTitle: 'video' }), 'server-name.mp4');

  assert.equal(popup.findRayburstCompanion(media[2], media).id, media[3].id);
  const alternateAudio = { ...track(second, 'audio', 'cdn-one'), id: 'alternate-audio' };
  const audioCandidates = [...media, alternateAudio];
  assert.equal(popup.findRayburstCompanion(media[0], audioCandidates).id, alternateAudio.id);
  assert.equal(popup.findRayburstCompanion(alternateAudio, audioCandidates).id, media[0].id);
  const otherAudio = {
    ...alternateAudio,
    resourceUrl: alternateAudio.resourceUrl.replace('30280.m4s', '30232.m4s'),
  };
  assert.equal(popup.findRayburstCompanion(media[0], [...media, otherAudio]), null);
  const highAudio = { ...media[1], size: 5_000_000 };
  const highAudioMirror = { ...alternateAudio, size: highAudio.size };
  const lowAudio = { ...otherAudio, id: 'lower-bitrate-audio', size: 1_800_000 };
  assert.equal(popup.findRayburstCompanion(
    media[0], [lowAudio, highAudio, highAudioMirror, media[0], ...media.slice(2)]
  ).id, highAudioMirror.id);


  assert.equal(popup.findRayburstCompanion(media[2], media.slice(0, 2)), null);
  const unidentifiedAudio = { ...media[3], resourceUrl: 'https://cdn.bilivideo.cn/opaque.m4s' };
  assert.equal(popup.findRayburstCompanion(media[2], [media[2], unidentifiedAudio]), null);
  assert.equal(popup.findRayburstCompanion(unidentifiedAudio, [media[2], unidentifiedAudio]), null);
  const wrongLengthAudio = { ...media[3], duration: media[2].duration + 10 };
  assert.equal(popup.findRayburstCompanion(media[2], [media[2], wrongLengthAudio]), null);
  assert.equal(popup.findRayburstCompanion(wrongLengthAudio, [media[2], wrongLengthAudio]), null);
  assert.equal(popup.findRayburstCompanion(media[3], [media[3], media[0], media[2]]).id, media[2].id);

  const mediaList = popup.document.getElementById('mediaList');
  const card = mediaList.children[0];
  const input = card.querySelector('.media-name-input');
  input.hidden = false;
  input.value = 'Unsubmitted filename';
  popup.refreshMediaCardTitles(media);
  assert.equal(mediaList.children[0], card);
  assert.equal(input.hidden, false);
  assert.equal(input.value, 'Unsubmitted filename');

  const currentVideo = { ...track(30620780023, 'video', 'cdn-five'), filename: '30620780023-1-100026.m4s' };
  const currentAudio = track(30620780023, 'audio', 'cdn-six');
  assert.equal(popup.rayburstDefaultMergeBasename(
    [currentVideo, currentAudio], [currentVideo, currentAudio, media[0]],
  ), popup.getMediaDisplayFilename(currentVideo));
  const variant = {
    ...media[0], id: 'variant',
    resourceUrl: `https://mcdn.bilivideo.cn/v1/resource/${second}/${second}-1-100026.m4s`,
  };
  assert.equal(popup.rayburstDefaultMergeBasename([variant, media[1]], [...media, variant]), 'Second episode');
  const opaque = { ...variant, filename: 'opaque.m4s', resourceUrl: 'https://cdn.bilivideo.cn/opaque.m4s' };
  assert.equal(popup.rayburstDefaultMergeBasename([opaque, media[1]], [opaque, media[1]]), 'Stale title');
});

test('Rayburst reads the current player title for a new pair on the same page', async () => {
  const url = 'https://example.com/watch?p=2';
  let liveTitle = 'Part Two';
  const track = (id, kind) => ({
    id, kind, mime: `${kind}/mp4`, filename: `${id}.m4s`,
    resourceUrl: `https://cdn.example/${id}.m4s`,
    pageUrl: url, pageTitle: 'Part One', referrer: 'https://example.com/',
    ...(kind === 'video' ? { width: 1920, height: 1080 } : {}),
  });
  const media = [
    track('new-video', 'video'), track('new-audio', 'audio'),
    track('old-video', 'video'), track('old-audio', 'audio'),
  ];
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'motrixnext' }, media: { 1: media } },
    tabTitle: 'Part One',
    tabUrl: 'https://example.com/watch?p=1',
    messageResponses: { ADD_RAYBURST_MEDIA_COLLECTION: { ok: true } },
    tabMessageResponse: (_tabId, message) => message.type === 'GET_MEDIA_PAGE_TITLE'
      ? { url, title: liveTitle } : null,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const cards = popup.document.getElementById('mediaList').children;
  const select = (index) => {
    const checkbox = cards[index].querySelector('[data-select-media-id]');
    checkbox.checked = true;
    checkbox._listeners.change[0]();
  };
  const filenameInput = popup.document.getElementById('rayburstMergeFilename');
  select(0);
  select(1);
  assert.equal(filenameInput.value, 'Part Two');
  select(2);
  select(3);
  assert.equal(filenameInput.value, 'Part One');
  select(0);
  select(1);
  liveTitle = 'Updated Part Two';
  popup.document.getElementById('mergeRayburstMediaBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const message = popup.chrome._sentMessages.findLast((item) => item?.type === 'ADD_RAYBURST_MEDIA_COLLECTION');
  assert.equal(message.filename, 'Updated Part Two');
});

test('switching to Rayburst immediately adds media merge checkboxes', async () => {
  const media = [
    {
      id: 'video_switch', resourceUrl: 'https://cdn.example/video.m4s', filename: 'movie.mp4',
      kind: 'video', mime: 'video/mp4', width: 1920, height: 1080,
    },
    {
      id: 'audio_switch', resourceUrl: 'https://cdn.example/audio.m4s', filename: 'audio.m4a',
      kind: 'audio', mime: 'audio/mp4',
    },
  ];
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'aria2' }, media: { 1: media } },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const list = popup.document.getElementById('mediaList');
  const hasMediaSelectionCheckbox = (node) => Object.prototype.hasOwnProperty.call(node.dataset || {}, 'selectMediaId')
    || (node.children || []).some(hasMediaSelectionCheckbox);
  assert.equal(hasMediaSelectionCheckbox(list.children[0]), false);

  const downloader = popup.document.getElementById('cfgDownloaderType');
  downloader.value = 'motrixnext';
  downloader._listeners.change.forEach((listener) => listener({ target: downloader }));

  assert.equal(hasMediaSelectionCheckbox(list.children[0]), true);
  assert.equal(hasMediaSelectionCheckbox(list.children[1]), true);
});

test('ambiguous media kind is not mislabeled as video before metadata arrives', () => {
  const popup = loadPopupRuntime();
  assert.equal(popup.mediaKindLabel('media'), '待识别');
});

test('FLV and M3U8 media distinguish live streams from finite videos', () => {
  const popup = loadPopupRuntime();
  assert.equal(popup.mediaDisplayKind({ filename: 'stream.flv', kind: 'video', size: 1024 }), 'live');
  assert.equal(popup.mediaDisplayKind({ filename: 'movie.flv', kind: 'video', duration: 120 }), 'video');
  assert.equal(popup.mediaDisplayKind({ resourceUrl: 'https://cdn.example.com/movie.m3u8', streamProtocol: 'hls', kind: 'video' }), 'video');
  assert.equal(popup.mediaDisplayKind({ filename: 'episode.m3u8', streamProtocol: 'hls', kind: 'video', duration: 120 }), 'video');
  assert.equal(popup.mediaDisplayKind({ filename: 'live.m3u8', streamProtocol: 'hls', kind: 'video', duration: 120, isLive: true }), 'live');
  assert.equal(popup.mediaKindLabel('live'), '直播');
});

test('media duration label formats finite positive durations', () => {
  const popup = loadPopupRuntime();
  assert.equal(popup.mediaDurationLabel(65.4), '1:05');
  assert.equal(popup.mediaDurationLabel(3661), '1:01:01');
  assert.equal(popup.mediaDurationLabel(0), '');
  assert.equal(popup.mediaDurationLabel(Infinity), '');
});

test('media icon hover opens floating playback preview and cleans metadata rule', async () => {
  const popup = loadPopupRuntime({
    state: {
      media: {
        1: [{
          id: 'media_1',
          resourceUrl: 'https://cdn.example.com/video.mp4',
          filename: 'video.mp4',
          size: 100,
          kind: 'video',
          mime: 'video/mp4',
          width: 1920,
          height: 1080,
          duration: 60,
        }],
      },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const card = popup.document.getElementById('mediaList').children[0];
  const iconWrap = card.querySelector('.media-icon');
  assert.ok(card);
  assert.ok(iconWrap);
  assert.equal(card._listeners.mouseenter, undefined);

  iconWrap._listeners.mouseenter[0]();
  await new Promise((resolve) => setTimeout(resolve, 320));

  const prepareMessage = popup.chrome._sentMessages.findLast((item) => item?.type === 'PREPARE_MEDIA_HOVER_PREVIEW');
  assert.deepEqual(JSON.parse(JSON.stringify(prepareMessage)), {
    type: 'PREPARE_MEDIA_HOVER_PREVIEW',
    id: 'media_1',
  });
  const preview = popup.document.body.children.find((child) => child.classList.contains('media-hover-preview'));
  assert.ok(preview);
  assert.equal(preview.querySelector('video').muted, false);

  iconWrap._listeners.mouseleave[0]();
  await new Promise((resolve) => setTimeout(resolve, 400));

  const clearMessage = popup.chrome._sentMessages.findLast((item) => item?.type === 'CLEAR_MEDIA_HOVER_PREVIEW');
  assert.deepEqual(JSON.parse(JSON.stringify(clearMessage)), {
    type: 'CLEAR_MEDIA_HOVER_PREVIEW',
    id: 'media_1',
  });
});

test('Safari disables list hover playback and keeps click-through preview', async () => {
  const popup = loadPopupRuntime({
    runtimeUrl: 'safari-web-extension://test/',
    state: {
      media: {
        1: [{
          id: 'media_safari_preview',
          tabId: 1,
          resourceUrl: 'https://cdn.example.com/video.m4s',
          filename: 'video.m4s',
          size: 100 * 1024 * 1024,
          kind: 'video',
          mime: 'application/octet-stream',
          width: 1920,
          height: 1080,
        }],
      },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const card = popup.document.getElementById('mediaList').children[0];
  assert.equal(card.querySelector('.media-icon')._listeners.mouseenter, undefined);
  assert.equal(card._listeners.mouseleave, undefined);

  card.querySelector('.media-preview-toggle').click();
  assert.equal(popup.chrome._createdTabs.length, 1);
  assert.match(popup.chrome._createdTabs[0].url, /preview\.html\?id=media_safari_preview$/);
  assert.equal(
    popup.chrome._sentMessages.some((message) => message?.type === 'PREPARE_MEDIA_HOVER_PREVIEW'),
    false
  );
});

test('media list metadata updates keep the active hover preview alive', async () => {
  const media = {
    id: 'media_1',
    resourceUrl: 'https://cdn.example.com/video.mp4',
    filename: 'video.mp4',
    size: 100,
    kind: 'video',
    mime: 'video/mp4',
    width: 1920,
    height: 1080,
    duration: 60,
  };
  const popup = loadPopupRuntime({ state: { media: { 1: [media] } } });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const card = popup.document.getElementById('mediaList').children[0];
  card.querySelector('.media-icon')._listeners.mouseenter[0]();
  await new Promise((resolve) => setTimeout(resolve, 320));

  const preview = popup.document.body.children.find((child) => child.classList.contains('media-hover-preview'));
  const clearCount = popup.chrome._sentMessages.filter((item) => item?.type === 'CLEAR_MEDIA_HOVER_PREVIEW').length;
  popup.renderMedia({ 1: [{ ...media, filename: 'updated-video.mp4', duration: 61 }] }, [], []);

  assert.equal(popup.mediaHoverPreviewState.popover, preview);
  assert.equal(preview.querySelector('.media-hover-preview-title').textContent, 'updated-video.mp4');
  assert.equal(
    popup.chrome._sentMessages.filter((item) => item?.type === 'CLEAR_MEDIA_HOVER_PREVIEW').length,
    clearCount
  );
  popup.closeMediaHoverPreview();
});

test('media metadata loading is batched and deduplicated while requests are in flight', async () => {
  const popup = loadPopupRuntime();
  const item = {
    id: 'media_1',
    resourceUrl: 'https://cdn.example.com/video.mp4',
    filename: 'video.mp4',
    kind: 'video',
  };
  const card = popup.document.createElement('div');
  const secondCard = popup.document.createElement('div');

  popup.loadMediaMetadata(item, card);
  popup.loadMediaMetadata(item, card);
  popup.loadMediaMetadata({
    ...item,
    id: 'media_2',
    resourceUrl: 'https://cdn.example.com/audio.m4a',
    filename: 'audio.m4a',
    kind: 'audio',
  }, secondCard);
  await new Promise((resolve) => setTimeout(resolve, 25));

  const batchMessages = popup.chrome._sentMessages.filter((message) => message?.type === 'PREPARE_MEDIA_METADATA_BATCH');
  assert.equal(batchMessages.length, 1);
  assert.deepEqual(Array.from(batchMessages[0].ids), ['media_1', 'media_2']);
  card.children[0]._listeners.error[0]();
  secondCard.children[0]._listeners.error[0]();
});

test('Safari probes media metadata in the source tab before using extension requests', async () => {
  const popup = loadPopupRuntime({
    runtimeUrl: 'safari-web-extension://test/',
    tabMessageResponse: { ok: true, width: 1920, height: 1080, duration: 65, kind: 'video' },
  });
  const item = {
    id: 'media_safari',
    tabId: 7,
    resourceUrl: 'https://cdn.example.com/video.m4s',
    filename: 'video.m4s',
    kind: 'media',
    streamProtocol: 'dash',
  };
  const card = popup.document.createElement('div');

  popup.loadMediaMetadata(item, card);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(JSON.parse(JSON.stringify(popup.chrome._tabMessages)), [{
    tabId: 7,
    message: {
      type: 'PROBE_MEDIA_METADATA_IN_PAGE',
      resourceUrl: item.resourceUrl,
      kind: 'media',
      streamProtocol: 'dash',
    },
  }]);
  assert.equal(
    popup.chrome._sentMessages.some((message) => message?.type === 'PREPARE_MEDIA_METADATA_BATCH'),
    false
  );
  const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
  assert.deepEqual(JSON.parse(JSON.stringify(update)), {
    type: 'UPDATE_MEDIA_METADATA',
    id: item.id,
    width: 1920,
    height: 1080,
    kind: 'video',
    duration: 65,
    isLive: false,
    metadataFailed: false,
  });
});

test('Chromium and Firefox probe HLS manifests in the source tab before extension requests', async () => {
  const manifest = '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:60.5,\none.ts\n#EXTINF:65,\ntwo.ts\n#EXT-X-ENDLIST\n';
  class ManifestXMLHttpRequest {
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      this.status = 200;
      this.response = new TextEncoder().encode(manifest).buffer;
      queueMicrotask(() => this.onload?.());
    }
  }
  const popup = loadPopupRuntime({
    XMLHttpRequest: ManifestXMLHttpRequest,
    scriptingExecuteScript: (details) => details.func(...details.args),
  });
  const item = {
    id: 'media_hls_vod',
    tabId: 9,
    resourceUrl: 'https://cdn.example.com/episode/index.m3u8?token=1',
    filename: 'index.m3u8',
    kind: 'video',
    streamProtocol: 'hls',
  };
  const card = popup.document.createElement('div');

  popup.loadMediaMetadata(item, card);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(popup.chrome._tabMessages.length, 0);
  assert.equal(
    popup.chrome._sentMessages.some((message) => message?.type === 'PREPARE_MEDIA_METADATA_BATCH'),
    false
  );
  const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
  assert.equal(update.duration, 125.5);
  assert.equal(update.isLive, false);
});

test('Chrome HLS probe does not report a rolling live window as duration', async () => {
  const manifest = '#EXTM3U\n#EXTINF:2.25,\none.m4s\n#EXTINF:3.92,\ntwo.m4s\n';
  class LiveManifestXMLHttpRequest {
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      this.status = 200;
      this.response = new TextEncoder().encode(manifest).buffer;
      queueMicrotask(() => this.onload?.());
    }
  }
  const popup = loadPopupRuntime({
    XMLHttpRequest: LiveManifestXMLHttpRequest,
    scriptingExecuteScript: (details) => details.func(...details.args),
  });
  popup.loadMediaMetadata({
    id: 'media_hls_live', tabId: 9,
    resourceUrl: 'https://cdn.example.com/live/index.m3u8',
    filename: 'index.m3u8', kind: 'video', streamProtocol: 'hls',
  }, popup.document.createElement('div'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
  assert.equal(update.isLive, true);
  assert.equal(update.duration, 0);
});

test('live media cards hide stale finite durations on Chrome and Safari', () => {
  for (const runtimeUrl of ['chrome-extension://test/', 'safari-web-extension://test/']) {
    const popup = loadPopupRuntime({ runtimeUrl });
    const media = { id: 'hls', filename: 'index.m3u8', streamProtocol: 'hls', kind: 'video', duration: 6.17 };
    const labels = { durationText: '0:06', resolutionText: '', iconSrc: '', displayFilename: media.filename };
    const durationFacts = (isLive) => popup.createMediaCard({ ...media, isLive }, labels)
      .querySelectorAll('.media-fact').map((fact) => fact.children.at(-1).textContent);
    assert.deepEqual(durationFacts(true), []);
    assert.deepEqual(durationFacts(false), ['0:06']);
  }
});

test('Chromium probes only the same-origin HLS init section, respecting explicit byte ranges', async () => {
  const bytes = new Uint8Array(160);
  bytes.set([0x74, 0x6b, 0x68, 0x64], 4); // tkhd
  const view = new DataView(bytes.buffer);
  view.setUint32(84, 1920 * 65536);
  view.setUint32(88, 1080 * 65536);
  for (const [map, expected] of [
    ['URI="init.mp4?asset=1",BYTERANGE="160@40"', true],
    ['URI="https://unrelated.example/init.mp4"', false],
    ['URI="init.mp4",BYTERANGE="160"', false],
  ]) {
    const manifest = '#EXTM3U\n#EXT-X-MAP:' + map + '\n#EXTINF:6,\nsegment.m4s\n';
    class ManifestXHR {
      open() {}
      setRequestHeader() {}
      abort() {}
      send() {
        this.status = 200;
        this.response = new TextEncoder().encode(manifest).buffer;
        queueMicrotask(() => this.onload());
      }
    }
    const requests = [];
    const popup = loadPopupRuntime({
      XMLHttpRequest: ManifestXHR,
      scriptingExecuteScript: (details) => details.func(...details.args),
      fetch: async (url, options) => {
        requests.push({ url, options });
        return new Response(bytes, { status: 206 });
      },
    });
    popup.loadMediaMetadata({
      id: 'live-init', tabId: 9, kind: 'video', streamProtocol: 'hls',
      resourceUrl: 'https://cdn.example.com/live/index.m3u8?playlist=secret',
    }, popup.document.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
    assert.deepEqual([update.width, update.height, update.duration, update.isLive], expected ? [1920, 1080, 0, true] : [0, 0, 0, true]);
    assert.equal(requests.length, expected ? 1 : 0);
    if (expected) {
      assert.equal(requests[0].url, 'https://cdn.example.com/live/init.mp4?asset=1');
      assert.equal(requests[0].options.headers.Range, 'bytes=40-199');
      assert.equal(requests[0].options.credentials, 'omit');
      assert.equal(requests[0].options.redirect, 'error');
    }
  }
});

test('Chromium HLS probe reads the highest resolution from a master playlist', async () => {
  const manifest = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'low.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
    'high.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
    'medium.m3u8',
  ].join('\n');
  class MasterPlaylistXMLHttpRequest {
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      this.status = 200;
      this.response = new TextEncoder().encode(manifest).buffer;
      queueMicrotask(() => this.onload?.());
    }
  }
  const popup = loadPopupRuntime({
    XMLHttpRequest: MasterPlaylistXMLHttpRequest,
    scriptingExecuteScript: (details) => details.func(...details.args),
  });
  const card = popup.document.createElement('div');

  popup.loadMediaMetadata({
    id: 'media_hls_master',
    tabId: 9,
    resourceUrl: 'https://cdn.example.com/master.m3u8',
    filename: 'master.m3u8',
    kind: 'video',
    streamProtocol: 'hls',
  }, card);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
  assert.equal(update.width, 1920);
  assert.equal(update.height, 1080);
  assert.equal(update.duration, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(update, 'isLive'), false);
  assert.deepEqual(Array.from(update.variantUrls), [
    'https://cdn.example.com/low.m3u8',
    'https://cdn.example.com/high.m3u8',
    'https://cdn.example.com/medium.m3u8',
  ]);
});

test('HLS master playlist without resolution still reports variant relationships', async () => {
  const manifest = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"',
    'audio.m3u8',
  ].join('\n');
  class AudioMasterXMLHttpRequest {
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      this.status = 200;
      this.response = new TextEncoder().encode(manifest).buffer;
      queueMicrotask(() => this.onload?.());
    }
  }
  const popup = loadPopupRuntime({
    XMLHttpRequest: AudioMasterXMLHttpRequest,
    scriptingExecuteScript: (details) => details.func(...details.args),
  });

  popup.loadMediaMetadata({
    id: 'media_audio_master', tabId: 9,
    resourceUrl: 'https://cdn.example.com/master.m3u8',
    filename: 'master.m3u8', kind: 'video', streamProtocol: 'hls',
  }, popup.document.createElement('div'));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
  assert.equal(update.width, 0);
  assert.equal(update.height, 0);
  assert.deepEqual(Array.from(update.variantUrls), ['https://cdn.example.com/audio.m3u8']);
});

test('HLS source-page probe falls back to extension metadata loading', async () => {
  const popup = loadPopupRuntime({ tabMessageResponse: null });
  const card = popup.document.createElement('div');

  popup.loadMediaMetadata({
    id: 'media_hls_fallback',
    tabId: 9,
    resourceUrl: 'https://cdn.example.com/index.m3u8',
    filename: 'index.m3u8',
    kind: 'video',
    streamProtocol: 'hls',
  }, card);
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(
    popup.chrome._sentMessages.some((message) => message?.type === 'PREPARE_MEDIA_METADATA_BATCH'),
    true
  );
  card.children[0]._listeners.error[0]();
});

test('unknown media duration does not mark a stream as non-live', async () => {
  const popup = loadPopupRuntime({
    runtimeUrl: 'safari-web-extension://test/',
    tabMessageResponse: { ok: true, width: 0, height: 0, duration: 0, kind: 'video' },
  });
  const card = popup.document.createElement('div');

  popup.loadMediaMetadata({
    id: 'media_unknown_duration',
    tabId: 7,
    resourceUrl: 'https://cdn.example.com/live.m3u8',
    filename: 'live.m3u8',
    kind: 'video',
    streamProtocol: 'hls',
  }, card);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const update = popup.chrome._sentMessages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
  assert.equal(update.duration, 0);
  assert.equal(Object.hasOwn(update, 'isLive'), false);
});

for (const videoTrackOffset of [64, 192, null]) {
  test(`Safari MP4 probe preserves video dimensions across audio tracks (${videoTrackOffset})`, async () => {
    const popup = loadPopupRuntime();
    const buffer = new ArrayBuffer(384);
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    bytes.set(Buffer.from('mvhd'), 8);
    view.setUint32(24, 1000);
    view.setUint32(28, 65000);
    for (const offset of [64, 192]) bytes.set(Buffer.from('tkhd'), offset);
    if (videoTrackOffset !== null) {
      view.setUint32(videoTrackOffset + 80, 1920 * 65536);
      view.setUint32(videoTrackOffset + 84, 1080 * 65536);
    }
    popup.XMLHttpRequest = class FakeXMLHttpRequest {
      open() {}
      setRequestHeader() {}
      abort() {}
      send() {
        this.status = 206;
        this.response = buffer;
        setTimeout(() => this.onload?.(), 0);
      }
    };

    const result = await popup.probeMediaMetadataInMainWorld('https://cdn.example.com/video.m4s');
    assert.equal(result.ok, true);
    assert.equal(result.width, videoTrackOffset === null ? 0 : 1920);
    assert.equal(result.height, videoTrackOffset === null ? 0 : 1080);
    assert.equal(result.duration, 65);
    assert.equal(result.kind, videoTrackOffset === null ? 'audio' : 'video');
  });

}

test('Safari metadata probe rejects a successful response without metadata', async () => {
  const popup = loadPopupRuntime();
  const buffer = new ArrayBuffer(256);
  popup.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      this.status = 206;
      this.response = buffer;
      setTimeout(() => this.onload?.(), 0);
    }
  };

  const result = await popup.probeMediaMetadataInMainWorld('https://cdn.example.com/video.mp4');

  assert.equal(result.ok, false);
  assert.equal(result.error, 'metadata-not-found');
});

test('Safari metadata probe rejects servers that ignore the two megabyte range', async () => {
  const popup = loadPopupRuntime();
  const buffer = new ArrayBuffer((2 * 1024 * 1024) + 1);
  popup.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      this.status = 200;
      this.response = buffer;
      setTimeout(() => this.onload?.(), 0);
    }
  };

  const result = await popup.probeMediaMetadataInMainWorld('https://cdn.example.com/video.mp4');

  assert.equal(result.ok, false);
  assert.equal(result.error, 'metadata-range-oversized');
});

test('media panel can request resume while the sniffing setting is off', async () => {
  const popup = loadPopupRuntime({
    state: {
      config: { autoCapture: true, mediaSniffingEnabled: false },
    },
    messageResponses: {
      RESUME_MEDIA_SNIFFING: { ok: true },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const button = popup.document.getElementById('toggleSniffingBtn');
  assert.equal(button.disabled, false);
  button.click();

  const message = popup.chrome._sentMessages.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(message)), {
    type: 'RESUME_MEDIA_SNIFFING',
    tabId: 1,
  });
  assert.equal(popup.document.getElementById('toast').textContent, '已恢复嗅探');
});

test('media render key changes when filename changes', () => {
  const popup = loadPopupRuntime();
  const before = popup.buildMediaRenderKey([{ id: '1', resourceUrl: 'u', filename: 'a.mp4', size: 1, kind: 'video', mime: 'video/mp4', width: 0, height: 0 }]);
  const after = popup.buildMediaRenderKey([{ id: '1', resourceUrl: 'u', filename: '中文.mp4', size: 1, kind: 'video', mime: 'video/mp4', width: 0, height: 0 }]);
  assert.notEqual(before, after);
});

test('media render key changes when duration changes', () => {
  const popup = loadPopupRuntime();
  const before = popup.buildMediaRenderKey([{ id: '1', resourceUrl: 'u', filename: 'a.mp4', size: 1, kind: 'audio', mime: 'audio/mp4', width: 0, height: 0, duration: 0 }]);
  const after = popup.buildMediaRenderKey([{ id: '1', resourceUrl: 'u', filename: 'a.mp4', size: 1, kind: 'audio', mime: 'audio/mp4', width: 0, height: 0, duration: 65 }]);
  assert.notEqual(before, after);
});

test('task icon category prefers media kind and mime', () => {
  const popup = loadPopupRuntime();
  assert.equal(popup.getFileCategory({ name: 'unknown.bin', kind: 'audio', mime: '' }), 'audio');
  assert.equal(popup.getFileCategory({ name: 'audio-only.mp4', kind: 'audio', mime: 'video/mp4' }), 'audio');
  assert.equal(popup.getFileCategory({ name: 'unknown.bin', kind: '', mime: 'image/webp' }), 'image');
  assert.equal(popup.getFileCategory({ name: 'installer', kind: '', mime: 'application/x-msdownload' }), 'executable');
});

test('task icon category falls back to file extension', () => {
  const popup = loadPopupRuntime();
  assert.equal(popup.getFileCategory({ name: 'report.xlsx', mime: '' }), 'spreadsheet');
  assert.equal(popup.getFileCategory({ name: 'package.zip', mime: '' }), 'archive');
  assert.equal(popup.getFileCategory({ name: 'plain.unknown', mime: '' }), 'default');
});

test('task icon path resolves to packaged svg asset', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.getFileIcon({ name: 'movie.mp4', mime: 'video/mp4', kind: '' }),
    'assets/file-icons/media-list-video.png'
  );
});

test('task icon error handler falls back to default icon once', () => {
  const popup = loadPopupRuntime();
  const img = {
    src: 'assets/file-icons/missing.svg',
    dataset: {},
  };
  popup.handleTaskIconError({ currentTarget: img });
  assert.equal(img.src, 'assets/file-icons/default.svg');
  assert.equal(img.dataset.fallbackApplied, 'true');

  img.src = 'assets/file-icons/still-missing.svg';
  popup.handleTaskIconError({ currentTarget: img });
  assert.equal(img.src, 'assets/file-icons/still-missing.svg');
});

test('AB DM display name is fixed', () => {
  const popup = loadPopupRuntime();
  assert.equal(popup.getDownloaderName({ downloaderType: 'abdownload', externalLauncherName: 'Custom Name' }), 'AB DM');
  assert.equal(popup.getSendLabel({ downloaderType: 'abdownload', externalLauncherName: 'Custom Name' }), '使用 AB DM 下载');
});

test('MotrixNext header logo uses packaged provider icon', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.getHeaderLogoSrc({ downloaderType: 'motrixnext' }),
    'assets/provider-icons/rayburst.png'
  );
});

test('Gopeed header logo uses packaged provider icon', () => {
  const popup = loadPopupRuntime();
  assert.equal(
    popup.getHeaderLogoSrc({ downloaderType: 'gopeed' }),
    'assets/provider-icons/gopeed.png'
  );
});

test('aria2 test connection sends the current form config', () => {
  const popup = loadPopupRuntime();

  popup.document.getElementById('cfgDownloaderType').value = 'aria2';
  popup.document.getElementById('cfgRpc').value = 'http://127.0.0.1:6800/jsonrpc';
  popup.document.getElementById('cfgSecret').value = 'bad-secret';

  popup.document.getElementById('testConnBtn').click();

  const testMessage = popup.chrome._sentMessages.findLast((message) => message?.type === 'TEST_CONNECTION');
  assert.deepEqual(JSON.parse(JSON.stringify(testMessage?.config)), {
    downloaderType: 'aria2',
    language: 'auto',
    aria2Rpc: 'http://127.0.0.1:6800/jsonrpc',
    aria2Secret: 'bad-secret',
    aria2Silent: false,
    aria2CustomSaveEnabled: false,
    aria2SaveLocations: [],
    motrixNextPort: '29110',
    motrixNextSecret: '',
    gopeedApi: 'http://127.0.0.1:9999',
    gopeedToken: '',
    fluxdownUrl: 'http://127.0.0.1:17800',
    fluxdownToken: '',
    motrixSilent: false,
    gopeedSilent: false,
    externalLauncherName: 'AB DM',
    externalLauncherHost: 'localhost',
    externalLauncherPort: '15151',
    abDownloadSilent: false,
    autoCapture: false,
    mediaSniffingEnabled: false,
    mediaSniffingBlacklist: '',
    downloadInterceptionBlacklist: '',
    captureExtensions: '',
    captureExtensionNotes: {},
    skipSmallDownloads: false,
    smallDownloadThresholdBytes: 1048576,
  });
  assert.equal(
    popup.document.getElementById('connResult').textContent,
    '与 Aria2 连接失败，检查 Aria2 是否正在运行'
  );
  assert.equal(popup.headerStatusState.state, 'offline');
  assert.equal(popup.headerStatusState.cfg.aria2Secret, 'bad-secret');
});

test('manual connection success updates the header status with returned stats', () => {
  const popup = loadPopupRuntime({
    testConnectionResult: {
      ok: true,
      stat: { downloadSpeed: '2048', numActive: '1', numWaiting: '2', numStopped: '3' },
    },
  });

  popup.document.getElementById('cfgDownloaderType').value = 'aria2';
  popup.document.getElementById('testConnBtn').click();

  assert.equal(popup.headerStatusState.state, 'online');
  assert.equal(popup.headerStatusState.stat.downloadSpeed, '2048');
});

test('AB DM test connection sends the current form config', () => {
  const popup = loadPopupRuntime();

  popup.document.getElementById('cfgDownloaderType').value = 'abdownload';
  popup.document.getElementById('cfgLauncherPort').value = '17000';
  popup.document.getElementById('cfgAbDownloadSilent').checked = true;

  popup.document.getElementById('testLauncherBtn').click();

  const testMessage = popup.chrome._sentMessages.findLast((message) => message?.type === 'TEST_CONNECTION');
  assert.deepEqual(JSON.parse(JSON.stringify(testMessage?.config)), {
    downloaderType: 'abdownload',
    language: 'auto',
    aria2Rpc: 'http://localhost:6800/jsonrpc',
    aria2Secret: '',
    aria2Silent: false,
    aria2CustomSaveEnabled: false,
    aria2SaveLocations: [],
    motrixNextPort: '29110',
    motrixNextSecret: '',
    gopeedApi: 'http://127.0.0.1:9999',
    gopeedToken: '',
    fluxdownUrl: 'http://127.0.0.1:17800',
    fluxdownToken: '',
    motrixSilent: false,
    gopeedSilent: false,
    externalLauncherName: 'AB DM',
    externalLauncherHost: 'localhost',
    externalLauncherPort: '17000',
    abDownloadSilent: true,
    autoCapture: false,
    mediaSniffingEnabled: false,
    mediaSniffingBlacklist: '',
    downloadInterceptionBlacklist: '',
    captureExtensions: '',
    captureExtensionNotes: {},
    skipSmallDownloads: false,
    smallDownloadThresholdBytes: 1048576,
  });
});

test('test connection skips runtime permission prompts before messaging background', () => {
  const permissionCalls = [];
  const popup = loadPopupRuntime({
    permissions: {
      contains(payload, callback) {
        permissionCalls.push({ method: 'contains', payload });
        callback(false);
      },
      request(payload, callback) {
        permissionCalls.push({ method: 'request', payload });
        callback(true);
      },
    },
  });

  popup.document.getElementById('cfgDownloaderType').value = 'aria2';
  popup.document.getElementById('cfgRpc').value = 'http://127.0.0.1:6800/jsonrpc';

  popup.document.getElementById('testConnBtn').click();

  assert.deepEqual(permissionCalls, []);
  const testMessage = popup.chrome._sentMessages.findLast((message) => message?.type === 'TEST_CONNECTION');
  assert.equal(testMessage?.config.aria2Rpc, 'http://127.0.0.1:6800/jsonrpc');
});

test('connection failure alert renders in both tasks and media panels', async () => {
  const popup = loadPopupRuntime({
    state: {
      tasks: {},
      pending: {},
      media: {},
      config: {},
      hiddenTaskGids: [],
      uiAlert: null,
    },
  });

  const listener = popup.chrome._listeners.runtimeOnMessage;
  assert.equal(typeof listener, 'function');

  listener({
    type: 'TASKS_UPDATE',
    tasks: {},
    pending: {},
    media: {},
    hiddenTaskGids: [],
    uiAlert: {
      type: 'connection-failure',
      message: '连接失败，检查下载器是否在运行',
    },
  });

  const alertEl = popup.document.getElementById('taskAlert');
  assert.equal(alertEl.textContent, '连接失败，检查下载器是否在运行');
  assert.equal(alertEl.classList.contains('show'), true);

  const mediaAlertEl = popup.document.getElementById('mediaAlert');
  assert.equal(mediaAlertEl.textContent, '连接失败，检查下载器是否在运行');
  assert.equal(mediaAlertEl.classList.contains('show'), true);
});

test('connection failure alert is localized in the popup from its semantic payload', () => {
  const popup = loadPopupRuntime({
    state: {
      tasks: {},
      pending: {},
      media: {},
      config: { language: 'zh-CN' },
      hiddenTaskGids: [],
      uiAlert: {
        type: 'connection-failure',
        downloaderLabel: 'Aria2',
        message: 'Failed to connect to Aria2. Check whether Aria2 is running.',
      },
    },
  });

  popup.renderState({
    tasks: {},
    pending: {},
    media: {},
    uiAlert: {
      type: 'connection-failure',
      downloaderLabel: 'Aria2',
      message: 'Failed to connect to Aria2. Check whether Aria2 is running.',
    },
  });
  assert.equal(
    popup.document.getElementById('taskAlert').textContent,
    '与 Aria2 连接失败，检查 Aria2 是否正在运行'
  );
});

test('unsupported downloader alert preserves its actionable message', () => {
  const popup = loadPopupRuntime({
    state: {
      tasks: {},
      pending: {},
      media: {},
      config: { language: 'zh-CN' },
      hiddenTaskGids: [],
      uiAlert: {
        type: 'unsupported',
        downloaderLabel: 'Gopeed',
        message: 'Gopeed 暂不支持 DASH 流媒体下载',
      },
    },
  });
  popup.renderState({
    tasks: {},
    pending: {},
    media: {},
    uiAlert: {
      type: 'unsupported',
      downloaderLabel: 'Gopeed',
      message: 'Gopeed 暂不支持 DASH 流媒体下载',
    },
  });

  assert.equal(
    popup.document.getElementById('mediaAlert').textContent,
    'Gopeed 暂不支持 DASH 流媒体下载'
  );
});

test('aria2 custom save controls stay enabled while silent downloads are enabled', () => {
  const popup = loadPopupRuntime();
  const customSaveRow = createElementStub();
  const customSaveToggle = createElementStub();
  const saveLocationsRow = createElementStub();
  customSaveToggle.checked = true;
  customSaveRow.querySelector = (selector) => (selector === '#cfgAria2CustomSaveEnabled' ? customSaveToggle : null);

  popup.document.querySelectorAll = (selector) => {
    if (selector === '.aria2-only') return [customSaveRow, saveLocationsRow];
    if (selector === '.aria2-custom-save-control') return [customSaveRow];
    if (selector === '.aria2-save-locations-config') return [saveLocationsRow];
    if (selector === '.launcher-only' || selector === '.neatdm-only' || selector === '.motrixnext-only' || selector === '.gopeed-only') return [];
    return [];
  };

  Object.assign(popup.currentConfig, {
    downloaderType: 'aria2',
    aria2Silent: true,
    aria2CustomSaveEnabled: true,
  });
  popup.updateSettingsVisibility('aria2');

  assert.equal(customSaveToggle.disabled, false);
  assert.equal(customSaveToggle.checked, true);
  assert.equal(customSaveRow.classList.contains('settings-disabled'), false);
  assert.equal(saveLocationsRow.classList.contains('settings-hidden'), false);
});

test('settings controller collects every visible config field from the form', () => {
  const { context } = loadPopupSettingsRuntime();
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => ({}),
    setCurrentConfig() {},
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  context.document.getElementById('cfgDownloaderType').value = 'abdownload';
  context.document.getElementById('cfgRpc').value = 'http://127.0.0.1:6800/jsonrpc';
  context.document.getElementById('cfgSecret').value = 'secret';
  context.document.getElementById('cfgAria2Silent').checked = true;
  context.document.getElementById('cfgMotrixNextPort').value = '16888';
  context.document.getElementById('cfgMotrixNextSecret').value = 'motrix-secret';
  context.document.getElementById('cfgGopeedSilent').checked = true;
  context.document.getElementById('cfgLauncherPort').value = '17000';
  context.document.getElementById('cfgAbDownloadSilent').checked = true;
  context.document.getElementById('cfgAutoCapture').checked = true;
  context.document.getElementById('cfgMediaSniffingBlacklist').value = 'x.com,youtube.com';
  context.document.getElementById('cfgDownloadInterceptionBlacklist').value = 'web.telegram.org';
  context.document.getElementById('cfgExts').value = 'zip,mp4';
  context.document.getElementById('cfgSkipSmallDownloads').checked = true;
  context.document.getElementById('cfgSmallDownloadThresholdMb').value = '2.5';

  assert.deepEqual(JSON.parse(JSON.stringify(controller.collectSettingsFromForm())), {
    downloaderType: 'abdownload',
    language: 'auto',
    aria2Rpc: 'http://127.0.0.1:6800/jsonrpc',
    aria2Secret: 'secret',
    aria2Silent: true,
    aria2CustomSaveEnabled: false,
    aria2SaveLocations: [],
    motrixNextPort: '16888',
    motrixNextSecret: 'motrix-secret',
    gopeedApi: 'http://127.0.0.1:9999',
    gopeedToken: '',
    fluxdownUrl: 'http://127.0.0.1:17800',
    fluxdownToken: '',
    motrixSilent: false,
    gopeedSilent: true,
    externalLauncherName: 'AB DM',
    externalLauncherHost: 'localhost',
    externalLauncherPort: '17000',
    abDownloadSilent: true,
    autoCapture: true,
    mediaSniffingEnabled: false,
    mediaSniffingBlacklist: 'x.com,youtube.com',
    downloadInterceptionBlacklist: 'web.telegram.org',
    captureExtensions: 'zip,mp4',
    captureExtensionNotes: {},
    skipSmallDownloads: true,
    smallDownloadThresholdBytes: 2.5 * 1024 * 1024,
  });
});

test('settings reload preserves the RPC caret for unchanged and in-progress values', () => {
  const { context } = loadPopupSettingsRuntime();
  const rpcInput = context.document.getElementById('cfgRpc');
  const rpc = 'http://127.0.0.1:6800/jsonrpc';
  let storedValue = rpc;
  let assignments = 0;
  rpcInput.selectionStart = rpc.indexOf('6800') + 2;
  rpcInput.selectionEnd = rpcInput.selectionStart;
  Object.defineProperty(rpcInput, 'value', {
    configurable: true,
    get() { return storedValue; },
    set(value) {
      storedValue = String(value);
      assignments += 1;
      // Match Firefox's behavior when script assigns input.value.
      this.selectionStart = storedValue.length;
      this.selectionEnd = storedValue.length;
    },
  });
  let config = { aria2Rpc: rpc, aria2Secret: '' };
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => config,
    setCurrentConfig(next) { config = next; },
    getSavedConfig: () => config,
    setSavedConfig(next) { config = next; },
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  const caret = rpcInput.selectionStart;
  controller.loadSettings(config);

  assert.equal(assignments, 0);
  assert.equal(rpcInput.selectionStart, caret);
  assert.equal(rpcInput.selectionEnd, caret);

  storedValue = 'http://127.0.0.1:/jsonrpc';
  rpcInput.selectionStart = 'http://127.0.0.1:'.length;
  rpcInput.selectionEnd = rpcInput.selectionStart;
  context.document.activeElement = rpcInput;
  controller.loadSettings(config);

  assert.equal(assignments, 0);
  assert.equal(storedValue, 'http://127.0.0.1:/jsonrpc');
  assert.equal(rpcInput.selectionStart, 'http://127.0.0.1:'.length);
});

test('Safari removes small-download settings and does not persist their legacy values', async () => {
  const smallSettingRows = [
    { removed: false, remove() { this.removed = true; } },
    { removed: false, remove() { this.removed = true; } },
  ];
  const { context, sentMessages } = loadPopupSettingsRuntime({ smallDownloadSettingElements: smallSettingRows });
  let currentConfig = {
    downloaderType: 'aria2',
    skipSmallDownloads: true,
    smallDownloadThresholdBytes: 2.5 * 1024 * 1024,
  };
  const controller = context.PopupSettings.createSettingsController({
    hideSmallDownloadSettings: true,
    getCurrentConfig: () => currentConfig,
    setCurrentConfig(next) { currentConfig = next; },
    getSavedConfig: () => currentConfig,
    setSavedConfig(next) { currentConfig = next; },
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  controller.loadSettings(currentConfig);
  assert.deepEqual(smallSettingRows.map((row) => row.removed), [true, true]);
  assert.equal(Object.hasOwn(currentConfig, 'skipSmallDownloads'), false);
  assert.equal(Object.hasOwn(currentConfig, 'smallDownloadThresholdBytes'), false);

  controller.scheduleAutoSave(0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(Object.hasOwn(sentMessages.at(-1).config, 'skipSmallDownloads'), false);
  assert.equal(Object.hasOwn(sentMessages.at(-1).config, 'smallDownloadThresholdBytes'), false);
});

test('settings controller collects custom aria2 save locations in display order', () => {
  const { context } = loadPopupSettingsRuntime();
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => ({}),
    setCurrentConfig() {},
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  controller.bindSettingsEvents();
  context.document.getElementById('cfgAria2CustomSaveEnabled').checked = true;
  controller.renderSaveLocations([
    { name: '视频', path: '/downloads/video', color: '#007aff' },
    { name: '默认', path: '/downloads/default', color: '#ff9500' },
  ]);

  const config = controller.collectSettingsFromForm();
  assert.equal(config.aria2CustomSaveEnabled, true);
  assert.equal(context.document.getElementById('cfgAria2SaveLocations').querySelector('.save-location-default-badge').textContent, '默认');
  assert.deepEqual(JSON.parse(JSON.stringify(config.aria2SaveLocations)), [
    { name: '视频', path: '/downloads/video', color: '#007aff' },
    { name: '默认', path: '/downloads/default', color: '#ff9500' },
  ]);
});

test('settings controller updates save location color from built-in palette swatches', () => {
  const { context, listenersById } = loadPopupSettingsRuntime();
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => ({}),
    setCurrentConfig() {},
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  controller.bindSettingsEvents();
  context.document.getElementById('cfgAria2CustomSaveEnabled').checked = true;
  controller.renderSaveLocations([
    { name: '默认', path: '/downloads/default', color: '#ff9500' },
  ]);

  const list = context.document.getElementById('cfgAria2SaveLocations');
  const blueSwatch = list.querySelectorAll('.save-location-swatch')
    .find((swatch) => swatch.dataset.color === '#007aff');
  assert.ok(blueSwatch);

  for (const handler of listenersById.get('cfgAria2SaveLocations')?.click || []) {
    handler({ target: blueSwatch });
  }

  assert.equal(list.querySelector('.save-location-color').value, '#007aff');
  assert.deepEqual(JSON.parse(JSON.stringify(controller.collectSettingsFromForm().aria2SaveLocations)), [
    { name: '默认', path: '/downloads/default', color: '#007aff' },
  ]);
});

test('settings controller keeps custom aria2 save locations when silent downloads are enabled', () => {
  const { context } = loadPopupSettingsRuntime();
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => ({}),
    setCurrentConfig() {},
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  context.document.getElementById('cfgAria2Silent').checked = true;
  context.document.getElementById('cfgAria2CustomSaveEnabled').checked = true;
  controller.renderSaveLocations([
    { name: '默认', path: '/downloads/default', color: '#ff9500' },
  ]);

  const config = controller.collectSettingsFromForm();
  assert.equal(config.aria2Silent, true);
  assert.equal(config.aria2CustomSaveEnabled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(config.aria2SaveLocations)), [
    { name: '默认', path: '/downloads/default', color: '#ff9500' },
  ]);
});

test('settings load defaults keep MotrixNext port and autosave secret fields', async () => {
  const { context, listenersById, sentMessages } = loadPopupSettingsRuntime();
  let currentConfig = {
    downloaderType: 'aria2',
    language: 'auto',
    aria2Rpc: 'http://localhost:6800/jsonrpc',
    motrixNextPort: '29110',
    motrixNextSecret: '',
    gopeedApi: 'http://127.0.0.1:9999',
    externalLauncherHost: 'legacy-host',
    externalLauncherPort: '15151',
    autoCapture: true,
    mediaSniffingEnabled: false,
    mediaSniffingBlacklist: 'x.com,youtube.com',
    downloadInterceptionBlacklist: 'web.telegram.org',
    smallDownloadThresholdBytes: 1048576,
  };
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => currentConfig,
    setCurrentConfig(next) {
      currentConfig = next;
    },
    getSavedConfig: () => currentConfig,
    setSavedConfig(next) {
      currentConfig = next;
    },
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  controller.loadSettings({});
  assert.equal(context.document.getElementById('cfgMotrixNextPort').value, '29110');
  assert.equal(context.document.getElementById('cfgGopeedApi').value, 'http://127.0.0.1:9999');
  assert.equal(context.document.getElementById('cfgLauncherPort').value, '15151');
  assert.equal(context.document.getElementById('cfgMediaSniffingBlacklist').value, 'x.com,youtube.com');
  assert.equal(context.document.getElementById('cfgDownloadInterceptionBlacklist').value, 'web.telegram.org');
  assert.equal(currentConfig.externalLauncherHost, 'localhost');

  controller.bindSettingsEvents();
  context.document.getElementById('cfgDownloaderType').value = 'motrixnext';
  context.document.getElementById('cfgMotrixNextPort').value = '16888';
  context.document.getElementById('cfgMotrixNextSecret').value = 'motrix-secret';
  for (const handler of listenersById.get('cfgMotrixNextSecret')?.change || []) {
    handler({ target: context.document.getElementById('cfgMotrixNextSecret') });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(sentMessages.at(-1).config.motrixNextPort, '16888');
  assert.equal(sentMessages.at(-1).config.motrixNextSecret, 'motrix-secret');
  assert.equal(sentMessages.at(-1).config.gopeedApi, 'http://127.0.0.1:9999');
  assert.equal(sentMessages.at(-1).config.externalLauncherPort, '15151');
});

test('all editable settings fields trigger autosave on change', async () => {
  const { context, listenersById, sentMessages } = loadPopupSettingsRuntime();
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => ({}),
    setCurrentConfig() {},
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  controller.bindSettingsEvents();

  const applyChange = async (id, value, type = 'value') => {
    const el = context.document.getElementById(id);
    if (type === 'checked') el.checked = value;
    else el.value = value;
    for (const handler of listenersById.get(id)?.change || []) {
      handler({ target: el, currentTarget: el });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    return sentMessages.at(-1);
  };

  assert.equal((await applyChange('cfgDownloaderType', 'neatdm')).type, 'SAVE_CONFIG');
  assert.equal((await applyChange('cfgRpc', 'http://127.0.0.1:6800/jsonrpc')).config.aria2Rpc, 'http://127.0.0.1:6800/jsonrpc');
  assert.equal((await applyChange('cfgSecret', 'new-secret')).config.aria2Secret, 'new-secret');
  assert.equal((await applyChange('cfgAria2Silent', true, 'checked')).config.aria2Silent, true);
  assert.equal((await applyChange('cfgAria2CustomSaveEnabled', true, 'checked')).config.aria2CustomSaveEnabled, true);
  assert.equal((await applyChange('cfgMotrixNextPort', '16888')).config.motrixNextPort, '16888');
  assert.equal((await applyChange('cfgMotrixNextSecret', 'motrix-secret')).config.motrixNextSecret, 'motrix-secret');
  assert.equal((await applyChange('cfgGopeedSilent', true, 'checked')).config.gopeedSilent, true);
  assert.equal((await applyChange('cfgMotrixSilent', true, 'checked')).config.motrixSilent, true);
  assert.equal((await applyChange('cfgLauncherPort', '17000')).config.externalLauncherPort, '17000');
  assert.equal((await applyChange('cfgSmallDownloadThresholdMb', '2')).config.smallDownloadThresholdBytes, 2 * 1024 * 1024);
  assert.equal((await applyChange('cfgAutoCapture', true, 'checked')).config.autoCapture, true);
  assert.equal((await applyChange('cfgMediaSniffingEnabled', true, 'checked')).config.mediaSniffingEnabled, true);
  assert.equal((await applyChange('cfgSkipSmallDownloads', true, 'checked')).config.skipSmallDownloads, true);
  assert.equal((await applyChange('cfgAbDownloadSilent', true, 'checked')).config.abDownloadSilent, true);
});

test('file types can be searched, added, removed and reset alongside the blacklists', async () => {
  const { context, listenersById, sentMessages } = loadPopupSettingsRuntime();
  const extensionDefaults = 'zip,rar,7z,exe,esd,@volume-7z,@volume-zip,@volume-z,@volume-r';
  const mediaDefaults = 'x.com,youtube.com';
  const interceptionDefaults = 'web.telegram.org';
  const controller = context.PopupSettings.createSettingsController({
    defaultCaptureExtensions: extensionDefaults,
    defaultMediaSniffingBlacklist: mediaDefaults,
    defaultDownloadInterceptionBlacklist: interceptionDefaults,
    getCurrentConfig: () => ({}),
    setCurrentConfig() {},
    getCurrentState: () => ({ tasks: {}, pending: {} }),
    getLoading: () => false,
    setLoading() {},
    getAutoSaveTimer: () => null,
    setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null,
    setSaveFeedbackTimer() {},
    syncGlobals() {},
    updateSettingsVisibility() {},
    updateDynamicLabels() {},
    renderTasks() {},
    requestAutoConnectionCheck() {},
  });

  controller.bindSettingsEvents();
  context.document.getElementById('cfgExts').value = '*';
  context.document.getElementById('restoreDefaultCaptureExtensionsBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(context.document.getElementById('cfgExts').value, extensionDefaults);
  assert.equal(sentMessages.at(-1).config.captureExtensions, extensionDefaults);

  const search = context.document.getElementById('captureTypesSearch');
  const list = context.document.getElementById('captureTypesList');
  const add = context.document.getElementById('captureTypesAdd');
  const searchFor = (value) => {
    search.value = value;
    for (const handler of listenersById.get('captureTypesSearch').input) handler();
  };

  searchFor('.ZIP');
  assert.equal(list.children.length, 3);
  assert.equal(list.children[0].children[1].textContent, 'ZIP 压缩包');
  assert.equal(list.children[1].children[0].textContent, '.zip.001–.zip.999');
  assert.equal(list.children[2].children[0].textContent, '.z01–.z99');
  assert.equal(add.hidden, true);

  for (const [query, label, parent] of [
    ['.7z.023', '.7z.001–.7z.999', '.7z'],
    ['Z27', '.z01–.z99', '.zip'],
    ['r00', '.r00–.r99', '.rar'],
  ]) {
    searchFor(query);
    assert.equal(list.children.length, 1);
    assert.equal(list.children[0].children[0].textContent, label);
    assert.equal(list.children[0].children[1].textContent, parent.slice(1).toUpperCase() + ' 分卷');
    assert.equal(list.children[0].children[2].textContent, '×');
    assert.equal(add.hidden, true);
  }

  searchFor('.WEBP');
  assert.equal(list.children.length, 0);
  assert.equal(add.hidden, false);
  add.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensions, extensionDefaults + ',webp');

  const note = context.document.getElementById('captureTypeNote');
  const noteField = context.document.getElementById('captureTypeNoteField');
  assert.equal(noteField.hidden, true);
  searchFor('foo');
  assert.equal(noteField.hidden, false);
  note.maxLength = 14;
  note.value = '项目备份文件按日期归档自动保存';
  const savedNote = '项目备份文件按日期归档自动保';
  add.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensionNotes.foo, savedNote);
  controller.loadSettings(sentMessages.at(-1).config);

  searchFor('项目备份');
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[1].textContent, savedNote);
  list.children[0].children[2].click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensionNotes.foo, undefined);

  const configField = context.document.getElementById('cfgExts');
  configField.value = 'zip';
  searchFor('');
  list.children[0].children[2].click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensions, '!');
  assert.equal(list.children.length, 0);

  configField.value = 'zip,@volume-z';
  searchFor('.z12');
  list.children[0].children[2].click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensions, 'zip');
  assert.equal(list.children[0].children[1].textContent, 'ZIP 分卷 · 未添加');
  assert.match(add.textContent, /\.z01/);
  add.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensions, 'zip,@volume-z');
  searchFor('.zip');
  list.children[0].children[2].click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.captureExtensions, '@volume-z');
  searchFor('.z12');
  assert.equal(list.children[0].children[1].textContent, 'ZIP 分卷');
  assert.equal(add.hidden, true);

  configField.value = '';
  searchFor('.r00');
  assert.equal(list.children[0].children[1].textContent, '分卷 · 已由全部后缀覆盖');
  assert.equal(add.hidden, true);
  searchFor('*');
  assert.equal(list.children.length, 1);
  assert.equal(add.hidden, true);


  context.document.getElementById('cfgMediaSniffingBlacklist').value = '*';
  context.document.getElementById('restoreDefaultMediaSniffingBlacklistBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(context.document.getElementById('cfgMediaSniffingBlacklist').value, mediaDefaults);
  assert.equal(sentMessages.at(-1).config.mediaSniffingBlacklist, mediaDefaults);

  const searchBlacklist = (id, value) => {
    context.document.getElementById(id + 'Search').value = value;
    for (const handler of listenersById.get(id + 'Search').input) handler();
  };
  const mediaId = 'cfgMediaSniffingBlacklist';
  searchBlacklist(mediaId, '*');
  context.document.getElementById(mediaId + 'Add').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.mediaSniffingBlacklist, mediaDefaults + ',*');
  searchBlacklist(mediaId, '*');
  const mediaList = context.document.getElementById(mediaId + 'List');
  assert.equal(mediaList.children[0].children[0].textContent, '所有网站');
  mediaList.children[0].children[1].click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.mediaSniffingBlacklist, mediaDefaults);

  context.document.getElementById('cfgDownloadInterceptionBlacklist').value = 'example.com';
  context.document.getElementById('restoreDefaultDownloadInterceptionBlacklistBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(context.document.getElementById('cfgDownloadInterceptionBlacklist').value, interceptionDefaults);
  assert.equal(sentMessages.at(-1).config.downloadInterceptionBlacklist, interceptionDefaults);

  const downloadId = 'cfgDownloadInterceptionBlacklist';
  const longDomain = 'long-download-subdomain.internal-files.example.com';
  searchBlacklist(downloadId, 'https://' + longDomain.toUpperCase() + '/files/a,b?label=x;y');
  const addDomain = context.document.getElementById(downloadId + 'Add');
  assert.equal(addDomain.hidden, false);
  addDomain.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentMessages.at(-1).config.downloadInterceptionBlacklist, interceptionDefaults + ',' + longDomain);

  searchBlacklist(downloadId, longDomain);
  assert.equal(addDomain.hidden, true);
  const downloadList = context.document.getElementById(downloadId + 'List');
  assert.equal(downloadList.children.length, 1);
  assert.equal(downloadList.children[0].children[0].textContent, longDomain);
});


test('popup profiles retain edits when switching and deleting, and load remote changes', () => {
  const { context, listenersById } = loadPopupSettingsRuntime();
  // Match the custom picker's sync: it also writes the native value carrier.
  context.syncAria2ProfilePicker = (value) => {
    context.document.getElementById('cfgAria2Profile').value = value;
  };
  let config = { aria2Rpc: 'http://localhost:6800/jsonrpc', aria2Secret: 'local-secret' };
  const controller = context.PopupSettings.createSettingsController({
    getCurrentConfig: () => config, setCurrentConfig: (next) => { config = next; },
    getCurrentState: () => ({ tasks: {}, pending: {} }), getLoading: () => true,
    setLoading() {}, getAutoSaveTimer: () => null, setAutoSaveTimer() {},
    getSaveFeedbackTimer: () => null, setSaveFeedbackTimer() {}, syncGlobals() {},
    updateSettingsVisibility() {}, updateDynamicLabels() {}, renderTasks() {},
  });
  const get = (id) => context.document.getElementById(id);
  const fire = (id, type) => { for (const handler of listenersById.get(id)?.[type] || []) handler({ target: get(id) }); };
  controller.loadSettings(config);
  controller.bindSettingsEvents();
  fire('addAria2ProfileBtn', 'click');
  get('cfgAria2ProfileName').value = 'NAS';
  get('cfgRpc').value = 'http://nas.local:6800/jsonrpc';
  get('cfgSecret').value = 'nas-secret';
  const nas = controller.collectSettingsFromForm();
  assert.equal(nas.aria2Profiles.length, 2);
  assert.equal(nas.aria2Profiles[1].name, 'NAS');
  get('cfgAria2Profile').value = 'default';
  fire('cfgAria2Profile', 'change');
  assert.equal(get('cfgSecret').value, 'local-secret');
  assert.equal(controller.collectSettingsFromForm().aria2ActiveProfileId, 'default');
  get('cfgAria2Profile').value = nas.aria2ActiveProfileId;
  fire('cfgAria2Profile', 'change');
  assert.equal(get('cfgRpc').value, 'http://nas.local:6800/jsonrpc');
  fire('deleteAria2ProfileBtn', 'click');
  assert.equal(controller.collectSettingsFromForm().aria2Profiles.length, 1);
  assert.equal(get('deleteAria2ProfileBtn').disabled, true);
  controller.loadSettings(nas);
  assert.equal(get('cfgAria2ProfileName').value, 'NAS');
  assert.equal(get('cfgSecret').value, 'nas-secret');
});

test('Motrix uses the smart merge controls and sends the selected pair and format', async () => {
  const pageUrl = 'https://example.com/watch';
  const video = { id: 'video', kind: 'video', duration: 60, width: 1280, height: 720,
    filename: 'movie.mp4', resourceUrl: 'https://cdn.example.com/video.mp4', pageUrl };
  const audio = { id: 'audio', kind: 'audio', duration: 60,
    filename: 'track.m4a', resourceUrl: 'https://cdn.example.com/audio.m4a', pageUrl };
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'motrix' }, media: { 1: [video, audio] } },
    tabUrl: pageUrl,
    messageResponses: { ADD_MOTRIX_MEDIA_MERGE: { ok: true, gid: 'merged' } },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  const { document } = popup;
  const cards = document.getElementById('mediaList').children;
  const checkbox = cards[0].querySelector('[data-select-media-id]');
  checkbox.checked = true;
  checkbox._listeners.change[0]();
  assert.equal(cards[1].querySelector('[data-select-media-id]').checked, true);
  const button = document.getElementById('mergeRayburstMediaBtn');
  assert.equal(button.disabled, false);
  document.getElementById('rayburstMergeFilename').value = 'my movie';
  document.getElementById('rayburstMergeFormat').value = 'mkv';
  button.click();
  const message = popup.chrome._sentMessages.findLast(item => item?.type === 'ADD_MOTRIX_MEDIA_MERGE');
  assert.deepEqual(JSON.parse(JSON.stringify(message)), {
    type: 'ADD_MOTRIX_MEDIA_MERGE', ids: ['video', 'audio'], filename: 'my movie', format: 'mkv',
  });
});

test('FluxDown submits the selected pair and leaves the output format to FluxDown', async () => {
  const pageUrl = 'https://example.com/watch';
  const video = { id: 'video', kind: 'video', duration: 60, width: 1280, height: 720,
    filename: 'movie.mp4', resourceUrl: 'https://cdn.example.com/video.mp4', pageUrl };
  const audio = { id: 'audio', kind: 'audio', duration: 60,
    filename: 'track.m4a', resourceUrl: 'https://cdn.example.com/audio.m4a', pageUrl };
  const popup = loadPopupRuntime({
    state: { config: { downloaderType: 'fluxdown' }, media: { 1: [video, audio] } },
    tabUrl: pageUrl,
    messageResponses: { ADD_FLUXDOWN_MEDIA_MERGE: { ok: true } },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  const { document } = popup;
  const cards = document.getElementById('mediaList').children;
  const checkbox = cards[0].querySelector('[data-select-media-id]');
  checkbox.checked = true;
  checkbox._listeners.change[0]();
  assert.equal(cards[1].querySelector('[data-select-media-id]').checked, true);
  const button = document.getElementById('mergeRayburstMediaBtn');
  assert.equal(button.disabled, false);
  document.getElementById('rayburstMergeFilename').value = 'my movie.mkv';
  assert.equal(document.getElementById('rayburstMergeFormatPicker').hidden, true);
  assert.equal(document.getElementById('fluxdownMergeFormatHint').hidden, false);
  assert.equal(popup.chrome._sentMessages.some(item => item?.type === 'ADD_FLUXDOWN_MEDIA_MERGE'), false);
  button.click();
  const message = popup.chrome._sentMessages.findLast(item => item?.type === 'ADD_FLUXDOWN_MEDIA_MERGE');
  assert.deepEqual(JSON.parse(JSON.stringify(message)), {
    type: 'ADD_FLUXDOWN_MEDIA_MERGE', ids: ['video', 'audio'], filename: 'my movie.mkv',
  });
});

for (const [provider, label] of [['motrix', 'Motrix'], ['motrixnext', 'Rayburst']]) {
  test(`${label} matches Bilibili CDN tracks in either direction before durations are available`, async () => {
    const pageUrl = 'https://www.bilibili.com/video/example';
    const tracks = [
      { id: 'video', kind: 'video', cid: '336643049', suffix: '_x2', representation: '30077', host: 'upos-sz-estgcos' },
      { id: 'audio', kind: 'audio', cid: '336643049', suffix: '', representation: '30232', host: 'upos-sz-mirrorcos' },
      { id: 'other-audio', kind: 'audio', cid: '44049433956', suffix: '_qe1', representation: '30232', host: 'upos-sz-mirrorcos' },
      { id: 'other-video', kind: 'video', cid: '44049433956', suffix: '_qe1', representation: '100026', host: 'upos-sz-mirrorhw' },
    ].map(({ id, kind, cid, suffix, representation, host }) => ({
      id, kind, pageUrl, metadataProbed: true,
      filename: `${cid}${suffix}-1-${representation}.m4s`,
      resourceUrl: `https://${host}.bilivideo.com/upgcxcode/55/39/${cid}/${cid}${suffix}-1-${representation}.m4s?token=signed`,
    }));
    const popup = loadPopupRuntime({
      state: { config: { downloaderType: provider }, media: { 1: tracks } },
      tabUrl: pageUrl,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    const cards = popup.document.getElementById('mediaList').children;
    const checkbox = index => cards[index].querySelector('[data-select-media-id]');
    const select = (index, checked) => {
      checkbox(index).checked = checked;
      checkbox(index)._listeners.change[0]();
    };
    const mergeButton = popup.document.getElementById('mergeRayburstMediaBtn');

    for (const [anchor, companion] of [[0, 1], [1, 0], [2, 3], [3, 2]]) {
      select(anchor, true);
      assert.equal(checkbox(companion).checked, true);
      for (const index of cards.keys()) {
        assert.equal(checkbox(index).checked, index === anchor || index === companion);
      }
      assert.equal(mergeButton.disabled, false);
      select(anchor, false);
      assert.equal(checkbox(companion).checked, false);
    }
  });
}

for (const provider of ['motrix', 'motrixnext']) {
  test(`${provider} matches opaque Bilibili tracks using player groups and deduplicates mirrors`, async () => {
    const pageUrl = 'https://www.bilibili.com/video/example';
    const media = [
      ['video', 'video', 'one.bilivideo.com', 'player:1', 1],
      ['audio', 'audio', 'one.bilivideo.com', 'player:1', 2],
      ['mirror', 'audio', 'other.bilivideo.cn', 'player:1', 2],
      ['another', 'audio', 'one.bilivideo.com', 'player:2', 3],
    ].map(([id, kind, host, group, representation]) => ({
      id, kind, pageUrl, group, representation, metadataProbed: true,
      resourceUrl: `https://${host}/opaque/${id}?signed=123`,
    }));
    let playerDataReady = false;
    const popup = loadPopupRuntime({
      state: { config: { downloaderType: provider }, media: { 1: media } },
      tabUrl: pageUrl,
      tabMessageResponse: (_tabId, message) => ({
        url: pageUrl,
        playerTracks: playerDataReady ? media
          .filter(item => message.trackUrls?.includes(item.resourceUrl))
          .map(({ resourceUrl, group, kind, representation }) => [resourceUrl, group, kind, representation]) : [],
      }),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    const cards = popup.document.getElementById('mediaList').children;
    const checkbox = index => cards[index].querySelector('[data-select-media-id]');
    const select = (index, checked) => {
      checkbox(index).checked = checked;
      checkbox(index)._listeners.change[0]();
    };
    const mergeButton = popup.document.getElementById('mergeRayburstMediaBtn');
    select(0, true);
    assert.equal(mergeButton.disabled, true);
    playerDataReady = true;
    await popup.refreshRayburstPageTitle();
    assert.equal(checkbox(1).checked, true);
    assert.equal(checkbox(2).checked, false);
    assert.equal(checkbox(3).checked, false);
    assert.equal(mergeButton.disabled, false);

    select(0, false);
    select(2, true);
    assert.equal(checkbox(0).checked, true);
    assert.equal(checkbox(1).checked, false);
    assert.equal(checkbox(3).checked, false);
    assert.equal(mergeButton.disabled, false);
  });
}

test('FluxDown uses the supplied provider icon and tests the current form settings', () => {
  const popup = loadPopupRuntime();
  const logo = popup.getHeaderLogoSrc({ downloaderType: 'fluxdown' });
  assert.equal(logo, 'assets/provider-icons/fluxdown.png');
  assert.ok(fs.existsSync(path.join(__dirname, '..', logo)));

  popup.document.getElementById('cfgDownloaderType').value = 'fluxdown';
  popup.document.getElementById('cfgFluxdownUrl').value = 'http://localhost:17801';
  popup.document.getElementById('cfgFluxdownToken').value = 'live-key';
  popup.document.getElementById('testFluxdownBtn').click();
  const message = popup.chrome._sentMessages.findLast((entry) => entry?.type === 'TEST_CONNECTION');
  const { config } = message;
  assert.equal(config.downloaderType, 'fluxdown');
  assert.equal(config.fluxdownUrl, 'http://localhost:17801');
  assert.equal(config.fluxdownToken, 'live-key');
});

test('FLV metadata in Chrome uses the capped source probe without a native playback fallback', async () => {
  for (const tabMessageResponse of [{ ok: true, width: 1080, height: 1920 }, { ok: false }]) {
    const popup = loadPopupRuntime({
      tabMessageResponse,
      scriptingExecuteScript: () => { throw new Error('FLV must not use the regular probe'); },
    });
    const card = popup.document.createElement('div');
    popup.loadMediaMetadata({
      id: 'flv', tabId: 7, kind: 'video', mime: 'video/x-flv',
      resourceUrl: 'https://cdn.example.com/live.flv',
    }, card);
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(popup.chrome._tabMessages[0].message.probeFlv, true);
    const messages = popup.chrome._sentMessages;
    assert.equal(messages.some((message) => message?.type === 'PREPARE_MEDIA_METADATA_BATCH'), false);
    const update = messages.find((message) => message?.type === 'UPDATE_MEDIA_METADATA');
    assert.equal(update.metadataFailed, !tabMessageResponse.ok);
    assert.equal('duration' in update || 'isLive' in update, false);
    if (tabMessageResponse.ok) assert.deepEqual([update.width, update.height, update.metadataProbed], [1080, 1920, true]);
  }
});

test('live FLV cards omit size while on-demand FLV retains it', () => {
  const popup = loadPopupRuntime();
  const media = { id: 'flv', filename: 'video.flv', kind: 'video', width: 1088, height: 1920, size: 1024 };
  const labels = { durationText: '', resolutionText: '1088×1920', iconSrc: '', displayFilename: media.filename };
  const facts = (isLive) => popup.createMediaCard({ ...media, isLive }, labels)
    .querySelectorAll('.media-fact').map((entry) => entry.children.at(-1).textContent);
  assert.deepEqual(facts(undefined), ['1088×1920']);
  assert.deepEqual(facts(true), ['1088×1920']);
  assert.equal(facts(false).length, 2);
  assert.match(facts(false)[0], /KB/);
});

test('FLV preview is disabled in Chrome and Safari while copy and send remain enabled', async () => {
  const items = [
    { id: 'flv', resourceUrl: 'https://cdn.example/live.FLV?auth=x', filename: 'live.flv', mime: 'video/x-flv' },
    { id: 'flvMime', resourceUrl: 'https://cdn.example/live.xs', filename: 'live.xs', mime: 'video/x-flv; charset=binary' },
    { id: 'mp4', resourceUrl: 'https://cdn.example/file.mp4?note=.flv', filename: 'file.mp4', mime: 'video/mp4' },
  ].map((item) => ({ ...item, tabId: 1, kind: 'video', width: 1088, height: 1920, metadataProbed: true }));
  for (const runtimeUrl of ['chrome-extension://test/', 'safari-web-extension://test/']) {
    const popup = loadPopupRuntime({ runtimeUrl, state: { media: { 1: items } } });
    await popup.refreshAll();
    const cards = popup.document.getElementById('mediaList').children;
    assert.equal(cards.length, 3);
    for (const card of cards.slice(0, 2)) {
      const button = card.querySelector('.media-preview-toggle');
      assert.equal(button.disabled, true);
      assert.match(button.textContent, /FLV/);
      assert.equal(card.querySelector('.media-icon')._listeners.mouseenter, undefined);
      assert.ok(card.querySelector('[data-copy-url]').dataset.copyUrl);
      assert.equal(Boolean(card.querySelector('.media-send-btn').disabled), false);
      button.click();
    }
    assert.equal(popup.chrome._createdTabs.length, 0);
    const mp4 = cards[2].querySelector('.media-preview-toggle');
    assert.equal(Boolean(mp4.disabled), false);
    mp4.click();
    assert.equal(popup.chrome._createdTabs.length, 1);
    assert.match(popup.chrome._createdTabs[0].url, /id=mp4$/);
  }
});

test('Instagram names separate tracks and uses the shared post name for merged output', () => {
  const popup = loadPopupRuntime();
  const base = '@example - Morning [abc_123]';
  const video = { id: 'v', kind: 'video', filename: 'v.mp4', mime: 'video/mp4', pageTitle: 'Instagram',
    resourceUrl: 'https://scontent.cdninstagram.com/v.mp4', trackBasename: base };
  const audio = { ...video, id: 'a', kind: 'audio', resourceUrl: 'https://scontent.cdninstagram.com/a.mp4' };
  assert.equal(popup.getMediaDisplayFilename(video), base + ' - video');
  assert.equal(popup.getMediaDownloadFilename(video), base + ' - video.mp4');
  assert.equal(popup.getMediaDownloadFilename(audio), base + ' - audio.m4a');
  assert.equal(popup.rayburstDefaultMergeBasename([video, audio]), base);
});

test('downloader change saves synchronously and ignores older save acknowledgements', async () => {
  const popup = loadPopupRuntime({ state: { config: { downloaderType: 'aria2' } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const saves = [];
  popup.chrome.runtime.sendMessage = (msg, callback) => {
    if (msg.type === 'SAVE_CONFIG') saves.push({ msg, callback });
  };
  const select = popup.document.getElementById('cfgDownloaderType');
  for (const value of ['gopeed', 'fluxdown']) {
    select.value = value;
    select._listeners.change.forEach((listener) => listener({ target: select }));
    assert.equal(saves.at(-1).msg.config.downloaderType, value);
  }
  popup.renderState({ config: { downloaderType: 'gopeed' } });
  assert.equal(select.value, 'fluxdown');
  saves[1].callback({ ok: true });
  saves[0].callback({ ok: true });
  assert.equal(popup.currentConfig.downloaderType, 'fluxdown');
});

test('failed switch restores the last committed downloader even after overlapping saves', async () => {
  const popup = loadPopupRuntime({ state: { config: { downloaderType: 'aria2' } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const callbacks = [];
  popup.chrome.runtime.sendMessage = (msg, callback) => {
    if (msg.type === 'SAVE_CONFIG') callbacks.push(callback);
  };
  const select = popup.document.getElementById('cfgDownloaderType');
  for (const value of ['gopeed', 'fluxdown']) {
    select.value = value;
    select._listeners.change.forEach((listener) => listener({ target: select }));
  }
  callbacks[0]({ ok: true });
  callbacks[1]({ ok: false, downloaderType: 'gopeed' });
  assert.equal(select.value, 'gopeed');
  assert.equal(popup.currentConfig.downloaderType, 'gopeed');
  assert.match(popup.document.getElementById('toast').textContent, /保存失败/);
});
