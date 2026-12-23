const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const safariBackgroundPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink Extension',
  'Resources',
  'background.js'
);
const safariViewControllerPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink',
  'ViewController.swift'
);
const safariAppDelegatePath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink',
  'AppDelegate.swift'
);
const safariHostMainHtmlPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink',
  'Resources',
  'Base.lproj',
  'Main.html'
);
const safariHostScriptPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink',
  'Resources',
  'Script.js'
);
const safariPopupPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink Extension',
  'Resources',
  'popup.js'
);
const safariPopupAppPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink Extension',
  'Resources',
  'popup-app.js'
);
const safariPopupHtmlPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink Extension',
  'Resources',
  'popup.html'
);
const safariHandlerPath = path.join(
  __dirname,
  '..',
  'safari',
  'Downlink',
  'Downlink Extension',
  'SafariWebExtensionHandler.swift'
);

function readSafariBackground() {
  return fs.readFileSync(safariBackgroundPath, 'utf8');
}

test('Safari bridge styles cover every frame where the bridge script can render', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(safariBackgroundPath), 'manifest.json'), 'utf8'));
  const bridgeStyles = manifest.content_scripts.find((entry) => entry.css?.includes('bridge-status.css'));
  const bridgeScript = manifest.content_scripts.find((entry) => entry.js?.includes('content-script.js'));

  assert.ok(bridgeStyles);
  assert.ok(bridgeScript);
  assert.equal(bridgeScript.all_frames, true);
  assert.equal(bridgeStyles.all_frames, bridgeScript.all_frames);
  assert.equal(bridgeStyles.run_at, 'document_start');
  assert.deepEqual(bridgeStyles.matches, ['http://127.0.0.1/downlink-dnr/*']);
  const stylesheetAccess = manifest.web_accessible_resources.find((entry) => entry.resources.includes('bridge-status.css'));
  assert.deepEqual(stylesheetAccess.matches, ['http://127.0.0.1/*']);
  const host = fs.readFileSync(safariAppDelegatePath, 'utf8');
  assert.match(host, /default-src 'none'; style-src safari-web-extension:; img-src safari-web-extension:/);
});

test('Safari sends local downloader HTTP requests through the native loopback bridge', () => {
  const background = readSafariBackground();
  const handler = fs.readFileSync(safariHandlerPath, 'utf8');
  assert.match(background, /async function safariLocalServiceFetch/);
  assert.match(background, /'127\.0\.0\.1', 'localhost', '\[::1\]'/);
  assert.match(background, /type: 'LOCAL_HTTP_REQUEST'/);
  assert.match(background, /fetchRequest: safariLocalServiceFetch/);
  assert.match(handler, /LOCAL_HTTP_REQUEST/);
  assert.match(handler, /"127\.0\.0\.1", "localhost", "::1"/);
});

function loadSafariRedirectPatternBuilder(localRules) {
  const source = readSafariBackground();
  const functionSource = source.slice(
    source.indexOf('let appSafariRules;'),
    source.indexOf('function isSafariDnrDownloadCandidate')
  );
  const context = {
    ConfigDefaults: require('../lib/config-defaults.js'),
    ArchiveVolumes: require('../lib/archive-volumes.js'),
  };
  vm.runInNewContext(
    `${functionSource}; this.buildPatterns = buildSafariDownloadRedirectPatterns;
     this.setLocalRules = (rules) => { appSafariRules = rules; };`,
    context
  );
  context.setLocalRules(localRules);
  return context.buildPatterns;
}

function loadSafariBridgeMessageValidator() {
  const source = readSafariBackground();
  const functionSource = source.slice(
    source.indexOf('function safariLocalBridgeTargetUrl'),
    source.indexOf('function isSafariLocalBridgeNavigationUrl')
  );
  const context = { URL };
  vm.runInNewContext(`${functionSource}; this.validate = isValidSafariLocalBridgeMessageContext;`, context);
  return context.validate;
}

function loadSafariBadgeUpdater(badgeError, synchronouslyThrowingOperation = '') {
  const source = readSafariBackground();
  const functionSource = source.slice(
    source.indexOf('function observeTabScopedActionCall'),
    source.indexOf('function getActiveTabs')
  );
  const calls = [];
  const warnings = [];
  const rejectBadgeUpdate = (operation, payload) => {
    calls.push({ operation, payload });
    if (operation === synchronouslyThrowingOperation) throw new Error(badgeError);
    return Promise.reject(new Error(badgeError));
  };
  const context = {
    config: { autoCapture: true },
    youTubePageTabs: new Set(),
    shared: { supportsYouTubePageDownload: () => false },
    chrome: {
      action: {
        setBadgeBackgroundColor: (payload) => rejectBadgeUpdate('setBadgeBackgroundColor', payload),
        setBadgeTextColor: (payload) => rejectBadgeUpdate('setBadgeTextColor', payload),
        setBadgeText: (payload) => rejectBadgeUpdate('setBadgeText', payload),
      },
    },
    console: {
      warn(...args) {
        warnings.push(args);
      },
    },
  };
  vm.runInNewContext(`${functionSource}; this.updateBadge = updateActionBadgeForTab;`, context);
  return { updateBadge: context.updateBadge, calls, warnings };
}

test('Safari disabled badge uses ASCII text', () => {
  const source = readSafariBackground();
  assert.match(source, /isCaptureDisabled \? 'OFF'/);
  assert.doesNotMatch(source, /isCaptureDisabled \? '✕'/);
});

test('Safari media tasks preserve stream metadata for Rayburst', () => {
  const source = readSafariBackground();
  const handler = source.slice(
    source.indexOf("case 'ADD_MEDIA_TASK'"),
    source.indexOf("case 'GET_MEDIA_ITEM'")
  );
  assert.match(handler, /kind: media\.kind \|\| ''/);
  assert.match(handler, /streamProtocol: media\.streamProtocol \|\| ''/);
  assert.match(handler, /isLive: typeof media\.isLive === 'boolean' \? media\.isLive : undefined/);
  assert.match(handler, /pageTitle: media\.pageTitle \|\| ''/);
  assert.match(handler, /taskOrigin: 'media-sniffing'/);
  assert.match(handler, /motrixNextConnectionConfig: msg\.connectionConfig/);
  const sendWrapper = source.slice(
    source.indexOf('async function hydrateSafariTaskRequestContext'),
    source.indexOf('async function pollTasks')
  );
  assert.match(sendWrapper, /await getCookieHeaderForUrl\(taskInfo\.url\)/);
  assert.match(sendWrapper, /if \(cookieHeader\) headers\.cookie = cookieHeader/);
  assert.match(sendWrapper, /headers\['user-agent'\] = navigator\.userAgent/);
  assert.match(sendWrapper, /sendTaskToDownloader\(hydratedTaskInfo, extraOpts, providerContext\)/);
});

test('Safari FluxDown can recover the verified Bilibili source without sending the page path or query', async () => {
  const source = readSafariBackground();
  const helper = source.slice(
    source.indexOf('async function getSafariFluxdownBilibiliSourceOrigin'),
    source.indexOf('async function hydrateSafariTaskRequestContext')
  );
  let tabUrl = 'https://www.bilibili.com/video/BVtest/?token=private';
  const chrome = { tabs: { get: async () => ({ url: tabUrl }) } };
  const getSource = vm.runInNewContext(helper + '\ngetSafariFluxdownBilibiliSourceOrigin', {
    URL, chrome, callChromeApi: (method, ...args) => method(...args),
  });
  const video = { tabId: 2, resourceUrl: 'https://video.bilivideo.com/video.m4s' };
  const audio = { tabId: 2, resourceUrl: 'https://audio.bilivideo.cn/audio.m4s' };
  assert.equal(await getSource(video, audio), 'https://www.bilibili.com/');
  assert.equal(await getSource(video, { ...audio, tabId: 3 }), '');
  assert.equal(await getSource(video, { ...audio, resourceUrl: 'https://bilivideo.cn.example/audio.m4s' }), '');
  assert.equal(await getSource(video, { ...audio, pageUrl: 'https://www.bilibili.com/video/BVold/' }), '');
  tabUrl = 'https://example.com/video/BVtest/';
  assert.equal(await getSource(video, audio), '');
});

test('Safari packages the complete Rayburst collection merge workflow', () => {
  const background = readSafariBackground();
  const popupApp = fs.readFileSync(safariPopupAppPath, 'utf8');
  const popupHtml = fs.readFileSync(safariPopupHtmlPath, 'utf8');
  const handler = background.slice(
    background.indexOf("case 'ADD_RAYBURST_MEDIA_COLLECTION'"),
    background.indexOf("case 'GET_MEDIA_ITEM'")
  );

  assert.match(popupHtml, /id="rayburstMergeBar"/);
  assert.match(popupHtml, /id="rayburstMergeFormatPicker"/);
  assert.match(popupApp, /type: 'ADD_RAYBURST_MEDIA_COLLECTION'/);
  assert.match(popupApp, /provider === 'motrixnext' \|\| \(provider === 'motrix' && !isSafariPopupRuntime\(\)\)/);
  assert.match(handler, /hydrateSafariTaskRequestContext/);
  assert.match(handler, /sendRayburstCollection/);
  assert.match(handler, /msg\.format/);
});

test('Safari popup exposes the media display classifier used by media cards', () => {
  const source = fs.readFileSync(safariPopupPath, 'utf8');
  assert.match(source, /const \{[\s\S]*\bmediaDisplayKind,[\s\S]*\} = popupUi;/);
  assert.match(source, /globalThis\.mediaDisplayKind = mediaDisplayKind;/);
});

test('Safari popup leaves preview header preparation to the preview page', () => {
  const source = fs.readFileSync(safariPopupPath, 'utf8');
  const start = source.indexOf('function openPreviewTab');
  const end = source.indexOf('\nglobalThis.DEFAULT_HEADER_LOGO', start);
  const openPreviewFunction = source.slice(start, end);

  assert.match(openPreviewFunction, /chrome\.tabs\.create/);
  assert.doesNotMatch(openPreviewFunction, /PREPARE_MEDIA_PREVIEW/);
});

test('Safari badge updates ignore a closed-tab Promise rejection', async () => {
  const runtime = loadSafariBadgeUpdater('No tab with id: 823017455.');

  runtime.updateBadge(823017455, 2);
  await Promise.resolve();

  assert.equal(runtime.calls.length, 3);
  assert.equal(runtime.warnings.length, 0);
});

test('Safari badge updates report unexpected Promise rejections', async () => {
  const runtime = loadSafariBadgeUpdater('Action API unavailable');

  runtime.updateBadge(12, 1);
  await Promise.resolve();

  assert.equal(runtime.calls.length, 3);
  assert.equal(runtime.warnings.length, 3);
  assert.ok(runtime.warnings.every((args) => args[0] === '[Downlink][badge] failed to update tab badge'));
});

test('Safari badge text still updates when a badge color API throws synchronously', () => {
  const runtime = loadSafariBadgeUpdater('Unsupported API', 'setBadgeBackgroundColor');

  runtime.updateBadge(12, 2);

  assert.deepEqual(runtime.calls.map((call) => call.operation), [
    'setBadgeBackgroundColor',
    'setBadgeTextColor',
    'setBadgeText',
  ]);
  assert.equal(runtime.calls.at(-1).payload.text, '2');
});

test('Safari content script parses finite HLS manifests before media-element probing', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'content-script.js'), 'utf8');
  assert.match(source, /const parseHlsManifestMetadata/);
  assert.match(source, /#EXTINF:/);
  assert.match(source, /RESOLUTION/);
  assert.match(source, /#EXT-X-ENDLIST/);
  assert.match(source, /isLive: hlsMetadata\.isLive/);
});

test('Safari HLS source-page probe preserves VOD duration but not the live window', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'content-script.js'), 'utf8');
  const start = source.indexOf('  function probeMediaMetadataInPage(');
  const end = source.indexOf('\n  function ', start + 4);
  const base = '#EXTM3U\n#EXTINF:2.25,\none.m4s\n#EXTINF:3.92,\ntwo.m4s\n';
  let manifest = base;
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
  const probe = vm.runInNewContext(source.slice(start, end) + '\nprobeMediaMetadataInPage', {
    URL, TextDecoder, ArrayBuffer, Uint8Array, XMLHttpRequest: ManifestXHR, setTimeout, clearTimeout,
    document: { createElement: () => ({ style: {}, addEventListener() {} }), body: { appendChild() {} } },
  });
  const inspect = () => new Promise((resolve) => probe({
    kind: 'video', streamProtocol: 'hls', resourceUrl: 'https://cdn.example.com/index.m3u8',
  }, resolve));
  const live = await inspect();
  assert.equal(live.isLive, true);
  assert.equal(live.duration, 0);
  manifest = base + '#EXT-X-ENDLIST\n';
  const vod = await inspect();
  assert.equal(vod.isLive, false);
  assert.equal(vod.duration, 6.17);
});

test('Safari reads HLS init dimensions without changing a live or VOD duration', async () => {
  const bytes = new Uint8Array(160);
  bytes.set([0x74, 0x6b, 0x68, 0x64], 4); // tkhd
  const view = new DataView(bytes.buffer);
  view.setUint32(84, 1920 * 65536);
  view.setUint32(88, 1080 * 65536);
  const source = fs.readFileSync(path.join(__dirname, '..', 'content-script.js'), 'utf8');
  const start = source.indexOf('  function probeMediaMetadataInPage(');
  const end = source.indexOf('\n  function ', start + 4);
  const requests = [];
  const base = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nsegment.m4s\n';
  let manifest = base;
  let response = () => new Response(bytes);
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
  const probe = vm.runInNewContext(source.slice(start, end) + '\nprobeMediaMetadataInPage', {
    URL, TextDecoder, ArrayBuffer, Uint8Array, DataView, AbortController,
    XMLHttpRequest: ManifestXHR, setTimeout, clearTimeout,
    fetch: async (url, options) => { requests.push({ url, options }); return response(); },
    document: { createElement: () => ({ style: {}, addEventListener() {} }), body: { appendChild() {} } },
  });
  const inspect = () => new Promise((resolve) => probe({
    kind: 'video', streamProtocol: 'hls', resourceUrl: 'https://cdn.example.com/live/index.m3u8',
  }, resolve));
  let result = await inspect();
  assert.deepEqual([result.width, result.height, result.duration, result.isLive], [1920, 1080, 0, true]);
  assert.equal(requests[0].url, 'https://cdn.example.com/live/init.mp4');
  assert.equal(requests[0].options.headers.Range, 'bytes=0-262143');
  manifest = base + '#EXT-X-ENDLIST\n';
  result = await inspect();
  assert.deepEqual([result.width, result.height, result.duration, result.isLive], [1920, 1080, 6, false]);
  response = () => new Response(null, { status: 403 });
  result = await inspect();
  assert.deepEqual([result.ok, result.width, result.duration, result.isLive], [true, 0, 6, false]);
  response = () => new Response(new Uint8Array(262145));
  result = await inspect();
  assert.deepEqual([result.ok, result.width, result.duration, result.isLive], [true, 0, 6, false]);
});

test('Safari background metadata probing uses the Promise form of tabs.sendMessage', () => {
  const source = readSafariBackground();
  const start = source.indexOf('function probeMediaMetadataInTab');
  const end = source.indexOf('\nconst mediaManager =', start);
  const probeFunction = source.slice(start, end);

  assert.match(probeFunction, /const request = chrome\.tabs\.sendMessage/);
  assert.match(probeFunction, /request\.then\(finish/);
  assert.doesNotMatch(probeFunction, /chrome\.tabs\.sendMessage\([\s\S]*?\},\s*\(result\)/);
});

test('Safari resets media before navigation instead of after early HLS responses', () => {
  const source = readSafariBackground();
  const committedHandler = source.slice(
    source.indexOf("chrome.webNavigation?.onCommitted?.addListener?."),
    source.indexOf("chrome.webNavigation?.onCreatedNavigationTarget?.addListener?.")
  );
  const beforeNavigateHandler = source.slice(
    source.indexOf("chrome.webNavigation?.onBeforeNavigate?.addListener?."),
    source.indexOf("chrome.webNavigation?.onErrorOccurred?.addListener?.")
  );
  const updatedHandler = source.slice(
    source.indexOf("chrome.tabs.onUpdated.addListener"),
    source.indexOf("chrome.runtime.onStartup.addListener")
  );

  assert.doesNotMatch(committedHandler, /clearTabState|clearPreviewRule/);
  assert.match(committedHandler, /syncMediaSniffingStateForTab\(details\.tabId, details\.url\)/);
  assert.match(beforeNavigateHandler, /mediaManager\.clearTabState\(details\.tabId\)/);
  assert.match(beforeNavigateHandler, /mediaManager\.clearPreviewRule\(details\.tabId\)/);
  assert.doesNotMatch(updatedHandler, /clearTabState|clearPreviewRule/);
});

test('Safari config saves synchronize DNR rules directly', () => {
  const source = readSafariBackground();
  const saveFunction = source.slice(
    source.indexOf('async function saveConfigAndSync'),
    source.indexOf('function queueAutoCaptureToggle')
  );
  assert.match(saveFunction, /await installSafariDownloadRedirectRules\(\)/);
});

test('Safari DNR takeover redirects browser downloads to the native loopback bridge', () => {
  const source = readSafariBackground();
  const installFunction = source.slice(
    source.indexOf('async function installSafariDownloadRedirectRules'),
    source.indexOf('function addHostnameToMediaSniffingBlacklist')
  );
  assert.match(installFunction, /removeRuleIds: SAFARI_DOWNLOAD_REDIRECT_RULE_IDS/);
  assert.match(installFunction, /addRules: \[\]/);
  assert.match(installFunction, /type: 'redirect'/);
  assert.match(installFunction, /regexSubstitution: `\$\{bridgeUrl\}\/\?url=\\\\1#\\\\1`/);
  assert.match(installFunction, /condition: \{\s+regexFilter,\s+isUrlFilterCaseSensitive,/);
  assert.doesNotMatch(installFunction, /extensionPath:/);
  assert.doesNotMatch(installFunction, /type: 'block'/);
});

test('Safari queues session-rule mutations and avoids reinstalling unchanged redirects', async () => {
  const source = readSafariBackground();
  const updates = [];
  const timers = [];
  let reads = 0;
  let activeWrites = 0;
  const context = {
    config: { autoCapture: true, pattern: 'zip' },
    safariLocalBridgeUrl: 'http://127.0.0.1:1234',
    SAFARI_DOWNLOAD_REDIRECT_RULE_IDS: [80000001, 80000002],
    SAFARI_DOWNLOAD_BYPASS_RULE_ID_BASE: 81000000,
    safariDnrBypassRules: new Map(),
    safariDnrQueue: Promise.resolve(),
    buildSafariDownloadRedirectPatterns: () => [
      { regexFilter: context.config.pattern, isUrlFilterCaseSensitive: false },
    ],
    ensureSafariLocalBridge: async () => context.safariLocalBridgeUrl,
    setTimeout: (callback) => timers.push(callback),
    writeProbeLog: () => {},
    chrome: {
      declarativeNetRequest: {
        async updateSessionRules(options) {
          activeWrites += 1;
          assert.equal(activeWrites, 1);
          await Promise.resolve();
          updates.push(structuredClone(options));
          activeWrites -= 1;
        },
        async getSessionRules() {
          reads += 1;
          return [{ id: 81000007, action: { type: 'allow' }, condition: { tabIds: [7] } }];
        },
      },
    },
  };
  const operations = source.slice(
    source.indexOf('function queueSafariDnrOperation'),
    source.indexOf('async function probeSafariLocalBridge')
  ) + source.slice(
    source.indexOf('async function installSafariDownloadRedirectRules'),
    source.indexOf('function addHostnameToMediaSniffingBlacklist')
  );
  vm.runInNewContext(
    `let safariDnrBypassRecovery, safariDownloadRulesKey, safariInstalledDownloadRuleIds;
     let safariInstalledDownloadBridge = '';
     ${operations}`,
    context
  );

  const sync = () => context.installSafariDownloadRedirectRules();
  const url = 'https://example.com/download.zip';
  assert.deepEqual(await Promise.all([
    sync(), sync(), context.isSafariDnrBypassActive(7, url), context.isSafariDnrBypassActive(8, url),
  ]), [true, true, true, false]);
  assert.equal(reads, 1);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0], { removeRuleIds: [80000001, 80000002], addRules: [] });
  assert.deepEqual(updates[1].removeRuleIds, []);

  context.config.pattern = 'exe';
  await Promise.all([sync(), context.updateSafariSessionRules({ removeRuleIds: [42] })]);
  assert.equal(updates.length, 4);
  const replacement = updates.find((entry) => entry.addRules?.[0]?.condition.regexFilter === 'exe');
  assert.deepEqual(replacement.removeRuleIds, [80000001]);

  context.safariLocalBridgeUrl = '';
  await Promise.all([sync(), sync()]);
  assert.equal(updates.length, 5);
  assert.deepEqual(updates[4], { removeRuleIds: [80000001], addRules: [] });
  context.safariLocalBridgeUrl = 'http://127.0.0.1:4321';
  await sync();
  assert.equal(updates.length, 6);
  assert.match(updates[5].addRules[0].action.redirect.regexSubstitution, /:4321/);

  assert.equal(await context.installSafariDnrBypassRule(7, url), true);
  await timers[0]();
  assert.equal(await context.isSafariDnrBypassActive(7, url), true);
  await timers[1]();
  assert.equal(await context.isSafariDnrBypassActive(7, url), false);
  assert.equal(reads, 1);
});

test('Safari merges online rules with migrated or panel-managed site rules', () => {
  const source = readSafariBackground();
  const ConfigDefaults = require('../lib/config-defaults.js');
  const context = { ConfigDefaults };
  const code = source.slice(source.indexOf('let appSafariRules;'), source.indexOf('async function refreshAppSafariRules'));
  vm.runInNewContext(code + '; this.effectiveRules = effectiveSafariRules; this.setAppRules = (rules) => { appSafariRules = rules; };', context);
  const legacy = { safariDownloadAllowlist: 'local.example/download' };
  assert.equal(context.effectiveRules(legacy), legacy.safariDownloadAllowlist);
  const rules = ['remote.example/download', 'download.winapps.cc/download/'];
  context.setAppRules({ rules });
  assert.equal(context.effectiveRules(legacy), 'remote.example/download, local.example/download');
  context.setAppRules({ rules, localRules: 'panel.example/download' });
  assert.equal(context.effectiveRules(legacy), 'remote.example/download, panel.example/download');
  context.setAppRules({ rules: [], localRules: '' });
  assert.equal(context.effectiveRules(legacy), '');
});

test('Safari wildcard DNR patterns require a file extension in the URL path', () => {
  const buildPatterns = loadSafariRedirectPatternBuilder();
  const patterns = buildPatterns({ captureExtensions: '*' }).map(({ regexFilter }) => new RegExp(regexFilter, 'i'));
  const matches = (url) => patterns.some((pattern) => pattern.test(url));

  assert.equal(matches('https://google.com'), false);
  assert.equal(matches('https://sub.example.com?source=test'), false);
  assert.equal(matches('https://example.com/releases/file.zip'), true);
  assert.equal(matches('https://example.com/releases/file.zip?token=abc'), true);
});

test('Safari can remove all extension rules while keeping URL allowlist rules', () => {
  const buildPatterns = loadSafariRedirectPatternBuilder();
  const patterns = buildPatterns({
    captureExtensions: '!',
    safariDownloadAllowlist: 'cdn.example.com/File',
  });
  assert.equal(patterns.length, 1);
  const allowlist = new RegExp(patterns[0].regexFilter);
  assert.equal(allowlist.test('https://example.com/releases/file.zip'), false);
  assert.equal(allowlist.test('https://cdn.example.com/File'), true);
});

test('Safari download rules support optional paths and label-bounded CDN subdomains', () => {
  const { buildSafariDownloadAllowlistPatterns } = require('../lib/config-defaults.js');
  const matches = (rule, url) => buildSafariDownloadAllowlistPatterns(rule).some((pattern) => new RegExp(pattern).exec(url)?.[1] === url);

  assert.ok(matches('cdn.example.com', 'https://cdn.example.com/'));
  assert.ok(matches('cdn.example.com', 'https://cdn.example.com/package?sig=a%2Fb'));
  assert.equal(matches('cdn.example.com', 'https://a.cdn.example.com/package'), false);
  assert.ok(matches('*.cdn.example.com', 'https://a.b.cdn.example.com/package?sig=a%2Fb'));
  assert.equal(matches('*.cdn.example.com', 'https://cdn.example.com/package'), false);
  assert.equal(matches('*.cdn.example.com', 'https://cdn.example.com.attacker.test/package'), false);
  assert.equal(matches('*.cdn.example.com', 'https://fakecdn.example.com/package'), false);
  assert.ok(matches('https://*.cdn.example.com/download/', 'https://a.cdn.example.com/download/file'));
  assert.equal(matches('https://*.cdn.example.com/download/', 'http://a.cdn.example.com/download/file'), false);
  assert.equal(matches('*.cdn.example.com/download/', 'https://a.cdn.example.com/preview/file'), false);
  assert.ok(matches('*.cdn.example.com/download/*/file.zip', 'https://a.cdn.example.com/download/id/file.zip'));
  assert.equal(matches('*.cdn.example.com/download/*/file.zip', 'https://a.cdn.example.com/download/id/extra/file.zip'), false);
  assert.equal(matches('127.0.0.1', 'http://127.0.0.1/downlink-dnr/token/'), false);
});

test('only opted-in local download rules apply to iframe GET requests', () => {
  const buildPatterns = loadSafariRedirectPatternBuilder({
    localRules: 'local.example.com/download/',
    frameRules: ['*.frames.example.com'],
    rules: ['online.example.com/download/'],
  });
  const patterns = buildPatterns({ captureExtensions: 'zip' });
  const framePatterns = patterns.filter(({ resourceTypes }) => resourceTypes?.includes('sub_frame'));
  assert.equal(framePatterns.length, 1);
  const [rule] = framePatterns;
  assert.deepEqual(Array.from(rule.resourceTypes), ['sub_frame']);
  assert.deepEqual(Array.from(rule.requestMethods), ['get']);
  const url = 'https://node.frames.example.com/download/file?sig=a%2Fb%3D';
  const pattern = new RegExp(rule.regexFilter);
  assert.equal(pattern.exec(url)?.[1], url);
  assert.equal(pattern.test('https://frames.example.com/view/file'), false);
  assert.equal(pattern.test('https://local.example.com/download/file'), false);
  assert.equal(pattern.test('https://online.example.com/download/file'), false);
});

test('Safari DNR allowlist matches opaque redirect targets and preserves the signed URL', () => {
  const buildPatterns = loadSafariRedirectPatternBuilder();
  const rules = buildPatterns({
    captureExtensions: 'zip',
    safariDownloadAllowlist: 'cdn.example.com/File, files.example.com/releases/?action=download, download.winapps.cc/download/, ignored*.example',
  });
  const capture = (url) => rules
    .map(({ regexFilter, isUrlFilterCaseSensitive }) =>
      new RegExp(regexFilter, isUrlFilterCaseSensitive ? '' : 'i').exec(url)?.[1])
    .find(Boolean);

  const target = 'https://cdn.example.com/File?id=123&sig=a%2Fb%3D';
  const prefixTarget = 'https://files.example.com/releases/build?sig=a%2Fb&action=download&part=1';
  assert.equal(capture(target), target);
  assert.equal(capture(prefixTarget), prefixTarget);
  for (const url of [
    'https://download.winapps.cc/download?hash=abc&platform=arm64',
    'https://download.winapps.cc/download/',
    'https://download.winapps.cc/download/macos?platform=arm64',
    'https://files.example.com/releases?action=download',
  ]) assert.equal(capture(url), url);
  for (const url of [
    'https://cdn.example.com/file',
    'https://cdn.example.com/FilePreview',
    'https://cdn.example.com/File/child',
    'https://cdn.example.com.evil.test/File',
    'https://files.example.com/releases-other/build?action=download',
    'https://files.example.com/releases/build?action=preview',
    'https://files.example.com/releases/build?xaction=download',
    'https://files.example.com/releases/build?action=download-preview',
    'https://files.example.com/releases?action=preview',
    'https://download.winapps.cc/downloads?hash=abc',
    'https://ignored.example/login',
  ]) assert.equal(capture(url), undefined, url);
  assert.equal(capture('https://example.com/file.ZIP'), 'https://example.com/file.ZIP');
});

test('Safari resolves allowlisted filenames from headers and defers opaque names when HEAD fails', async () => {
  const source = readSafariBackground();
  const context = {
    URL, AbortController, setTimeout, clearTimeout,
    ...require('../filename-logic.js'),
    config: { safariDownloadAllowlist: 'cdn.example.com/file' },
    ConfigDefaults: require('../lib/config-defaults.js'),
    responseHeadersCache: new Map(),
    writeProbeLog() {},
  };
  const code = source.slice(source.indexOf('let appSafariRules;'), source.indexOf('function isSafariDnrDownloadCandidate'))
    + source.slice(source.indexOf('function normalizeSourceFilename'), source.indexOf('function rememberDownloadClickIntent'))
    + source.slice(source.indexOf('function preferredUrlFilename'), source.indexOf('function getResponseHeaderValue'))
    + source.slice(source.indexOf('async function resolveSafariDownloadMetadata'), source.indexOf('function captureSafariUrlDirectly'));
  vm.runInNewContext(code, context);

  const url = 'https://cdn.example.com/file?token=a%2Fb';
  const requests = [];
  const disposition = "attachment; filename=fallback.zip; filename*=UTF-8''%E6%8A%A5%E5%91%8A.zip";
  context.fetch = async (target, options) => {
    requests.push({ target, options });
    return new Response(null, { headers: { 'content-disposition': disposition, 'content-type': 'application/zip' } });
  };
  const resolve = (target = url, options) => context.resolveSafariDownloadMetadata(target, {}, '', options);
  const result = await resolve();
  assert.equal(result.filename, '报告.zip');
  assert.equal(result.mime, 'application/zip');
  assert.equal(requests[0].target, url);
  assert.equal(requests[0].options.method, 'HEAD');
  assert.equal(requests[0].options.credentials, 'include');

  const signed = `${url}&response-content-disposition=${encodeURIComponent(disposition)}`;
  assert.equal((await resolve(signed)).filename, '报告.zip');
  assert.equal((await resolve('https://cdn.example.com/release.zip')).filename, 'release.zip');
  assert.equal((await resolve('https://cdn.example.com/other', { downloadFilename: '报告.zip' })).filename, '报告.zip');
  assert.equal(requests.length, 1);
  assert.equal((await resolve('https://cdn.example.com/other')).filename, '报告.zip');

  context.fetch = async () => new Response(null, { status: 405 });
  assert.equal((await resolve(`${url}&filename=release.zip`)).filename, 'release.zip');
  const fallback = await resolve();
  assert.equal(fallback.filename, '');
  assert.equal(fallback.autoDetectFilename, true);

  const probeMethods = [];
  let cancelled = false;
  context.fetch = async (target, options) => {
    assert.equal(target, url);
    probeMethods.push(options.method);
    if (options.method === 'HEAD') return new Response(null, { status: 405 });
    assert.equal(options.headers.Range, 'bytes=0-0');
    return {
      ok: true,
      status: 206,
      redirected: true,
      url: 'https://downloads.example.com/actual.dmg',
      headers: new Headers({ 'content-type': 'application/octet-stream' }),
      body: { cancel: async () => { cancelled = true; } },
    };
  };
  assert.equal((await resolve()).filename, 'actual.dmg');
  assert.deepEqual(probeMethods, ['HEAD', 'GET']);
  assert.equal(cancelled, true);

  context.fetch = async () => ({
    ok: true,
    url: 'https://cdn.example.com/login.html',
    headers: new Headers({ 'content-type': 'text/html; charset=UTF-8' }),
  });
  const login = await resolve();
  assert.equal(login.filename, '');
  assert.equal(login.mime, '');
  assert.equal(login.autoDetectFilename, true);

  const apk = 'https://d.apkpure.com/b/XAPK/com.HoYoverse.Planet?version=latest';
  const finalUrl = 'https://data.winudf.com/XAPK/Y29tLkhvWW92ZXJzZS5QbGFuZXRfMjAyMF9kZTYxMjdlNQ?filename=Petit+Planet_1.0.0_APKPure.xapk&full_size=573513779';
  const apkMethods = [];
  context.fetch = async (_, options) => {
    apkMethods.push(options.method);
    throw new Error('offline');
  };
  assert.equal((await resolve(apk)).filename, 'com.HoYoverse.Planet');
  assert.deepEqual(apkMethods, []);
  context.config.safariDownloadAllowlist += ', d.apkpure.com/b/';
  const offline = await resolve(apk);
  assert.equal(offline.filename, '');
  assert.equal(offline.autoDetectFilename, true);
  assert.deepEqual(apkMethods, ['HEAD']);
  const headers = new Headers({ 'content-type': 'application/octet-stream' });
  context.fetch = async (_, options) => {
    apkMethods.push(options.method);
    return { ok: true, redirected: true, url: finalUrl, headers };
  };
  assert.equal((await resolve(apk)).filename, 'Petit Planet_1.0.0_APKPure.xapk');
  assert.deepEqual(apkMethods, ['HEAD', 'HEAD']);
  headers.set('content-disposition', 'attachment; filename=server.xapk');
  assert.equal((await resolve(apk)).filename, 'server.xapk');

  const methods = [];
  context.fetch = async (_, options) => {
    methods.push(options.method);
    if (options.method === 'HEAD') return new Response(null, { status: 403 });
    return { ok: false, status: 403, redirected: true, url: finalUrl, headers: new Headers() };
  };
  assert.equal((await resolve(apk)).filename, 'Petit Planet_1.0.0_APKPure.xapk');
  assert.deepEqual(methods, ['HEAD', 'GET']);

  context.fetch = async (target, options) => {
    context.observeFilenameRedirect({ url: target, tabId: -1, method: options.method }, finalUrl);
    throw new Error('CDN unavailable');
  };
  assert.equal((await resolve(apk)).filename, 'Petit Planet_1.0.0_APKPure.xapk');
  context.fetch = async () => new Response(null, { status: 403 });
  context.config.safariDownloadAllowlist += ', cdn.example.com/download/';
  for (const extensions of ['zip,rar,exe', 'pdf,planet', '*', '']) {
    context.config.captureExtensions = extensions;
    assert.equal((await resolve(apk)).autoDetectFilename, true);
    for (const name of ['report.pdf', 'release.tar.gz', 'dataset.parquet', 'backup.7z.001']) {
      const result = await resolve('https://cdn.example.com/download/' + name);
      assert.equal(result.filename, name);
      assert.equal(result.autoDetectFilename, false);
    }
  }

  context.fetch = async () => new Response(null, {
    headers: { 'content-type': 'text/html', 'content-disposition': 'attachment; filename=report.html' },
  });
  assert.equal((await resolve()).filename, 'report.html');
});

test('Safari opens direct-click confirmation before filename lookup and gates downloader submission', async () => {
  const source = readSafariBackground();
  const handler = source.slice(source.indexOf("case 'CAPTURE_LINK_DOWNLOAD'"), source.indexOf("case 'REJECT_DOWNLOAD'"));
  const pendingDownloads = {};
  const events = [];
  const switchGate = Promise.withResolvers();
  let requiresConfirmation = true;
  let finishLookup;
  const context = {
    URL,
    config: { autoCapture: true },
    requestHeadersCache: new Map(),
    getCookieHeaderForUrl: async () => '',
    pendingDownloads,
    isDownloadInterceptionBlockedForSource: () => false,
    deriveOrigin: () => '',
    settingsSaved: switchGate.promise,
    shouldConfirmBeforeSend: () => requiresConfirmation,
    enqueuePendingDownload: async (item, { openSurface }) => {
      assert.equal(openSurface, false);
      pendingDownloads[item.key] = item;
      events.push('queued');
      return item.key;
    },
    openTaskSurfaceForTask: async () => { events.push('panel'); },
    resolveSafariDownloadMetadata: () => new Promise((resolve) => {
      events.push('lookup');
      finishLookup = resolve;
    }),
    broadcastUpdate: () => {},
    writeProbeLog: () => {},
    sendTask: async (item) => { events.push(item.filename); return { ok: true }; },
    queueOrSendCapturedDownload: async (item) => { events.push(item.filename); return { ok: true }; },
  };
  vm.runInNewContext(`this.handle = async (msg, sendResponse, sender = {}) => { switch (msg.type) { ${handler} } };`, context);

  let reply;
  const click = { type: 'CAPTURE_LINK_DOWNLOAD', url: 'https://example.com/file?id=1' };
  const capture = context.handle(click, (result) => { reply = result; });
  await new Promise(setImmediate);
  assert.deepEqual(events, []);
  context.settingsSaved = null;
  switchGate.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(events, ['queued', 'panel', 'lookup']);
  const key = reply.key;
  assert.equal(pendingDownloads[key].filenameResolving, true);
  await context.handle({ type: 'CONFIRM_DOWNLOAD', key }, (result) => { reply = result; });
  assert.equal(reply.filenameResolving, true);
  finishLookup({ filename: '报告.zip' });
  await capture;
  assert.equal(pendingDownloads[key].filename, '报告.zip');
  await context.handle({ type: 'CONFIRM_DOWNLOAD', key, filename: '重命名.zip' }, () => {});
  assert.equal(events.at(-1), '重命名.zip');
  assert.equal(pendingDownloads[key], undefined);

  events.length = 0;
  requiresConfirmation = false;
  const silent = context.handle(click, () => {});
  await new Promise(setImmediate);
  assert.deepEqual(events, ['lookup']);
  finishLookup({ filename: '报告.zip' });
  await silent;
  assert.deepEqual(events, ['lookup', '报告.zip']);
});

test('Safari validates that the native bridge stays on randomized loopback HTTP', () => {
  const source = readSafariBackground();
  assert.match(source, /parsed\.protocol === 'http:'/);
  assert.match(source, /parsed\.hostname === '127\.0\.0\.1'/);
  assert.match(source, /START_DNR_BRIDGE/);
  assert.match(source, /SAFARI_LOCAL_BRIDGE_KEEPALIVE_MS = 5000/);
  assert.match(source, /probeSafariLocalBridge\(bridgeUrl\)/);
  assert.match(source, /local DNR bridge navigation error observed/);
  assert.match(source, /failed local bridge download tab closed/);
  assert.match(source, /failed local bridge navigation went back/);
});

test('Safari local bridge message captures the URL carried by DNR substitution', () => {
  const source = readSafariBackground();
  const handler = source.slice(
    source.indexOf("case 'CAPTURE_LOCAL_DNR_BRIDGE'"),
    source.indexOf("case 'CAPTURE_DNR_DOWNLOAD'")
  );
  assert.match(handler, /const url = String\(msg\.url \|\| ''\)/);
  assert.match(handler, /isValidSafariLocalBridgeMessageContext\(senderUrl, url, candidate\)/);
  assert.match(handler, /invalid-dnr-document-context/);
  assert.match(handler, /captureSource: 'safari-local-dnr-bridge'/);
  assert.match(handler, /captureReason: 'dnr-regex-substitution'/);
});

test('Safari accepts an authenticated bridge document when DNR events arrive out of order', () => {
  const validate = loadSafariBridgeMessageValidator();
  const target = 'https://files.example/release.zip?token=abc';
  const bridge = `http://127.0.0.1:17651/downlink-dnr/123e4567-e89b-12d3-a456-426614174000/#${target}`;

  assert.equal(validate(bridge, target, null), true);
  assert.equal(validate(bridge, target, { url: target }), true);
  assert.equal(validate(bridge, target, { url: 'https://files.example/other.zip' }), false);
  assert.equal(validate('https://attacker.example/', target, null), false);
});

test('Safari carries other-resource targets in the authenticated HTTP bridge request', () => {
  const source = readSafariBackground();
  const handler = source.slice(
    source.indexOf('function handleSafariSendHeaders'),
    source.indexOf('try {\n  chrome.webRequest.onSendHeaders.addListener')
  );

  assert.match(handler, /safariLocalBridgeRequestTargetUrl\(details\.url\)/);
  assert.match(handler, /details\.type === 'other'/);
  assert.match(handler, /captureSource: 'safari-local-dnr-other'/);
  assert.match(handler, /openPendingSurface: true/);
});

test('Safari hands off iframe downloads and ignores unrelated metadata bridge requests', async () => {
  const source = readSafariBackground();
  const bridge = 'http://127.0.0.1:17651/downlink-dnr/123e4567-e89b-12d3-a456-426614174000';
  const url = 'https://files.example/fetch?token=a%2Fb&part=2';
  const captures = [];
  const context = {
    URL,
    configReady: Promise.resolve(),
    config: { autoCapture: true },
    safariLocalBridgeUrl: bridge,
    matchesSafariFrameDownloadRule: (value) => value === url,
    getSafariNavigationSource: () => ({ sourcePageUrl: 'https://page.example/share', sourceWindowId: 4 }),
    filenameFromSafariRedirectUrl: () => '',
    captureSafariUrlDirectly: async (task) => {
      captures.push(task);
      return { ok: true };
    },
    writeProbeLog: () => {},
    dnrNavigationCandidates: new Map(),
    mediaManager: {
      getActivePreviewRequestInfo: (target) => target === url ? { modes: ['metadata'] } : null,
    },
    getDownloadClickIntent: () => null,
    isMediaSniffingEnabled: () => false,
    requestHeadersCache: new Map(),
    cleanExpired: () => {},
  };
  const bridgeHelpers = source.slice(source.indexOf('function isValidSafariLocalBridgeUrl'), source.indexOf('function isValidSafariLocalBridgeMessageContext'));
  const handler = source.slice(source.indexOf('async function captureSafariFrameBridge'), source.indexOf('try {\n  chrome.webRequest.onSendHeaders.addListener'));
  vm.runInNewContext(bridgeHelpers + handler, context);

  const request = { method: 'GET', tabId: 7, type: 'sub_frame', url: `${bridge}/?iframe=1&url=${url}` };
  await context.handleSafariSendHeaders(request);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].url, url);
  assert.equal(captures[0].referrer, 'https://page.example/share');
  assert.equal(captures[0].sourceTabId, 7);
  assert.equal(captures[0].isFrameDownload, true);
  assert.equal(context.safariFrameBridgeTargetUrl(request.url.replace(':17651', ':17652')), '');
  assert.equal(context.safariLocalBridgeRequestTargetUrl(request.url), '');

  const metadataRequest = { ...request, type: 'other', url: `${bridge}/?url=${url}` };
  await context.handleSafariSendHeaders(metadataRequest);
  await context.handleSafariSendHeaders({ ...metadataRequest, tabId: -1 });
  assert.equal(captures.length, 1);

  context.dnrNavigationCandidates.set(request.tabId, { url });
  await context.handleSafariSendHeaders(metadataRequest);
  assert.equal(captures.length, 2);
  assert.equal(captures[1].captureSource, 'safari-local-dnr-other');
});

test('Safari hands off iframe navigation and error events only for a confirmed loopback redirect', async () => {
  const source = readSafariBackground();
  const captureCalls = [];
  const bridge = 'http://127.0.0.1:17651/downlink-dnr/123e4567-e89b-12d3-a456-426614174000';
  const url = 'https://files.example/fetch?sig=a%2Fb&part=2';
  let beforeNavigate;
  let navigationError;
  const context = {
    URL,
    configReady: Promise.resolve(),
    config: { autoCapture: true },
    safariLocalBridgeUrl: bridge,
    captureSafariFrameBridge: async (value) => captureCalls.push(value),
    chrome: { webNavigation: {
      onBeforeNavigate: { addListener: (listener) => { beforeNavigate = listener; } },
      onErrorOccurred: { addListener: (listener) => { navigationError = listener; } },
    } },
  };
  const helpers = source.slice(source.indexOf('function isValidSafariLocalBridgeUrl'), source.indexOf('function isValidSafariLocalBridgeMessageContext'));
  const navigationHelper = source.slice(source.indexOf('async function handleSafariFrameBridgeNavigation'), source.indexOf('async function handleSafariSendHeaders'));
  const listeners = source.slice(source.indexOf('chrome.webNavigation?.onBeforeNavigate'), source.indexOf('chrome.storage.onChanged.addListener'));
  vm.runInNewContext(helpers + navigationHelper + listeners, context);

  const original = { tabId: 7, frameId: 2, url };
  await beforeNavigate(original);
  assert.equal(captureCalls.length, 0);
  const redirected = { ...original, url: `${bridge}/?iframe=1&url=${url}` };
  await beforeNavigate(redirected);
  await navigationError(redirected);
  assert.equal(captureCalls.length, 2);
  assert.equal(captureCalls[0].url, url);
  assert.equal(captureCalls[1].tabId, 7);
  context.config.autoCapture = false;
  await beforeNavigate(redirected);
  assert.equal(captureCalls.length, 2);
});

test('Safari native bridge accepts target-bearing query requests', () => {
  const source = fs.readFileSync(safariAppDelegatePath, 'utf8');
  assert.ok(source.includes('request.hasPrefix("GET \\(expectedPath)?")'));
  assert.ok(source.includes('request.hasPrefix("HEAD \\(expectedPath)?")'));
});

test('Safari browser bypass suppresses every direct capture path for the redirect chain', () => {
  const source = readSafariBackground();
  const bypassFunction = source.slice(
    source.indexOf('async function installSafariDnrBypassRule'),
    source.indexOf('async function probeSafariLocalBridge')
  );
  const directCapture = source.slice(
    source.indexOf('function captureSafariUrlDirectly'),
    source.indexOf('function createResponseCaptureGate')
  );
  const navigationListener = source.slice(
    source.indexOf('chrome.webNavigation?.onBeforeNavigate'),
    source.indexOf('chrome.webNavigation?.onErrorOccurred')
  );

  assert.match(bypassFunction, /action: \{ type: 'allow' \}/);
  assert.match(bypassFunction, /regexFilter: '\^https\?:\/\/'/);
  assert.match(bypassFunction, /tabIds: \[tabId\]/);
  assert.match(directCapture, /await isSafariDnrBypassActive\(tabId, url\)/);
  assert.match(navigationListener, /await isSafariDnrBypassActive\(details\.tabId, details\.url\)/);
});

test('Safari redirect observation records context without submitting a premature task', () => {
  const source = readSafariBackground();
  const handler = source.slice(
    source.indexOf('function navigateSafariRedirectToDnrBridge'),
    source.indexOf('function isDownloadInProgress')
  );
  assert.match(handler, /redirect download candidate recorded for DNR bridge/);
  assert.doesNotMatch(handler, /captureSafariUrlDirectly\(/);
  assert.doesNotMatch(handler, /scheduleSafariBlockedNavigationRecovery\(/);
});

test('Safari waits for the local bridge document before submitting a task', () => {
  const source = readSafariBackground();
  const listener = source.slice(
    source.indexOf('chrome.webNavigation?.onBeforeNavigate'),
    source.indexOf('chrome.webNavigation?.onErrorOccurred')
  );
  const bridgeBranch = listener.slice(0, listener.indexOf('if (!isSafariDnrDownloadCandidate'));
  const candidateBranch = listener.slice(listener.indexOf('if (!isSafariDnrDownloadCandidate'));

  assert.match(bridgeBranch, /safariLocalBridgeTargetUrl\(details\.url\)/);
  assert.match(bridgeBranch, /candidate && candidate\.url !== bridgedUrl/);
  assert.match(bridgeBranch, /awaiting document confirmation/);
  assert.doesNotMatch(bridgeBranch, /captureSafariUrlDirectly\(\{/);
  assert.doesNotMatch(candidateBranch, /captureSafariUrlDirectly\(\{/);
});

test('Safari download response marking excludes playback and fetch resources', () => {
  const source = readSafariBackground();
  const handler = source.slice(
    source.indexOf('async function handleSafariHeadersReceived'),
    source.indexOf('chrome.webRequest.onBeforeRedirect')
  );
  assert.match(handler, /const explicitAttachment = \/attachment\/i\.test\(contentDisposition\)/);
  assert.match(handler, /const downloadLikeRequest = isUserDownloadLikeResponse\(details\)/);
  assert.match(handler, /!explicitAttachment && !downloadLikeRequest\) return/);
});

test('Safari restores the bridge tab before opening pending task UI', () => {
  const source = readSafariBackground();
  const captureHandler = source.slice(
    source.indexOf("case 'CAPTURE_LOCAL_DNR_BRIDGE'"),
    source.indexOf("case 'CAPTURE_DNR_DOWNLOAD'")
  );
  const delayedOpen = source.slice(
    source.indexOf('function scheduleSafariBridgePendingSurface'),
    source.indexOf('async function enqueuePendingDownload')
  );
  const fallbackWindow = source.slice(
    source.indexOf('async function openTaskFallbackWindow'),
    source.indexOf('function getTab')
  );

  assert.match(captureHandler, /openPendingSurface: false/);
  assert.match(captureHandler, /candidate\?\.sourceTabId \?\? createdSource\?\.sourceTabId \?\? openerTabId/);
  assert.match(captureHandler, /stableSourcePageUrl/);
  assert.match(captureHandler, /scheduleSafariBridgeRecovery/);
  assert.match(captureHandler, /bridgeHandled/);
  assert.match(captureHandler, /closeBridgeTab/);
  assert.match(captureHandler, /sendResponse\(\{ \.\.\.result, url, bridgeHandled, closeBridgeTab, recoveryMode \}\)/);
  assert.match(captureHandler, /scheduleSafariBridgePendingSurface\(result\.key\)/);
  assert.match(delayedOpen, /setTimeout/);
  assert.match(delayedOpen, /openTaskSurfaceForTask\(taskInfo\)/);
  assert.match(fallbackWindow, /chrome\.windows\.create/);
  assert.match(fallbackWindow, /chrome\.runtime\.getURL\('popup\.html'\)/);
});

test('Safari restores successful bridge navigations without replaying redirect history', () => {
  const source = readSafariBackground();
  const recoveryFunction = source.slice(
    source.indexOf('function scheduleSafariBridgeRecovery'),
    source.indexOf('async function enqueuePendingDownload')
  );
  assert.match(recoveryFunction, /sourceTabId/);
  assert.match(recoveryFunction, /chrome\.tabs\.update/);
  assert.match(recoveryFunction, /chrome\.tabs\.remove/);
  assert.doesNotMatch(recoveryFunction, /about:blank/);
  assert.doesNotMatch(recoveryFunction, /goBack|history\.back/);
  assert.match(recoveryFunction, /successful local bridge navigation recovered/);
  const recover = vm.runInNewContext(`${recoveryFunction}; scheduleSafariBridgeRecovery`, {
    chrome: { tabs: { update() {} } },
    isUsableSafariBridgeSourcePage: () => false,
  });
  assert.equal(recover({ tabId: 1 }), 'stay');
});

test('Safari uses the generic successful-task hook for floating-panel rotation', () => {
  const source = readSafariBackground();
  const clients = source.slice(
    source.indexOf('const downloaderClients = downloaders.createClients'),
    source.indexOf('function rayburstMergeTrackType')
  );
  assert.match(clients, /onTaskAccepted/);
  assert.match(clients, /if \(!trackable \|\| !gid\)/);
  assert.doesNotMatch(clients, /onBeforeAria2Send|onAria2TaskQueued|onGopeedTaskQueued/);
});

test('Safari records committed pages and created navigation targets as bridge recovery sources', () => {
  const source = readSafariBackground();
  const listeners = source.slice(
    source.indexOf('chrome.webNavigation?.onCommitted'),
    source.indexOf('chrome.webNavigation?.onBeforeNavigate')
  );
  assert.match(listeners, /rememberSafariCommittedPage/);
  assert.match(listeners, /onCreatedNavigationTarget/);
  assert.match(listeners, /sourceTabId/);
  assert.match(listeners, /safariCreatedNavigationSources\.set/);
});

test('Safari DNR bridge reuses the deduplicated URL capture path', () => {
  const source = readSafariBackground();
  const handler = source.slice(
    source.indexOf("case 'CAPTURE_DNR_DOWNLOAD'"),
    source.indexOf("case 'OPEN_TASK_SURFACE'")
  );
  assert.match(handler, /captureSafariUrlDirectly\(\{/);
  assert.match(handler, /captureSource: 'safari-dnr-bridge'/);
  assert.doesNotMatch(handler, /queueOrSendCapturedDownload\(/);
});

function loadSafariConfigStorage(local, sync, { failLocalWrite = false, failLocalRead = false, failSyncRead = false } = {}) {
  const source = readSafariBackground();
  const context = {
    DEFAULT_CONFIG: { downloaderType: 'aria2', aria2Rpc: 'http://localhost:6800/jsonrpc', motrixNextPort: '29110' },
    CONFIG_STORAGE_AREA_KEY: '__downlinkConfigStorageArea',
    activeConfigStorageArea: '',
    ConfigDefaults: require('../lib/config-defaults.js'),
    chrome: { storage: { local, sync } },
    async storageGet(area, keys) {
      if (failLocalRead && area === local) throw new Error('local read failed');
      if (failSyncRead && area === sync) throw new Error('sync read failed');
      if (keys == null) return { ...area };
      return Object.fromEntries(Object.entries(keys).map(([key, fallback]) =>
        [key, Object.prototype.hasOwnProperty.call(area, key) ? area[key] : fallback]));
    },
    async storageSet(area, values) {
      if (failLocalWrite && area === local) throw new Error('local write failed');
      Object.assign(area, values);
    },
  };
  vm.runInNewContext(source.slice(source.indexOf('async function loadStoredConfig()'),
    source.indexOf('function normalizeDomainBlacklist')), context);
  return context;
}

test('Safari restores local connection settings over stale sync after restart', async () => {
  const local = {};
  const sync = { motrixNextPort: '29110' };
  const first = loadSafariConfigStorage(local, sync);
  await first.loadStoredConfig();
  await first.saveStoredConfig({ motrixNextPort: '16999', aria2Rpc: 'http://localhost:7777/jsonrpc' });
  const restarted = loadSafariConfigStorage(local, sync);
  const restored = await restarted.loadStoredConfig();
  assert.equal(restored.motrixNextPort, '16999');
  assert.equal(restored.aria2Rpc, 'http://localhost:7777/jsonrpc');
  assert.equal(restarted.activeConfigStorageArea, 'local');
  assert.match(readSafariBackground(), /areaName !== activeConfigStorageArea/);
});

test('Safari migrates old sync-marked local backups without replacing saved ports', async () => {
  for (const marker of ['sync', undefined]) {
    const local = { __downlinkConfigStorageArea: marker, motrixNextPort: '16999' };
    const runtime = loadSafariConfigStorage(local, { motrixNextPort: '29110' });
    assert.equal((await runtime.loadStoredConfig()).motrixNextPort, '16999');
    assert.equal(local.__downlinkConfigStorageArea, 'local');
  }
});

test('Safari imports existing sync settings when local storage is empty', async () => {
  const local = {};
  const runtime = loadSafariConfigStorage(local, { motrixNextPort: '16999' });
  assert.equal((await runtime.loadStoredConfig()).motrixNextPort, '16999');
  assert.equal(local.motrixNextPort, '16999');
});

test('Safari rejects saves when local persistence fails and retains readable settings', async () => {
  const runtime = loadSafariConfigStorage({ motrixNextPort: '16999' }, {}, { failLocalWrite: true });
  assert.equal((await runtime.loadStoredConfig()).motrixNextPort, '16999');
  await assert.rejects(runtime.saveStoredConfig({ motrixNextPort: '17000' }), /local write failed/);
});

test('Safari settings flow keeps the persistent host app alive', () => {
  const source = fs.readFileSync(safariViewControllerPath, 'utf8');
  const appDelegateSource = fs.readFileSync(safariAppDelegatePath, 'utf8');
  const mainHtml = fs.readFileSync(safariHostMainHtmlPath, 'utf8');
  const hostScript = fs.readFileSync(safariHostScriptPath, 'utf8');

  assert.match(source, /func windowShouldClose\(_ sender: NSWindow\) -> Bool/);
  assert.match(source, /hideSetupWindow\(\)/);
  assert.match(source, /setActivationPolicy\(\.accessory\)/);
  assert.match(source, /return false/);
  const settingsHandler = source.slice(source.indexOf('guard command == "open-preferences"'));
  assert.doesNotMatch(settingsHandler, /terminate\(/);
  assert.match(appDelegateSource, /applicationShouldTerminateAfterLastWindowClosed/);
  assert.match(appDelegateSource, /applicationShouldHandleReopen/);
  assert.match(appDelegateSource, /SO_NOSIGPIPE/);
  assert.match(appDelegateSource, /func sendAll/);
  assert.match(appDelegateSource, /keyAELaunchedAsLogInItem/);
  assert.match(appDelegateSource, /launchedAsLoginItem/);
  assert.doesNotMatch(mainHtml, /Quit and Open/);
  assert.doesNotMatch(hostScript, /Quit and Open/);
});


test('Safari read failures never overwrite saved settings or commit migration', async () => {
  for (const failures of [{ failLocalRead: true }, { failSyncRead: true }, { failLocalRead: true, failSyncRead: true }]) {
    const local = { motrixNextPort: '16999' };
    const sync = { motrixNextPort: '17000' };
    await loadSafariConfigStorage(local, sync, failures).loadStoredConfig();
    assert.deepEqual(local, { motrixNextPort: '16999' });
    assert.equal((await loadSafariConfigStorage(local, sync).loadStoredConfig()).motrixNextPort, '16999');
  }
  const local = {};
  const sync = { motrixNextPort: '17000' };
  await loadSafariConfigStorage(local, sync, { failSyncRead: true }).loadStoredConfig();
  assert.deepEqual(local, {});
  assert.equal((await loadSafariConfigStorage(local, sync).loadStoredConfig()).motrixNextPort, '17000');
});

test('Safari download rule edits persist while new built-in rules appear after an update', () => {
  const { getSafariDownloadRuleOverrides, resolveSafariDownloadRules } = require('../lib/config-defaults.js');
  const original = 'download.winapps.cc/download/';
  const addedDefault = 'downloads.example.com/releases/';
  const custom = 'cdn.example.com/file';
  const updated = `${original}, ${addedDefault}`;

  const overrides = getSafariDownloadRuleOverrides(custom, original);
  assert.equal(resolveSafariDownloadRules(custom, overrides, updated), `${addedDefault}, ${custom}`);
  const cleared = getSafariDownloadRuleOverrides('', original);
  assert.equal(resolveSafariDownloadRules('', cleared, updated), addedDefault);
  const restored = getSafariDownloadRuleOverrides(updated, updated);
  assert.equal(resolveSafariDownloadRules(updated, restored, updated), updated);
});

test('download suffix preferences survive additions to the built-in list', () => {
  const { DEFAULT_CAPTURE_EXTENSIONS, getCaptureExtensionOverrides, resolveCaptureExtensions } = require('../lib/config-defaults.js');
  const updated = `${DEFAULT_CAPTURE_EXTENSIONS},newtype`;
  const edited = DEFAULT_CAPTURE_EXTENSIONS.split(',').filter((suffix) => suffix !== 'zip').concat('custom').join(',');
  const effective = resolveCaptureExtensions(edited, getCaptureExtensionOverrides(edited), updated);
  assert.ok(effective.split(',').includes('newtype'));
  assert.ok(effective.split(',').includes('custom'));
  assert.ok(!effective.split(',').includes('zip'));
  assert.equal(resolveCaptureExtensions(edited, null, updated), effective);
  for (const wildcard of ['*', '']) {
    assert.equal(resolveCaptureExtensions(wildcard, getCaptureExtensionOverrides(wildcard), updated), wildcard);
  }
});

test('the expanded download suffix list reaches older profiles without reviving disabled suffixes', () => {
  const { DEFAULT_CAPTURE_EXTENSIONS, NO_CAPTURE_EXTENSIONS, resolveCaptureExtensions, getCaptureExtensionOverrides } = require('../lib/config-defaults.js');
  const additions = ['msix', 'appx', 'appxbundle', 'apkm', 'apks', 'xapk', 'tgz', 'txz', 'zst', 'rpm', 'qcow2', 'vhdx', 'vmdk', 'gguf', 'safetensors', 'onnx', '@volume-7z', '@volume-zip', '@volume-z', '@volume-r'];
  const original = 'zip,rar,7z,tar,gz,bz2,xz,iso,dmg,exe,msi,deb,pkg,apk,mp4,m4s,mkv,avi,mov,webm,mp3,flac,wav,pdf,torrent,esd,cab,msu,wim,xip,msixbundle,ipa,tipa,appimage';
  assert.deepEqual(DEFAULT_CAPTURE_EXTENSIONS.split(','), [...original.split(','), ...additions]);
  assert.equal(resolveCaptureExtensions(original), DEFAULT_CAPTURE_EXTENSIONS);
  const edited = original.split(',').slice(1).concat('custom').join(',');
  const migrated = resolveCaptureExtensions(edited);
  assert.equal(resolveCaptureExtensions(edited, getCaptureExtensionOverrides(edited, original)), migrated);
  assert.ok(!migrated.split(',').includes('zip'));
  assert.ok(migrated.split(',').includes('custom'));
  assert.ok(additions.every((suffix) => migrated.split(',').includes(suffix)));
  for (const explicit of [NO_CAPTURE_EXTENSIONS, '*', '']) {
    assert.equal(resolveCaptureExtensions(explicit), explicit);
  }
});

test('blacklist edits survive additions to both built-in lists', () => {
  const filename = path.join(__dirname, '..', 'lib', 'config-defaults.js');
  const defaults = require(filename);
  const source = fs.readFileSync(filename, 'utf8')
    .replace('= MEDIA_SNIFFING_BLACKLIST_BASELINE;', "= MEDIA_SNIFFING_BLACKLIST_BASELINE + ',new-media.example';")
    .replace('= DOWNLOAD_INTERCEPTION_BLACKLIST_BASELINE;', "= DOWNLOAD_INTERCEPTION_BLACKLIST_BASELINE + ',new-download.example';");
  const { ConfigDefaults: updated } = vm.runInNewContext(source + '\n;globalThis', {});
  const media = defaults.getRuleListOverrides('youtube.com,custom.example', defaults.DEFAULT_MEDIA_SNIFFING_BLACKLIST);
  const download = defaults.getRuleListOverrides('', defaults.DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST);
  assert.equal(updated.resolveMediaSniffingBlacklist('youtube.com,custom.example', media), 'youtube.com,new-media.example,custom.example');
  assert.equal(updated.resolveDownloadInterceptionBlacklist('', download), 'new-download.example');
  assert.equal(updated.resolveDownloadInterceptionBlacklist('', null), 'new-download.example');
});

test('Safari archive volume redirect rules preserve the whole URL and can be managed independently', () => {
  const build = loadSafariRedirectPatternBuilder();
  const capture = (extensions, url) => build({ captureExtensions: extensions }).some(({ regexFilter, isUrlFilterCaseSensitive }) =>
    new RegExp(regexFilter, isUrlFilterCaseSensitive ? '' : 'i').exec(url)?.[1] === url
  );
  for (const [format, name] of [['@volume-7z', 'pack.7Z.001'], ['@volume-zip', 'pack.zip.002'], ['@volume-z', 'pack.z01'], ['@volume-r', 'pack.r00']]) {
    const url = `https://cdn.example/releases/v1/${name}?token=a%2Fb`;
    assert.equal(capture(format, url), true, name);
    assert.equal(capture('mp4', url), false, name);
    assert.equal(capture('!', url), false, name);
  }
  assert.equal(capture('zip', 'https://cdn.example/pack.z01'), false);
  assert.equal(capture('@volume-z', 'https://cdn.example/pack.zip'), false);
  assert.equal(capture('@volume-7z,@volume-zip,@volume-z,@volume-r', 'https://cdn.example/pack.001'), false);
  assert.equal(capture('@volume-zip', 'https://cdn.example/download?file=pack.zip.001'), false);
});

test('Safari DNR captures complete extensionless GitHub release asset URLs', () => {
  const rules = loadSafariRedirectPatternBuilder()({ captureExtensions: 'zip' });
  const capture = (url) => rules.map(({ regexFilter }) => new RegExp(regexFilter).exec(url)?.[1]).find(Boolean);
  for (const path of ['download/v1.2.18/software-info-api-v1.2.18-linux-amd64', 'latest/download/software-info-api-linux-amd64']) {
    const url = `https://github.com/WinApps-share/software-info-api/releases/${path}?token=a%2Fb`;
    assert.equal(capture(url), url);
  }
  for (const url of [
    'https://github.com/WinApps-share/software-info-api/releases/tag/v1.2.18',
    'https://github.com/WinApps-share/software-info-api/releases/download/v1.2.18',
    'https://github.com.evil.example/WinApps-share/software-info-api/releases/download/v1/file',
  ]) assert.equal(capture(url), undefined);
});

test('existing Safari allowlists inherit GitHub defaults and can remove them', () => {
  const { DEFAULT_SAFARI_DOWNLOAD_ALLOWLIST, getSafariDownloadRuleOverrides, resolveSafariDownloadRules } = require('../lib/config-defaults.js');
  const previous = 'download.winapps.cc/download/';
  const custom = 'cdn.example.com/file';
  assert.equal(resolveSafariDownloadRules(previous), DEFAULT_SAFARI_DOWNLOAD_ALLOWLIST);
  assert.equal(resolveSafariDownloadRules(custom), `github.com/*/*/releases/download/*/*, github.com/*/*/releases/latest/download/*, ${custom}`);

  const overrides = getSafariDownloadRuleOverrides(previous);
  const allowlist = resolveSafariDownloadRules(previous, overrides);
  assert.equal(allowlist, previous);
  const url = 'https://github.com/owner/repo/releases/download/v1/binary';
  const rules = loadSafariRedirectPatternBuilder()({ captureExtensions: 'zip', safariDownloadAllowlist: allowlist });
  assert.equal(rules.some(({ regexFilter }) => new RegExp(regexFilter).test(url)), false);
});

test('Safari early ZIP and EXE takeover uses Lanzou URL filenames without metadata requests', async () => {
  const source = readSafariBackground();
  const requests = [];
  let serverFilename = '';
  const exeFilename = '二级MS Office无纸化考试模拟软件.exe';
  const dispositions = ['真实文件名.zip', 'server.zip', exeFilename, exeFilename];
  const names = [];
  const context = {
    ...require('../filename-logic.js'),
    URL, configReady: Promise.resolve(), config: { autoCapture: true },
    safariUrlCaptureClaims: new Map(), requestHeadersCache: new Map(),
    getCachedResponseHeaders: () => serverFilename
      ? { contentDisposition: 'attachment; filename="' + serverFilename + '"', expiresAt: Date.now() + 1000 } : {},
    cleanExpired() {}, writeProbeLog() {},
    isSafariDnrBypassActive: async () => false,
    isSafariDnrDownloadCandidate: () => true, isDownloadInterceptionBlockedForSource: () => false,
    isSafariDownloadAllowlisted: () => false, getCookieHeaderForUrl: async () => '',
    deriveOrigin: () => '', normalizeIntentUrl: (url) => url, filenameFromSafariRedirectUrl: () => '',
    resolveSafariDownloadMetadata: (url) => { requests.push(url); return {}; },
    queueOrSendCapturedDownload: async (task) => { names.push(task.filename); return { ok: true }; },
  };
  const code = source.slice(source.indexOf('function normalizeSourceFilename'), source.indexOf('function rememberDownloadClickIntent'))
    + source.slice(source.indexOf('function captureSafariUrlDirectly'), source.indexOf('\nfunction ', source.indexOf('function captureSafariUrlDirectly') + 1));
  vm.runInNewContext(code, context);
  const url = 'https://zip3.webgetstore.com/archive/edb0eb4255f672e9e839a92691477f5c.zip?fn=真实文件名.zip';
  await context.captureSafariUrlDirectly({ url, tabId: 1 });
  serverFilename = 'server.zip';
  await context.captureSafariUrlDirectly({ url, tabId: 2 });
  serverFilename = '';
  const exeUrl = 'https://exe2.webgetstore.com/5edac4ef72a594de490f89737e4bfdaf/6b1965cd/2018/11/10/5eb1272591639365ca9077c506ad3c02.exe?fn=%E4%BA%8C%E7%BA%A7MS%20Office%E6%97%A0%E7%BA%B8%E5%8C%96%E8%80%83%E8%AF%95%E6%A8%A1%E6%8B%9F%E8%BD%AF%E4%BB%B6.exe';
  await context.captureSafariUrlDirectly({ url: exeUrl, tabId: 3 });
  await context.captureSafariUrlDirectly({ url: exeUrl.replace('exe2.webgetstore.com', 'cdn.example.net'), tabId: 4 });
  assert.deepEqual(names, dispositions);
  assert.deepEqual(requests, []);
});

test('Safari host cleans pasted URLs in local rule add and edit fields before saving', () => {
  const hostScript = fs.readFileSync(safariHostScriptPath, 'utf8');
  class Element {
    value = '';
    children = [];
    handlers = {};
    dataset = {};
    classList = { toggle() {} };
    setAttribute() {}
    focus() {}
    select() {}
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    dispatchEvent(event) {
      this.handlers[event.type]?.({ ...event, currentTarget: this });
    }
  }
  const elements = new Map();
  const document = {
    createElement: () => new Element(),
    createElementNS: () => new Element(),
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new Element());
      return elements.get(selector);
    },
  };
  const sent = [];
  const context = {
    document, URL, TextEncoder,
    Event: class { constructor(type) { this.type = type; } },
    webkit: { messageHandlers: { controller: { postMessage: (message) => sent.push(message) } } },
  };
  vm.runInNewContext(hostScript, context);
  const input = document.querySelector('#rule-search');
  const paste = (field, value) => {
    let prevented = false;
    field.handlers.paste({
      currentTarget: field,
      clipboardData: { getData: () => value },
      preventDefault: () => { prevented = true; },
    });
    return prevented;
  };

  assert.ok(paste(input, ' https://Example.com/fetch?token=temporary&download=1#detail '));
  assert.equal(input.value, 'example.com/fetch');
  assert.equal(context.cleanPastedLocalRule('http://EXAMPLE.com:8080/get?key=temporary'), 'example.com:8080/get');
  assert.equal(context.cleanPastedLocalRule('https:///example.com/file/'), '');
  assert.equal(context.cleanPastedLocalRule('example.com/file/?token=temporary'), null);
  assert.equal(context.cleanPastedLocalRule('iframe:https://example.com/download?id=temporary'), 'iframe:example.com/download');
  assert.equal(context.isValidLocalRule('iframe:example.com'), true);
  assert.equal(context.isValidLocalRule('iframe:*.cdn.example.com'), true);
  assert.equal(context.isValidLocalRule('cdn*.example.com'), false);
  assert.equal(context.isValidLocalRule('*.127.0.0.1'), false);
  assert.equal(context.cleanPastedLocalRule('https://cdn.example.com/'), 'cdn.example.com');
  assert.equal(context.cleanPastedLocalRule('iframe:https://*.cdn.example.com'), null);
  const { buildSafariDownloadAllowlistPatterns } = require('../lib/config-defaults.js');
  const matches = (rule, url) => buildSafariDownloadAllowlistPatterns(rule).some((pattern) => new RegExp(pattern).test(url));
  const slashRule = context.cleanPastedLocalRule('https://example.com/file/?ticket=test');
  assert.equal(slashRule, '=example.com/file/');
  assert.ok(matches(slashRule, 'https://example.com/file/?ticket=new'));
  assert.equal(matches(slashRule, 'https://example.com/file'), false);
  assert.equal(matches(slashRule, 'https://example.com/file/other'), false);
  assert.ok(matches('example.com/file/', 'https://example.com/file/other'));
  const starRule = context.cleanPastedLocalRule('https://example.com/a/*/get?ticket=test');
  assert.equal(starRule, '=example.com/a/*/get');
  assert.ok(matches(starRule, 'https://example.com/a/*/get'));
  assert.equal(matches(starRule, 'https://example.com/a/other/get'), false);
  assert.ok(matches('example.com/a/*/get', 'https://example.com/a/other/get'));
  assert.equal(sent.length, 0);
  document.querySelector('#rule-search-form').handlers.submit({ preventDefault() {} });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].rules, 'example.com/fetch');

  const list = document.querySelector('#local-rule-list');
  list.children[0].children[1].handlers.click();
  const edit = list.children[0].children[0];
  assert.ok(paste(edit, 'https://example.com/releases/a%20b?x=1#info'));
  assert.equal(edit.value, 'example.com/releases/a%20b');
  assert.equal(sent.length, 1);
  assert.ok(paste(edit, 'https://user:secret@example.com/private'));
  assert.equal(edit.value, 'example.com/releases/a%20b');
  assert.ok(paste(edit, 'https://example.com/?token=temporary'));
  assert.equal(edit.value, 'example.com/releases/a%20b');
  assert.equal(paste(edit, 'example.com/get?download=1'), false);
  assert.equal(paste(edit, 'example.com/releases/*/package'), false);
  assert.equal(sent.length, 1);
  edit.handlers.keydown({ key: 'Enter' });
  assert.equal(sent[1].rules, 'example.com/releases/a%20b');
  const baseState = { rules: '', source: '', status: '', version: '2' };
  const status = document.querySelector('#rule-status');
  context.showRules({ ...baseState, remoteCount: '3', remoteCommit: 'ec56d7a6987e25314de27c39fde67d89dc9bd9c6' });
  assert.equal(status.textContent, '远程规则 3 条 · 提交 ec56d7a');
  context.showRules({ ...baseState, remoteCount: '0' });
  assert.equal(status.textContent, '远程规则 0 条');
  context.showRules({ ...baseState, version: '', remoteCount: '' });
  assert.equal(status.textContent, '');
});

test('the online Weiyun rule spans regional download nodes and stays scoped to iframe paths', () => {
  const feed = require('../safari-rules.json');
  const build = loadSafariRedirectPatternBuilder({
    rules: feed.rules,
    remoteFrameRules: feed.iframeRules,
    frameRules: feed.iframeRules,
  });
  const rules = build({ captureExtensions: '!' });
  const [frameRule, duplicate] = rules.filter(({ resourceTypes }) => resourceTypes?.includes('sub_frame'));
  assert.ok(frameRule);
  assert.equal(duplicate, undefined);
  const matches = (rule, url) => new RegExp(rule.regexFilter).test(url);
  for (const host of ['gzi-download', 'njc-download', 'cqc-download']) {
    const url = `https://${host}.weiyun.com/ftn_handler/token/file.iso`;
    assert.ok(matches(frameRule, url));
    assert.equal(rules.some((rule) => rule !== frameRule && matches(rule, url)), false);
  }
  assert.equal(matches(frameRule, 'https://share.weiyun.com/view/file'), false);
});

test('repository Safari rule feed preserves bundled defaults and shares the app auto-sync URL', () => {
  const feed = require('../safari-rules.json');
  const defaults = require('../lib/config-defaults.js');
  const source = fs.readFileSync(safariViewControllerPath, 'utf8');
  assert.equal(feed.schemaVersion, 1);
  assert.deepEqual(Object.keys(feed).sort(), ['iframeRules', 'rules', 'schemaVersion']);
  assert.doesNotMatch(source, /feed\.version/);
  assert.match(source, /data == feedData/);
  assert.ok(feed.rules.length + feed.iframeRules.length <= 32);
  for (const rule of defaults.DEFAULT_SAFARI_DOWNLOAD_ALLOWLIST.split(', ')) assert.ok(feed.rules.includes(rule), rule);
  assert.ok(feed.rules.includes('d.apkpure.com'));
  const patterns = defaults.buildSafariDownloadAllowlistPatterns(feed.rules.join(', '));
  const matches = url => patterns.some(pattern => new RegExp(pattern).test(url));
  assert.ok(matches('https://d.apkpure.com/b/XAPK/com.HoYoverse.Planet?version=latest'));
  assert.ok(matches('https://d.apkpure.com/other/path'));
  assert.ok(!matches('https://www.apkpure.com/b/XAPK/com.HoYoverse.Planet'));
  assert.ok(!matches('https://d.apkpure.com.example.org/download'));
  assert.equal(patterns.length, feed.rules.length);
  assert.ok(source.includes('https://raw.githubusercontent.com/007ayong/Downlink/master/safari-rules.json'));
  assert.match(source, /store\.string\(forKey: "ruleFeedURL"\) \?\? Self\.defaultRuleFeed/);
  assert.match(source, /shared\.set\("", forKey: "ruleFeedURL"\)/);
  assert.match(source, /didFinish navigation:[^]*?syncRules\(\)[^]*?scheduledTimer\(withTimeInterval: 3600, repeats: true\)/);
});

test('Chrome and content-script probes resolve a Bilibili live CDN handoff without guessing other variants', async () => {
  const parent = 'https://d1--edge.bilivideo.com/live/index.m3u8';
  const variant = 'https://live-edge.v.smtcdns.net/live/sub/index.m3u8?cdn=1';
  const init = 'https://live-edge.v.smtcdns.net/live/sub/init.mp4?media=1';
  const unrelated = 'https://other.example/sub.m3u8';
  const master = (urls) => '#EXTM3U\n' +
    urls.map((url) => '#EXT-X-STREAM-INF:BANDWIDTH=2560000\n' + url).join('\n') + '\n';
  const live = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4?media=1"\n#EXTINF:6,\nsegment.m4s\n';
  const bytes = new Uint8Array(160);
  bytes.set([0x74, 0x6b, 0x68, 0x64], 4);
  const view = new DataView(bytes.buffer);
  view.setUint32(84, 1280 * 65536);
  view.setUint32(88, 720 * 65536);

  for (const [file, name] of [
    ['popup-app.js', 'probeMediaMetadataInMainWorld'],
    ['content-script.js', 'probeMediaMetadataInPage'],
  ]) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const start = text.indexOf('function ' + name + '(');
    const end = text.indexOf('\n' + (file === 'popup-app.js' ? 'function ' : '  function '), start + 10);
    for (const [urls, sourceHost, child, result, expectedRequests] of [
      [[variant], 'live.bilibili.com', live, [1280, 720, true], [variant, init]],
      [[variant], 'live.bilibili.com', live + '#EXT-X-ENDLIST\n', [0, 0, undefined], [variant]],
      [[variant], 'live.bilibili.com', 'x'.repeat(65537), [0, 0, undefined], [variant]],
      [[variant, unrelated], 'live.bilibili.com', live, [0, 0, undefined], []],
      [[unrelated], 'live.bilibili.com', live, [0, 0, undefined], []],
      [[variant], 'example.com', live, [0, 0, undefined], []],
    ]) {
      const requests = [];
      class ManifestXHR {
        open() {}
        setRequestHeader() {}
        abort() {}
        send() {
          this.status = 200;
          this.responseURL = parent;
          this.response = new TextEncoder().encode(master(urls)).buffer;
          queueMicrotask(() => this.onload());
        }
      }
      const probe = vm.runInNewContext(text.slice(start, end) + '\n' + name, {
        URL, TextDecoder, ArrayBuffer, Uint8Array, DataView, AbortController,
        location: { hostname: sourceHost }, XMLHttpRequest: ManifestXHR, setTimeout, clearTimeout,
        fetch: async (url, options) => {
          requests.push(url);
          assert.equal(options.credentials, 'omit');
          assert.equal(options.redirect, 'error');
          assert.equal(options.headers.Range, url === variant ? 'bytes=0-65535' : 'bytes=0-262143');
          return url === variant ? new Response(child) : new Response(bytes);
        },
        document: { createElement: () => ({ style: {}, addEventListener() {} }), body: { appendChild() {} } },
      });
      const actual = file === 'popup-app.js' ? await probe(parent) :
        await new Promise((resolve) => probe({ resourceUrl: parent, kind: 'video' }, resolve));
      assert.equal(actual.ok, true);
      assert.deepEqual([actual.width, actual.height, actual.isLive], result, file);
      assert.deepEqual(requests, expectedRequests, file);
      assert.equal(actual.duration, 0);
    }
  }
});

test('FLV source probe finds portrait dimensions in streaming metadata and cancels after the header', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'content-script.js'), 'utf8');
  const start = source.indexOf('  function probeMediaMetadataInPage(');
  const end = source.indexOf('\n  function ', start + 4);
  const key = (name) => Buffer.concat([Buffer.from([0, name.length]), Buffer.from(name)]);
  const number = (n) => { const field = Buffer.alloc(9); field.writeDoubleBE(n, 1); return field; };
  const makeFlv = (width, height) => {
    const metadata = Buffer.concat([
      Buffer.from([2]), key('onMetaData'), Buffer.from([8, 0, 0, 0, 3]),
      key('duration'), number(480), key('height'), number(height), key('width'), number(width),
      Buffer.from([0, 0, 9]),
    ]);
    const header = Buffer.from([0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0]);
    const tag = Buffer.alloc(11);
    tag[0] = 18; tag.writeUIntBE(metadata.length, 1, 3);
    return Buffer.concat([header, tag, metadata]);
  };
  for (const [sample, expected] of [
    [makeFlv(1080, 1920), [1080, 1920]],
    [makeFlv(40000, 1920), null],
    [makeFlv(1080, 1920).subarray(0, 30), null],
    [Buffer.from('NOT FLV HEADER'), null],
    [Buffer.alloc(262145, 1), null],
  ]) {
    let cancelled = false;
    let reads = 0;
    let request;
    const chunks = [sample.subarray(0, 7), sample.subarray(7)];
    const probe = vm.runInNewContext(source.slice(start, end) + '\nprobeMediaMetadataInPage', {
      URL, TextDecoder, Uint8Array, DataView, AbortController, setTimeout, clearTimeout,
      fetch: async (url, options) => {
        request = { url, options };
        return { ok: true, body: { getReader: () => ({
          read: async () => {
            reads += 1;
            return chunks.length ? { value: chunks.shift(), done: false } : { done: true };
          },
          cancel: async () => { cancelled = true; },
        }) } };
      },
    });
    const result = await new Promise((resolve) => probe({
      probeFlv: true, resourceUrl: 'https://cdn.example/live.flv',
    }, resolve));
    assert.equal(cancelled, true);
    assert.equal(request.options.signal.aborted, true);
    assert.equal(request.options.credentials, 'omit');
    assert.equal(request.options.redirect, 'error');
    assert.equal(request.options.headers.Range, 'bytes=0-262143');
    if (expected) {
      assert.equal(reads, 2);
      assert.deepEqual([result.width, result.height], expected);
      assert.equal('duration' in result || 'isLive' in result, false);
    } else {
      assert.equal(result.ok, false);
    }
  }
});

test('Safari handles the same Instagram player updates as Chromium and Firefox', () => {
  const handler = source => source.match(/case 'MEDIA_PLAYER_UPDATE':[\s\S]*?(?=case 'GET_STATE':)/)?.[0];
  const shared = handler(fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8'));
  assert.ok(shared?.includes('mediaManager.updatePlayer'));
  assert.equal(handler(fs.readFileSync(safariBackgroundPath, 'utf8')), shared);
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(safariBackgroundPath), 'manifest.json'), 'utf8'));
  const player = manifest.content_scripts.find(entry => entry.js?.includes('lib/instagram-player.js'));
  assert.equal(player.world, 'MAIN');
  assert.deepEqual(player.matches, ['https://*.instagram.com/*']);
});

test('Safari stops a send if downloader changes while request headers are loading', async () => {
  const source = fs.readFileSync(safariBackgroundPath, 'utf8');
  const start = source.indexOf('async function sendTask(');
  const context = {
    config: { downloaderType: 'aria2' },
    hydrateSafariTaskRequestContext: async (task) => {
      context.config = { downloaderType: 'fluxdown' };
      return task;
    },
    sendTaskToDownloader: () => assert.fail('must not forward to another downloader'),
    t: (key) => key,
  };
  vm.runInNewContext(source.slice(start, source.indexOf('\n}', start) + 2), context);
  const result = await context.sendTask({ url: 'https://example.com/video.mp4' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'downloaderChanged');
});

test('Safari serializes capture and menu clicks with switches and reports the committed target on failure', async () => {
  const source = readSafariBackground();
  const gate = Promise.withResolvers();
  const sent = [];
  const config = { downloaderType: 'aria2' };
  let receive, click;
  const runtime = { URL };
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(safariBackgroundPath), 'lib/background-shared.js'), 'utf8'), runtime);
  const context = {
    shared: runtime.BackgroundShared,
    config, configReady: Promise.resolve(),
    chrome: {
      runtime: { onMessage: { addListener(fn) { receive = fn; } }, onInstalled: { addListener() {} } },
      contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    },
    async saveConfigAndSync(next) {
      if (next.downloaderType === 'aria2') throw new Error('quota');
      await gate.promise;
      Object.assign(config, next);
    },
    shouldConfirmBeforeSend: () => false,
    isLanrarVerificationDownloadUrl: () => false,
    filenameFromLanzouUrl: () => '',
    requestHeadersCache: new Map(),
    getCookieHeaderForUrl: async () => '',
    async sendTask(task) { sent.push([config.downloaderType, task.url]); return { ok: true }; },
  };
  const start = source.indexOf('let settingsSaved =');
  vm.runInNewContext(source.slice(start, source.indexOf('chrome.tabs.onRemoved.addListener', start))
    + source.slice(source.indexOf('async function queueOrSendCapturedDownload'), source.indexOf('async function resolveSafariDownloadMetadata')), context);
  const save = (downloaderType) => new Promise((resolve) =>
    receive({ type: 'SAVE_CONFIG', config: { downloaderType } }, {}, resolve));
  const change = save('fluxdown');
  await new Promise((resolve) => setImmediate(resolve));
  const capture = context.queueOrSendCapturedDownload({ url: 'https://example.com/auto.zip' });
  const stale = click({ menuItemId: 'send-to-aria2', linkUrl: 'https://example.com/old.zip' });
  assert.deepEqual(sent, []);
  gate.resolve();
  await Promise.all([change, capture, stale]);
  const failed = await save('aria2');
  assert.equal(failed.ok, false);
  assert.equal(failed.downloaderType, 'fluxdown');
  await click({ menuItemId: 'send-to-fluxdown', linkUrl: 'https://example.com/new.zip' });
  const cookies = Promise.withResolvers();
  context.getCookieHeaderForUrl = () => cookies.promise;
  const reading = click({ menuItemId: 'send-to-fluxdown', linkUrl: 'https://example.com/stale.zip' });
  await new Promise(setImmediate);
  await save('gopeed');
  cookies.resolve('');
  await reading;
  assert.deepEqual(sent, [['fluxdown', 'https://example.com/auto.zip'], ['fluxdown', 'https://example.com/new.zip']]);
  sent.length = 0;
  const menuItemId = 'send-to-gopeed';
  const file = 'https://example.com/file.zip?token=a%2Fb';
  const magnet = 'magnet:?xt=urn:btih:' + 'a'.repeat(40) + '&dn=Test%20File';
  await click({ menuItemId, selectionText: '  ' + file + '\n' });
  await click({ menuItemId, selectionText: magnet, linkUrl: file });
  for (const selectionText of ['text', 'javascript:alert(1)', 'magnet:?dn=test', file + ' ' + file]) {
    await click({ menuItemId, selectionText });
  }
  assert.deepEqual(sent, [['gopeed', file], ['gopeed', magnet]]);
});

test('Safari bridge returns a live confirmation before a stalled 302 probe and supports retry after dismissal', async () => {
  const source = readSafariBackground();
  const url = 'https://d.apkpure.com/b/XAPK/com.HoYoverse.Planet?version=latest';
  const pendingDownloads = {};
  const timers = new Map();
  const opened = [];
  let probes = 0;
  const context = {
    ...require('../filename-logic.js'),
    URL, AbortController, pendingDownloads, configReady: Promise.resolve(), settingsSaved: null,
    config: { autoCapture: true, safariDownloadAllowlist: 'd.apkpure.com/b/' },
    ConfigDefaults: require('../lib/config-defaults.js'),
    safariUrlCaptureClaims: new Map(), requestHeadersCache: new Map(), responseHeadersCache: new Map(),
    cleanExpired() {}, writeProbeLog() {}, broadcastUpdate() {},
    isSafariDnrBypassActive: async () => false, isDownloadInterceptionBlockedForSource: () => false,
    getCookieHeaderForUrl: async () => '', deriveOrigin: () => '', normalizeIntentUrl: value => value,
    filenameFromSafariRedirectUrl: () => '', shouldConfirmBeforeSend: () => true,
    openTaskSurfaceForTask: async item => opened.push(item.key),
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    fetch(target, options) {
      probes++;
      context.observeFilenameRedirect({ url: target, tabId: -1, method: options.method },
        'https://data.winudf.com/XAPK/id?filename=Petit+Planet.xapk');
      return new Promise(() => {});
    },
  };
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  vm.runInNewContext(section('let appSafariRules;', 'function filenameFromSafariRedirectUrl')
    + section('function normalizeSourceFilename', 'function rememberDownloadClickIntent')
    + section('function scheduleSafariBridgePendingSurface', 'function scheduleSafariBridgeRecovery')
    + section('async function enqueuePendingDownload', 'function getResponseHeaderValue')
    + section('async function queueOrSendCapturedDownload', 'function createResponseCaptureGate'), context);
  const click = () => context.captureSafariUrlDirectly({ url, tabId: 3, openPendingSurface: false });
  const fire = async ms => {
    for (const [fn, delay] of [...timers]) if (delay === ms) { timers.delete(fn); fn(); }
    await new Promise(resolve => setImmediate(resolve));
  };
  const result = await click();
  assert.equal(result.pending, true);
  const first = pendingDownloads[result.key];
  assert.equal(first.filenameResolving, true);
  context.scheduleSafariBridgePendingSurface(result.key);
  await fire(300);
  assert.deepEqual(opened, [result.key]);
  assert.equal((await click()).key, result.key);
  assert.equal(probes, 1);
  delete pendingDownloads[result.key];
  const retry = await click();
  assert.notEqual(retry.key, result.key);
  await fire(2000);
  assert.equal(pendingDownloads[result.key], undefined);
  assert.equal(pendingDownloads[retry.key].filenameResolving, false);
  assert.equal(pendingDownloads[retry.key].filename, 'Petit Planet.xapk');
});
