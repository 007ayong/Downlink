// background.js — Downlink Service Worker
// 拆分为：基础工具 / 下载器适配 / 事件注册

const PROBE_LOG_KEY = 'downlinkSafariProbeLogs';
let probeLogWritePromise = Promise.resolve();

function readProbeLogs() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (stored) => {
      if (settled) return;
      settled = true;
      resolve(Array.isArray(stored?.[PROBE_LOG_KEY]) ? stored[PROBE_LOG_KEY] : []);
    };
    try {
      const result = chrome.storage.local.get({ [PROBE_LOG_KEY]: [] }, finish);
      result?.then?.(finish).catch?.(() => finish({}));
    } catch {
      finish({});
    }
  });
}

function persistProbeLogs(logs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const result = chrome.storage.local.set({ [PROBE_LOG_KEY]: logs }, finish);
      result?.then?.(finish).catch?.(finish);
      if (!result && chrome.runtime?.lastError) finish();
    } catch {
      finish();
    }
  });
}

function writeProbeLog(message, data = {}) {
  const entry = { time: new Date().toISOString(), message, data };
  console.log(`[Downlink Safari probe] ${message}`, data);
  probeLogWritePromise = probeLogWritePromise
    .catch(() => {})
    .then(async () => {
      const previous = await readProbeLogs();
      await persistProbeLogs([...previous.slice(-99), entry]);
    })
    .catch((error) => {
    console.error('[Downlink Safari probe] failed to persist log', error);
    });
}

self.addEventListener('error', (event) => {
  writeProbeLog('top-level error', { message: event.message, filename: event.filename, lineno: event.lineno, colno: event.colno, error: event.error?.stack || String(event.error || '') });
});
self.addEventListener('unhandledrejection', (event) => {
  writeProbeLog('unhandledrejection', { reason: event.reason?.stack || String(event.reason || '') });
});

writeProbeLog('background script start');

if (!globalThis.ConfigDefaults || !globalThis.BackgroundShared || !globalThis.BackgroundDownloaders || !globalThis.BackgroundMedia) {
  try {
    importScripts(
      'filename-logic.js',
      'lib/config-defaults.js',
      'lib/i18n.js',
      'lib/background-shared.js',
      'lib/background-downloaders.js',
      'lib/media-adapters.js',
      'lib/media-instagram.js',
      'lib/media-douyin.js',
      'lib/media-twitter.js',
      'lib/background-media.js',
    'lib/motrix-client.js',
    'lib/background-motrix.js'
    );
    writeProbeLog('importScripts fallback ok');
  } catch (error) {
    writeProbeLog('importScripts fallback failed', { message: error?.message || String(error), stack: error?.stack || '' });
  }
} else {
  writeProbeLog('manifest background dependencies ready');
}
const {
  DEFAULT_CAPTURE_EXTENSIONS,
} = globalThis.ConfigDefaults;
const DEFAULT_MEDIA_SNIFFING_BLACKLIST = globalThis.ConfigDefaults.DEFAULT_MEDIA_SNIFFING_BLACKLIST;
const DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST = globalThis.ConfigDefaults.DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST;
const DEFAULT_ARIA2_TRACKER_SUBSCRIPTION = 'https://ngosang.github.io/trackerslist/trackers_best.txt';
const CONFIG_STORAGE_AREA_KEY = '__downlinkConfigStorageArea';

const DEFAULT_CONFIG = {
  language: 'auto',
  downloaderType: 'aria2',
  aria2Rpc: 'http://localhost:6800/jsonrpc',
  aria2Secret: '',
  aria2Profiles: [],
  aria2ActiveProfileId: '',
  aria2Silent: false,
  aria2CustomSaveEnabled: false,
  aria2SaveLocations: [],
  aria2TrackerSubscriptions: [DEFAULT_ARIA2_TRACKER_SUBSCRIPTION],
  aria2Trackers: [],
  aria2TrackersUpdatedAt: 0,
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
  externalLauncherPath: '/start-headless-download',
  abDownloadSilent: false,
  autoCapture: true,
  mediaSniffingEnabled: false,
  mediaSniffingBlacklist: DEFAULT_MEDIA_SNIFFING_BLACKLIST,
  mediaSniffingBlacklistOverrides: null,
  downloadInterceptionBlacklist: DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST,
  downloadInterceptionBlacklistOverrides: null,
  captureExtensions: DEFAULT_CAPTURE_EXTENSIONS,
  captureExtensionNotes: {},
  captureExtensionOverrides: null,
  safariDownloadAllowlist: globalThis.ConfigDefaults.DEFAULT_SAFARI_DOWNLOAD_ALLOWLIST,
  safariDownloadRuleOverrides: null,
  captureMime: true,
};
const MACOS_TAG_COLORS = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#af52de', '#8e8e93'];
const i18n = globalThis.Localization || {};
const t = i18n.t || ((key, substitutions, fallback = key) => {
  if (fallback && substitutions !== undefined) {
    const values = Array.isArray(substitutions) ? substitutions : [substitutions];
    return String(fallback).replace(/\$(\d+)/g, (_, index) => String(values[Number(index) - 1] ?? ''));
  }
  return fallback || key;
});

const shared = globalThis.BackgroundShared;
const downloaders = globalThis.BackgroundDownloaders;
const mediaModule = globalThis.BackgroundMedia;

const {
  cleanExpired,
  classifyDownloadCandidate,
  decodeHttpFilename,
  deriveOrigin,
  dirname,
  extOf,
  fallbackMediaFilename,
  filenameFromCD,
  filenameFromLanzouUrl,
  filenameFromUrl,
  isDirectMediaResource,
  isLowQualityFilename,
  sanitizeFilenamePart,
} = shared;

let config = { ...DEFAULT_CONFIG };
let tasks = {};
let pendingDownloads = {};
let hiddenTaskGids = {};
let uiAlert = null;
let taskSurfaceOpenPromise = null;
let taskFallbackWindowOpenPromise = null;
let taskFallbackWindowId = null;
let autoCaptureTogglePromise = Promise.resolve();
const mediaBlacklistBlockedTabs = new Set();
const youTubePageTabs = new Set();

const markedUrls = new Map();
const downloadClickIntents = new Map();
const responseCaptureClaims = new Map();
const pendingBrowserDownloadCaptures = new Map();
const requestHeadersCache = new Map();
const mediaRequestHeadersCache = new Map();
const responseHeadersCache = new Map();
const redirectIntents = new Map();
const dnrNavigationCandidates = new Map();
const dnrRedirectBridgeNavigations = new Map();
const safariCommittedTabPages = new Map();
const safariCreatedNavigationSources = new Map();
const safariUrlCaptureClaims = new Map();
const safariDnrBypassRules = new Map();
let safariDnrQueue = Promise.resolve();
let safariDnrBypassRecovery;
let safariDownloadRulesKey;
let safariInstalledDownloadRuleIds;
let safariInstalledDownloadBridge = '';
let safariBridgeKeepalivePending = false;
const SAFARI_DOWNLOAD_REDIRECT_RULE_IDS = Array.from({ length: 100 }, (_, index) => 80000001 + index);
const SAFARI_DOWNLOAD_BYPASS_RULE_ID_BASE = 81000000;
const SAFARI_NATIVE_APP_ID = 'cc.winapps.downlink';
const SAFARI_LOCAL_BRIDGE_KEEPALIVE_MS = 5000;
const EXTERNAL_LAUNCHER_TIMEOUT_MS = 3000;
let safariLocalBridgeUrl = '';
let safariLocalBridgeStartPromise = null;
let safariLocalBridgeKeepaliveTimer = null;
let activeConfigStorageArea = '';
let contextMenuRefreshVersion = 0;
const backgroundSessionStartedAt = Date.now();
const RESTORED_DOWNLOAD_GRACE_MS = 5000;
function getRuntimeLastErrorMessage() {
  try {
    return chrome.runtime?.lastError?.message || '';
  } catch {
    return '';
  }
}

function storageGet(area, defaults) {
  return new Promise((resolve, reject) => {
    if (!area?.get) {
      reject(new Error('storage area unavailable'));
      return;
    }
    try {
      const result = area.get(defaults, (stored) => {
        const error = getRuntimeLastErrorMessage();
        if (error) reject(new Error(error));
        else resolve(stored || {});
      });
      if (result && typeof result.then === 'function') {
        result.then((stored) => resolve(stored || {})).catch(reject);
      }
    } catch (error) {
      reject(error);
    }
  });
}

function storageSet(area, values) {
  return new Promise((resolve, reject) => {
    if (!area?.set) {
      reject(new Error('storage area unavailable'));
      return;
    }
    try {
      const result = area.set(values, () => {
        const error = getRuntimeLastErrorMessage();
        if (error) reject(new Error(error));
        else resolve();
      });
      if (result && typeof result.then === 'function') {
        result.then(resolve).catch(reject);
      }
    } catch (error) {
      reject(error);
    }
  });
}

const ARIA2_ORIGINAL_URI_STORAGE_KEY = 'aria2OriginalUris';
const MAX_ARIA2_ORIGINAL_URI_RECORDS = 2000;
const ARIA2_TASK_META_STORAGE_KEY = 'aria2TaskMeta';
const RAYBURST_PENDING_STORAGE_KEY = 'rayburstPendingRequests';
const MAX_RAYBURST_PENDING_REQUESTS = 20;
const MAX_ARIA2_TASK_META_RECORDS = 2000;
const ARIA2_MANAGER_METHODS = new Set([
  'getGlobalStat',
  'tellActive',
  'tellWaiting',
  'tellStopped',
  'tellStatus',
  'pause',
  'pauseAll',
  'unpause',
  'unpauseAll',
  'remove',
  'forceRemove',
  'purgeDownloadResult',
  'removeDownloadResult',
  'changeGlobalOption',
  'getGlobalOption',
  'addUri',
  'getOption',
]);

function getRayburstStorageArea() {
  return chrome.storage.session || chrome.storage.local;
}

async function readPendingRayburstRequests() {
  const stored = await storageGet(getRayburstStorageArea(), { [RAYBURST_PENDING_STORAGE_KEY]: {} });
  const requests = stored?.[RAYBURST_PENDING_STORAGE_KEY];
  return requests && typeof requests === 'object' ? requests : {};
}

async function getPendingRayburstRequest(fingerprint) {
  return (await readPendingRayburstRequests())[fingerprint] || null;
}

async function savePendingRayburstRequest(fingerprint, request) {
  const requests = await readPendingRayburstRequests();
  requests[fingerprint] = request;
  const entries = Object.entries(requests).slice(-MAX_RAYBURST_PENDING_REQUESTS);
  const storageArea = getRayburstStorageArea();
  try {
    await storageSet(storageArea, { [RAYBURST_PENDING_STORAGE_KEY]: Object.fromEntries(entries) });
  } catch (error) {
    await storageSet(storageArea, { [RAYBURST_PENDING_STORAGE_KEY]: {} }).catch(() => {});
    throw error;
  }
}

async function removePendingRayburstRequest(fingerprint) {
  const requests = await readPendingRayburstRequests();
  if (!Object.prototype.hasOwnProperty.call(requests, fingerprint)) return;
  delete requests[fingerprint];
  await storageSet(getRayburstStorageArea(), { [RAYBURST_PENDING_STORAGE_KEY]: requests });
}
const ARIA2_REMOVE_METHODS = new Set(['remove', 'forceRemove', 'removeDownloadResult']);
const ARIA2_TASK_RESULT_METHODS = new Set(['tellActive', 'tellWaiting', 'tellStopped', 'tellStatus']);
let aria2OriginalUris = {};
let aria2OriginalUrisReady = Promise.resolve();
let aria2OriginalUrisWrite = Promise.resolve();
let aria2TaskMeta = {};
let aria2TaskMetaReady = Promise.resolve();
let aria2TaskMetaWrite = Promise.resolve();

function normalizeAria2OriginalUris(value) {
  if (!Array.isArray(value)) return [];
  return value.map((uri) => String(uri || '').trim()).filter(Boolean);
}

async function loadAria2OriginalUris() {
  try {
    const stored = await storageGet(chrome.storage.local, { [ARIA2_ORIGINAL_URI_STORAGE_KEY]: {} });
    const saved = stored?.[ARIA2_ORIGINAL_URI_STORAGE_KEY];
    if (!saved || typeof saved !== 'object') return;
    aria2OriginalUris = Object.fromEntries(
      Object.entries(saved)
        .map(([gid, uris]) => [String(gid), normalizeAria2OriginalUris(uris)])
        .filter(([, uris]) => uris.length),
    );
  } catch {
    aria2OriginalUris = {};
  }
}

aria2OriginalUrisReady = loadAria2OriginalUris();

function normalizeAria2TaskMeta(value) {
  const addedAt = Number(value?.addedAt) || 0;
  return addedAt > 0 ? { addedAt } : null;
}

async function loadAria2TaskMeta() {
  try {
    const stored = await storageGet(chrome.storage.local, { [ARIA2_TASK_META_STORAGE_KEY]: {} });
    const saved = stored?.[ARIA2_TASK_META_STORAGE_KEY];
    if (!saved || typeof saved !== 'object') return;
    aria2TaskMeta = Object.fromEntries(
      Object.entries(saved)
        .map(([gid, meta]) => [String(gid), normalizeAria2TaskMeta(meta)])
        .filter(([, meta]) => meta),
    );
  } catch {
    aria2TaskMeta = {};
  }
}

aria2TaskMetaReady = loadAria2TaskMeta();

function getAria2TaskAddedAt(gid) {
  const key = String(gid || '').trim();
  return Number(aria2TaskMeta[key]?.addedAt) || Number(tasks[key]?.addedAt) || 0;
}

function rememberAria2TaskAddedAtIfMissing(gid) {
  const key = String(gid || '').trim();
  const existing = getAria2TaskAddedAt(key);
  if (!key || existing > 0) return { addedAt: existing, write: Promise.resolve() };

  const addedAt = Date.now();
  aria2TaskMeta[key] = { addedAt, source: 'first-observed' };
  return { addedAt, write: rememberAria2TaskAddedAt(key, addedAt) };
}

function rememberAria2TaskAddedAt(gid, addedAt = Date.now()) {
  const key = String(gid || '').trim();
  const value = Number(addedAt) || 0;
  if (!key || value <= 0) return Promise.resolve();

  aria2TaskMetaWrite = aria2TaskMetaWrite
    .catch(() => {})
    .then(async () => {
      await aria2TaskMetaReady;
      aria2TaskMeta[key] = { addedAt: value };
      const keys = Object.keys(aria2TaskMeta);
      if (keys.length > MAX_ARIA2_TASK_META_RECORDS) {
        keys
          .sort((a, b) => aria2TaskMeta[a].addedAt - aria2TaskMeta[b].addedAt)
          .slice(0, keys.length - MAX_ARIA2_TASK_META_RECORDS)
          .forEach((oldKey) => delete aria2TaskMeta[oldKey]);
      }
      await storageSet(chrome.storage.local, { [ARIA2_TASK_META_STORAGE_KEY]: aria2TaskMeta });
    })
    .catch((error) => {
      console.warn('[Downlink][aria2] failed to persist task creation time', error);
    });
  return aria2TaskMetaWrite;
}

function forgetAria2TaskAddedAt(gids) {
  const keys = (Array.isArray(gids) ? gids : [gids])
    .map((gid) => String(gid || '').trim())
    .filter(Boolean);
  if (!keys.length) return Promise.resolve();

  aria2TaskMetaWrite = aria2TaskMetaWrite
    .catch(() => {})
    .then(async () => {
      await aria2TaskMetaReady;
      keys.forEach((key) => delete aria2TaskMeta[key]);
      await storageSet(chrome.storage.local, { [ARIA2_TASK_META_STORAGE_KEY]: aria2TaskMeta });
    })
    .catch((error) => {
      console.warn('[Downlink][aria2] failed to remove task creation time', error);
    });
  return aria2TaskMetaWrite;
}

function getAria2OriginalUris(gid) {
  const remembered = normalizeAria2OriginalUris(aria2OriginalUris[String(gid || '')]);
  if (remembered.length) return remembered;
  const taskUrl = String(tasks[String(gid || '')]?.url || '').trim();
  return taskUrl ? [taskUrl] : [];
}

function rememberAria2OriginalUris(gid, uris) {
  const key = String(gid || '').trim();
  const normalized = normalizeAria2OriginalUris(uris);
  if (!key || !normalized.length) return Promise.resolve();

  aria2OriginalUrisWrite = aria2OriginalUrisWrite
    .catch(() => {})
    .then(async () => {
      await aria2OriginalUrisReady;
      aria2OriginalUris[key] = normalized;
      const keys = Object.keys(aria2OriginalUris);
      if (keys.length > MAX_ARIA2_ORIGINAL_URI_RECORDS) {
        keys.slice(0, keys.length - MAX_ARIA2_ORIGINAL_URI_RECORDS).forEach((oldKey) => {
          delete aria2OriginalUris[oldKey];
        });
      }
      await storageSet(chrome.storage.local, { [ARIA2_ORIGINAL_URI_STORAGE_KEY]: aria2OriginalUris });
    })
    .catch((error) => {
      console.warn('[Downlink][aria2] failed to persist original URI', error);
    });
  return aria2OriginalUrisWrite;
}

function forgetAria2OriginalUris(gids) {
  const keys = (Array.isArray(gids) ? gids : [gids])
    .map((gid) => String(gid || '').trim())
    .filter(Boolean);
  if (!keys.length) return Promise.resolve();

  aria2OriginalUrisWrite = aria2OriginalUrisWrite
    .catch(() => {})
    .then(async () => {
      await aria2OriginalUrisReady;
      keys.forEach((key) => delete aria2OriginalUris[key]);
      await storageSet(chrome.storage.local, { [ARIA2_ORIGINAL_URI_STORAGE_KEY]: aria2OriginalUris });
    })
    .catch((error) => {
      console.warn('[Downlink][aria2] failed to remove original URI', error);
    });
  return aria2OriginalUrisWrite;
}

async function attachAria2OriginalUris(result) {
  await Promise.all([aria2OriginalUrisReady, aria2TaskMetaReady]);
  const attach = async (task) => {
    if (!task || typeof task !== 'object') return task;
    const taskTime = rememberAria2TaskAddedAtIfMissing(task.gid);
    await taskTime.write;
    const addedAt = taskTime.addedAt;
    const enrichedTask = !task.addedTime && addedAt > 0
      ? { ...task, addedTime: String(Math.floor(addedAt / 1000)) }
      : task;
    const uris = getAria2OriginalUris(task.gid);
    return uris.length ? { ...enrichedTask, downlinkOriginalUris: uris } : enrichedTask;
  };
  return Array.isArray(result) ? Promise.all(result.map(attach)) : attach(result);
}

const { getCookieHeaderForUrl } = shared;

async function loadStoredConfig() {
  let canMigrate = true;
  const localStored = await storageGet(chrome.storage.local, null).catch(() => {
    canMigrate = false;
    return {};
  });
  const localConfig = Object.fromEntries(Object.keys(DEFAULT_CONFIG)
    .filter((key) => Object.prototype.hasOwnProperty.call(localStored, key))
    .map((key) => [key, localStored[key]]));
  let syncStored = {};
  if (localStored[CONFIG_STORAGE_AREA_KEY] !== 'local') {
    try {
      syncStored = await storageGet(chrome.storage.sync, null);
    } catch {
      canMigrate = false;
    }
  }
  // Migrate older sync-backed profiles, preserving the device's saved values
  // even when Safari returns an older, nonempty sync snapshot after restart.
  const restored = { ...DEFAULT_CONFIG, ...syncStored, ...localConfig };
  // An unreadable store is not an empty store. Never commit fallback values
  // or a migration marker until every required read has succeeded.
  if (canMigrate) {
    await storageSet(chrome.storage.local, {
      ...restored,
      [CONFIG_STORAGE_AREA_KEY]: 'local',
    }).catch(() => {});
  }
  activeConfigStorageArea = 'local';
  return restored;
}

function loadStoredConfigCallback(callback) {
  loadStoredConfig().then(callback).catch(() => callback(DEFAULT_CONFIG));
}

async function saveStoredConfig(nextConfig) {
  // Local persistence is required before acknowledging a successful save.
  await storageSet(chrome.storage.local, {
    ...nextConfig,
    [CONFIG_STORAGE_AREA_KEY]: 'local',
  });
  activeConfigStorageArea = 'local';
  return 'local';
}

function normalizeDomainBlacklist(value) {
  const entries = String(value || '')
    .split(/[\s,;]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .map((entry) => {
      if (entry === '*') return entry;
      try {
        return new URL(entry.includes('://') ? entry : `https://${entry}`).hostname.toLowerCase().replace(/^\.+|\.+$/g, '');
      } catch {
        return entry.replace(/^\.+|\.+$/g, '').split('/')[0].split(':')[0];
      }
    })
    .filter(Boolean);
  return [...new Set(entries)].join(',');
}

function normalizeMediaSniffingBlacklist(value) {
  return normalizeDomainBlacklist(value);
}

function normalizeDownloadInterceptionBlacklist(value) {
  return normalizeDomainBlacklist(value);
}

function isUrlBlockedByDomainBlacklist(url, blacklistValue) {
  const blacklist = normalizeDomainBlacklist(blacklistValue);
  if (!blacklist) return false;
  const entries = blacklist.split(',');
  if (entries.includes('*')) return true;
  let hostname = '';
  try {
    hostname = new URL(String(url || '')).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return false;
  }
  return entries.some((entry) => hostname === entry || hostname.endsWith(`.${entry}`));
}

function isMediaSniffingBlockedForUrl(url, nextConfig = config) {
  return isUrlBlockedByDomainBlacklist(url, nextConfig.mediaSniffingBlacklist);
}

function isDownloadInterceptionBlockedForUrl(url, nextConfig = config) {
  return isUrlBlockedByDomainBlacklist(url, nextConfig.downloadInterceptionBlacklist);
}

function isDownloadInterceptionBlockedForSource(...urls) {
  return urls.some((url) => isDownloadInterceptionBlockedForUrl(url, config));
}

function hostnameFromUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return parsed.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
}

function isBrowserLocalDownloadUrl(url = '') {
  try {
    return ['blob:', 'data:', 'filesystem:'].includes(new URL(String(url || '')).protocol);
  } catch {
    return /^(blob|data|filesystem):/i.test(String(url || ''));
  }
}

let appSafariRules;
let publishedSafariRules;
let publishedSafariFrameRules;

function effectiveSafariRules(nextConfig = config) {
  const defaults = globalThis.ConfigDefaults;
  const baseline = defaults.DEFAULT_SAFARI_DOWNLOAD_ALLOWLIST;
  const local = appSafariRules?.frameRules?.length && !appSafariRules.localRules
    ? nextConfig.safariDownloadAllowlist ?? baseline
    : appSafariRules?.localRules ?? nextConfig.safariDownloadAllowlist ?? baseline;
  if (!appSafariRules?.rules?.length) return local;
  const overrides = defaults.getSafariDownloadRuleOverrides(local, baseline);
  return defaults.resolveSafariDownloadRules(local, overrides, [baseline, ...appSafariRules.rules].join(', '));
}

async function refreshAppSafariRules() {
  const initialRules = config.safariDownloadAllowlist;
  const response = await Promise.race([
    sendSafariNativeMessage({ type: 'GET_SAFARI_RULES', initialRules }),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]).catch(() => undefined);
  if (response && typeof response === 'object') {
    const defaults = globalThis.ConfigDefaults;
    const valid = (rule) => typeof rule === 'string' && defaults.buildSafariDownloadAllowlistPatterns(rule).length === 1;
    const local = typeof response.localRules === 'string'
      ? response.localRules.split(/[,\n]/).map((rule) => rule.trim())
      : undefined;
    appSafariRules = {
      localRules: local?.filter(valid).join(', '),
      frameRules: local?.filter((rule) => rule.startsWith('iframe:'))
        .map((rule) => rule.slice('iframe:'.length)).filter(valid),
      rules: Array.isArray(response.rules) ? response.rules.filter(valid) : [],
      remoteFrameRules: Array.isArray(response.iframeRules) ? response.iframeRules.filter(valid) : [],
    };
  }
  const rules = effectiveSafariRules();
  const frameRules = effectiveSafariFrameRules();
  if (rules !== publishedSafariRules || frameRules !== publishedSafariFrameRules) {
    await storageSet(chrome.storage.local, {
      effectiveSafariDownloadRules: rules,
      effectiveSafariFrameDownloadRules: frameRules,
    });
    publishedSafariRules = rules;
    publishedSafariFrameRules = frameRules;
  }
}

function effectiveSafariFrameRules() {
  return [...new Set([
    ...(appSafariRules?.frameRules || []),
    ...(appSafariRules?.remoteFrameRules || []),
  ])].join(', ');
}

function safariFrameDownloadPatterns() {
  return globalThis.ConfigDefaults.buildSafariDownloadAllowlistPatterns(effectiveSafariFrameRules());
}

function matchesSafariFrameDownloadRule(url) {
  return safariFrameDownloadPatterns().some((pattern) => new RegExp(pattern).test(url));
}

function buildSafariDownloadRedirectPatterns(nextConfig = config) {
  const configuredExtensions = String(nextConfig.captureExtensions || '')
    .split(',')
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean);
  const matchAnyExtension = !configuredExtensions.length || configuredExtensions.includes('*');
  const extensionPatterns = matchAnyExtension
    ? ['^(https?://[^/?#]+/[^?#]*\\.[a-zA-Z0-9]+(?:[?][^#]*)?)$']
    : configuredExtensions.filter((extension) => extension !== globalThis.ConfigDefaults.NO_CAPTURE_EXTENSIONS && !extension.startsWith('@volume-')).map((extension) => {
      const escaped = extension.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Capture the complete URL so regexSubstitution can carry it through
      // the loopback bridge even when DNR runs before webRequest observers.
      return `^(https?://[^/?#]+/[^?#]*\\.${escaped}(?:[?][^#]*)?)$`;
    });
  const volumePatterns = matchAnyExtension ? [] : (globalThis.ArchiveVolumes?.suffixPatterns(configuredExtensions) || [])
    .map((pattern) => `^(https?://[^/?#]+/(?:[^?#]*/)?[^/?#]+${pattern}(?:[?][^#]*)?)$`);
  const allowlistPatterns = globalThis.ConfigDefaults.buildSafariDownloadAllowlistPatterns(effectiveSafariRules(nextConfig));
  return [
    ...[...extensionPatterns, ...volumePatterns].map((regexFilter) => ({ regexFilter, isUrlFilterCaseSensitive: false })),
    ...allowlistPatterns.map((regexFilter) => ({ regexFilter, isUrlFilterCaseSensitive: true })),
    ...safariFrameDownloadPatterns().map((regexFilter) => ({
      regexFilter,
      isUrlFilterCaseSensitive: true,
      resourceTypes: ['sub_frame'],
      requestMethods: ['get'],
    })),
  ];
}

function isSafariDownloadAllowlisted(url) {
  const allowlist = globalThis.ConfigDefaults.buildSafariDownloadAllowlistPatterns(effectiveSafariRules());
  return allowlist.some((pattern) => new RegExp(pattern).test(url));
}

function isSafariDnrDownloadCandidate(url = '') {
  try {
    const parsed = new URL(String(url || ''));
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    parsed.hash = '';
    if (isSafariDownloadAllowlisted(parsed.href)) return true;

    // Unlisted opaque endpoints can still redirect to pages or other files.
    const extension = parsed.pathname.match(/\.([a-zA-Z0-9]+)$/)?.[1]?.toLowerCase() || '';
    if (!extension) return false;
    const configuredExtensions = String(config.captureExtensions || '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    return !configuredExtensions.length || configuredExtensions.includes('*') || configuredExtensions.includes(extension) ||
      Boolean(globalThis.ArchiveVolumes?.matchesUrl(parsed.href, configuredExtensions));
  } catch {
    return false;
  }
}

function filenameFromSafariRedirectUrl(url = '') {
  try {
    const parsed = new URL(String(url || ''));
    const pathFilename = filenameFromUrl(parsed.href);
    const pathExtension = extOf(pathFilename).toLowerCase();
    if (!pathExtension) return '';

    let queryFilename = '';
    for (const [key, value] of parsed.searchParams.entries()) {
      if (!['filename', 'file_name'].includes(key.toLowerCase())) continue;
      queryFilename = normalizeSourceFilename(value);
      if (queryFilename) break;
    }
    if (!queryFilename || isLowQualityFilename(queryFilename)) return '';

    const queryExtension = extOf(queryFilename).toLowerCase();
    if (!queryExtension || queryExtension !== pathExtension) return '';
    return queryFilename;
  } catch {
    return '';
  }
}

function isLanrarVerificationDownloadUrl(url = '') {
  try {
    const parsed = new URL(String(url || ''));
    const hostname = parsed.hostname.toLowerCase();
    return (hostname === 'lanrar.com' || hostname.endsWith('.lanrar.com')) &&
      /^\/file\/?$/i.test(parsed.pathname) &&
      parsed.search.length > 1;
  } catch {
    return false;
  }
}

function isValidSafariLocalBridgeUrl(value = '') {
  try {
    const parsed = new URL(String(value || ''));
    return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && Number(parsed.port) > 0 &&
      /^\/downlink-dnr\/[a-f0-9-]+$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function safariLocalBridgeTargetUrl(value = '') {
  try {
    const parsed = new URL(String(value || ''));
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' ||
        !/^\/downlink-dnr\/[a-f0-9-]+\/$/i.test(parsed.pathname)) return '';
    const targetUrl = parsed.hash.slice(1);
    return /^https?:\/\//i.test(targetUrl) ? targetUrl : '';
  } catch {
    return '';
  }
}

function safariLocalBridgeRequestTargetUrl(value = '', { iframe = false } = {}) {
  try {
    const parsed = new URL(String(value || ''));
    if (!isValidSafariLocalBridgeUrl(`${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`)) return '';
    if (safariLocalBridgeUrl) {
      const activeBridge = new URL(safariLocalBridgeUrl);
      if (parsed.origin !== activeBridge.origin || parsed.pathname !== `${activeBridge.pathname}/`) return '';
    }
    const marker = iframe ? '?iframe=1&url=' : '?url=';
    if (!parsed.search.startsWith(marker)) return '';
    const carriedValue = parsed.search.slice(marker.length);
    let targetUrl = carriedValue;
    // Preserve percent-encoding inside an already serialized target URL. Only
    // decode when Safari encoded the entire scheme as a query value.
    if (/^https?%3a%2f%2f/i.test(carriedValue)) {
      try {
        targetUrl = decodeURIComponent(carriedValue);
      } catch {}
    }
    return /^https?:\/\//i.test(targetUrl) ? targetUrl : '';
  } catch {
    return '';
  }
}

function safariFrameBridgeTargetUrl(value = '') {
  if (!safariLocalBridgeUrl || !String(value).startsWith(`${safariLocalBridgeUrl}/?iframe=1&url=`)) return '';
  return safariLocalBridgeRequestTargetUrl(value, { iframe: true });
}

function isValidSafariLocalBridgeMessageContext(senderUrl = '', targetUrl = '', candidate = null) {
  const senderTargetUrl = safariLocalBridgeTargetUrl(senderUrl);
  return Boolean(
    senderTargetUrl &&
    senderTargetUrl === targetUrl &&
    (!candidate || candidate.url === targetUrl)
  );
}

function isSafariLocalBridgeNavigationUrl(value = '') {
  return Boolean(safariLocalBridgeTargetUrl(value));
}

function isUsableSafariBridgeSourcePage(value = '', targetUrl = '') {
  const url = String(value || '');
  if (!/^https?:\/\//i.test(url) || url === targetUrl) return false;
  return !isSafariLocalBridgeNavigationUrl(url);
}

function rememberSafariCommittedPage(tabId, url = '', windowId) {
  if (typeof tabId !== 'number' || !isUsableSafariBridgeSourcePage(url) || isSafariDnrDownloadCandidate(url)) return false;
  safariCommittedTabPages.set(tabId, {
    sourcePageUrl: String(url),
    sourceTabId: tabId,
    sourceWindowId: typeof windowId === 'number' ? windowId : undefined,
  });
  return true;
}

function getSafariNavigationSource(tabId, targetUrl = '') {
  if (typeof tabId !== 'number') return {};
  cleanExpired(safariCreatedNavigationSources);
  const createdSource = safariCreatedNavigationSources.get(tabId);
  const committedSource = safariCommittedTabPages.get(tabId);
  const source = createdSource || committedSource || {};
  return {
    sourcePageUrl: isUsableSafariBridgeSourcePage(source.sourcePageUrl, targetUrl) ? source.sourcePageUrl : '',
    sourceTabId: typeof source.sourceTabId === 'number' ? source.sourceTabId : undefined,
    sourceWindowId: typeof source.sourceWindowId === 'number' ? source.sourceWindowId : undefined,
  };
}

function sendSafariNativeMessage(message = {}) {
  if (!chrome.runtime?.sendNativeMessage) return Promise.reject(new Error('native-messaging-unavailable'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (response, error = '') => {
      if (settled) return;
      settled = true;
      if (error) reject(new Error(error));
      else resolve(response);
    };
    try {
      const result = chrome.runtime.sendNativeMessage(SAFARI_NATIVE_APP_ID, message, (response) => {
        const error = getRuntimeLastErrorMessage();
        finish(response, error);
      });
      result?.then?.((response) => finish(response)).catch?.((error) => finish(null, error?.message || String(error)));
    } catch (error) {
      finish(null, error?.message || String(error));
    }
  });
}

async function safariLocalServiceFetch(url, options = {}) {
  let endpoint;
  try {
    endpoint = new URL(String(url));
  } catch {
    return fetch(url, options);
  }
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) {
    return fetch(url, options);
  }
  const headers = Object.fromEntries(new Headers(options.headers || {}).entries());
  const response = await sendSafariNativeMessage({
    type: 'LOCAL_HTTP_REQUEST',
    ...(options.redirect === 'error' ? { rejectRedirects: true } : {}),
    url: String(url),
    method: String(options.method || 'GET').toUpperCase(),
    headers,
    body: typeof options.body === 'string' ? options.body : '',
  });
  if (!response || typeof response.status !== 'number') {
    throw new Error(response?.error || 'Safari native HTTP bridge returned an invalid response');
  }
  const body = String(response.body || '');
  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    headers: new Headers(response.headers || {}),
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

function queueSafariDnrOperation(operation) {
  const result = safariDnrQueue.then(operation);
  safariDnrQueue = result.catch(() => {});
  return result;
}

function updateSafariSessionRules(options) {
  return queueSafariDnrOperation(() => chrome.declarativeNetRequest.updateSessionRules(options));
}

function safariDnrBypassRuleId(tabId) {
  return SAFARI_DOWNLOAD_BYPASS_RULE_ID_BASE + (Math.abs(Number(tabId)) % 1000000);
}

function rememberSafariDnrBypassRule(tabId, ruleId) {
  const entry = { ruleId };
  safariDnrBypassRules.set(tabId, entry);
  setTimeout(() => clearSafariDnrBypassRule(tabId, entry), 30000);
}

function clearSafariDnrBypassRule(tabId, entry = safariDnrBypassRules.get(tabId)) {
  if (!entry) return;
  return queueSafariDnrOperation(async () => {
    if (safariDnrBypassRules.get(tabId) !== entry) return;
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [entry.ruleId] });
    safariDnrBypassRules.delete(tabId);
  }).catch((error) => {
    writeProbeLog('Safari DNR bypass cleanup failed', { tabId, message: error?.message || String(error) });
  });
}

async function installSafariDnrBypassRule(tabId, url = '') {
  if (typeof tabId !== 'number' || !/^https?:\/\//i.test(url) || !chrome.declarativeNetRequest?.updateSessionRules) {
    return false;
  }
  const ruleId = safariDnrBypassRuleId(tabId);
  try {
    await queueSafariDnrOperation(async () => {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [{
          id: ruleId,
          priority: 100,
          action: { type: 'allow' },
          condition: {
            // Keep the entire resumed redirect chain in Safari. Restricting the
            // rule to the first URL lets a terminal .zip/.exe redirect hit the
            // takeover rule again and creates a browser + Downlink duplicate.
            regexFilter: '^https?://',
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame', 'sub_frame', 'other'],
            tabIds: [tabId],
          },
        }],
      });
      rememberSafariDnrBypassRule(tabId, ruleId);
    });
    return true;
  } catch (error) {
    writeProbeLog('Safari DNR one-shot bypass rule installation failed', {
      tabId,
      url,
      message: error?.message || String(error),
    });
    return false;
  }
}

async function isSafariDnrBypassActive(tabId, url = '') {
  if (typeof tabId !== 'number' || !/^https?:\/\//i.test(url)) return false;
  if (safariDnrBypassRules.has(tabId)) return true;
  if (!chrome.declarativeNetRequest?.getSessionRules) return false;
  // A Safari background page can unload while its session rules stay active.
  // Recover the surviving bypasses once, including when requests arrive together.
  safariDnrBypassRecovery ??= queueSafariDnrOperation(async () => {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    for (const rule of rules) {
      const [ruleTabId] = rule.condition?.tabIds || [];
      if (Number.isInteger(ruleTabId) && rule.id === safariDnrBypassRuleId(ruleTabId) &&
          rule.action?.type === 'allow' && !safariDnrBypassRules.has(ruleTabId)) {
        rememberSafariDnrBypassRule(ruleTabId, rule.id);
      }
    }
  }).catch((error) => {
    writeProbeLog('Safari DNR bypass recovery failed', { message: error?.message || String(error) });
  });
  await safariDnrBypassRecovery;
  return safariDnrBypassRules.has(tabId);
}

async function probeSafariLocalBridge(bridgeUrl = '') {
  if (!isValidSafariLocalBridgeUrl(bridgeUrl) || typeof fetch !== 'function') return false;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeout = setTimeout(() => controller?.abort(), 1000);
  try {
    const response = await fetch(`${bridgeUrl}/`, {
      cache: 'no-store',
      signal: controller?.signal,
    });
    return response.ok;
  } catch (error) {
    writeProbeLog('Safari local DNR bridge health check failed', {
      bridgeUrl,
      message: error?.message || String(error),
    });
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function ensureSafariLocalBridge({ force = false } = {}) {
  if (!force && isValidSafariLocalBridgeUrl(safariLocalBridgeUrl)) return Promise.resolve(safariLocalBridgeUrl);
  if (safariLocalBridgeStartPromise) return safariLocalBridgeStartPromise;

  safariLocalBridgeStartPromise = Promise.race([
    sendSafariNativeMessage({ type: 'START_DNR_BRIDGE' }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('native-bridge-timeout')), 2500)),
  ]).then(async (response) => {
    const bridgeUrl = String(response?.bridgeUrl || '');
    if (!response?.ok || !isValidSafariLocalBridgeUrl(bridgeUrl)) {
      throw new Error(response?.error || 'native-bridge-invalid-response');
    }
    if (!await probeSafariLocalBridge(bridgeUrl)) throw new Error('native-bridge-health-check-failed');
    safariLocalBridgeUrl = bridgeUrl;
    return bridgeUrl;
  }).catch((error) => {
    safariLocalBridgeUrl = '';
    writeProbeLog('Safari local DNR bridge unavailable', {
      message: error?.message || String(error),
    });
    return '';
  }).finally(() => {
    safariLocalBridgeStartPromise = null;
  });
  return safariLocalBridgeStartPromise;
}

function startSafariLocalBridgeKeepalive() {
  if (safariLocalBridgeKeepaliveTimer) return;
  safariLocalBridgeKeepaliveTimer = setInterval(async () => {
    if (safariBridgeKeepalivePending) return;
    safariBridgeKeepalivePending = true;
    try {
      // Failure to publish rules to content scripts must not prevent DNR refresh.
      await refreshAppSafariRules().catch(() => {});
      if (config.autoCapture) {
        await ensureSafariLocalBridge({ force: true });
        await installSafariDownloadRedirectRules({ useCachedBridge: true });
      }
    } catch {
      // The next tick retries rule synchronization.
    } finally {
      safariBridgeKeepalivePending = false;
    }
  }, SAFARI_LOCAL_BRIDGE_KEEPALIVE_MS);
}

async function installSafariDownloadRedirectRules({ useCachedBridge = false } = {}) {
  if (!chrome.declarativeNetRequest?.updateSessionRules) {
    writeProbeLog('DNR local bridge redirect unavailable');
    return false;
  }
  if (!useCachedBridge && config.autoCapture) await ensureSafariLocalBridge();
  return queueSafariDnrOperation(syncSafariDownloadRedirectRules).catch((error) => {
    writeProbeLog('DNR local bridge redirect rule installation failed', {
      message: error?.message || String(error),
    });
    return false;
  });
}

async function syncSafariDownloadRedirectRules() {
  // On the first sync, clear any legacy block/fixed-URL rules even if Safari
  // later rejects the replacement. Known rules can be replaced atomically.
  if (!safariInstalledDownloadRuleIds) {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: SAFARI_DOWNLOAD_REDIRECT_RULE_IDS,
      addRules: [],
    });
    safariInstalledDownloadRuleIds = [];
  }
  const bridgeUrl = config.autoCapture ? safariLocalBridgeUrl : '';
  const redirectPatterns = bridgeUrl ? buildSafariDownloadRedirectPatterns() : [];
  const rulesKey = JSON.stringify([bridgeUrl, redirectPatterns]);
  if (rulesKey === safariDownloadRulesKey) return true;

  const supportedPatterns = [];
  for (const pattern of redirectPatterns) {
    const { regexFilter } = pattern;
    const ruleId = SAFARI_DOWNLOAD_REDIRECT_RULE_IDS[supportedPatterns.length];
    if (ruleId === undefined) {
      writeProbeLog('DNR download rule limit reached', { limit: SAFARI_DOWNLOAD_REDIRECT_RULE_IDS.length });
      break;
    }
    if (chrome.declarativeNetRequest.isRegexSupported) {
      try {
        const validation = await chrome.declarativeNetRequest.isRegexSupported({ regex: regexFilter });
        if (!validation?.isSupported) {
          writeProbeLog('DNR download regex unsupported', {
            ruleId,
            regexFilter,
            reason: validation?.reason || '',
          });
          continue;
        }
      } catch (error) {
        writeProbeLog('DNR download regex validation failed', {
          ruleId,
          message: error?.message || String(error),
        });
        continue;
      }
    }
    supportedPatterns.push({ ruleId, ...pattern });
  }
  const addRules = supportedPatterns.map(({ ruleId, regexFilter, isUrlFilterCaseSensitive, ...scope }) => ({
    id: ruleId,
    priority: 10,
    action: {
      type: 'redirect',
      // Keep the target in both the request query and document fragment. A
      // Safari download can be classified as `other`, in which case no bridge
      // document/content script exists; onSendHeaders reads the query instead.
      // Main-frame navigations continue to use the fragment confirmation.
      redirect: scope.resourceTypes?.includes('sub_frame')
        ? { regexSubstitution: `${bridgeUrl}/?iframe=1&url=\\1#\\1` }
        : { regexSubstitution: `${bridgeUrl}/?url=\\1#\\1` },
    },
    condition: {
      regexFilter,
      isUrlFilterCaseSensitive,
      // Safari may reclassify a main-frame navigation as "other" after one or
      // more redirects when the response becomes a browser download.
      resourceTypes: ['main_frame', 'other'],
      ...scope,
    },
  }));
  const desiredBridge = config.autoCapture ? safariLocalBridgeUrl : '';
  const desiredPatterns = desiredBridge ? buildSafariDownloadRedirectPatterns() : [];
  if (JSON.stringify([desiredBridge, desiredPatterns]) !== rulesKey) return false;

  if (safariInstalledDownloadRuleIds.length || addRules.length) {
    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: safariInstalledDownloadRuleIds,
        addRules,
      });
    } catch (error) {
      if (addRules.length && safariInstalledDownloadRuleIds.length &&
          bridgeUrl !== safariInstalledDownloadBridge) {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: safariInstalledDownloadRuleIds });
        safariInstalledDownloadRuleIds = [];
        safariInstalledDownloadBridge = '';
        safariDownloadRulesKey = undefined;
      }
      throw error;
    }
    safariInstalledDownloadRuleIds = addRules.map((rule) => rule.id);
    safariInstalledDownloadBridge = addRules.length ? bridgeUrl : '';
  }
  safariDownloadRulesKey = rulesKey;
  writeProbeLog('DNR local bridge redirect rules synchronized', {
    ruleIds: safariInstalledDownloadRuleIds,
    patterns: redirectPatterns,
    bridgeUrl,
  });
  return true;
}

function addHostnameToMediaSniffingBlacklist(value, hostname) {
  const current = String(value || '').trim();
  if (!hostname || normalizeMediaSniffingBlacklist(current).split(',').some((entry) => (
    entry === '*' || hostname === entry || hostname.endsWith(`.${entry}`)
  ))) return current;
  if (!current) return hostname;
  return /[\s,;]$/.test(current) ? `${current}${hostname}` : `${current},${hostname}`;
}

function removeHostnameFromMediaSniffingBlacklist(value, hostname) {
  if (!hostname) return String(value || '').trim();
  return String(value || '')
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .filter((entry) => {
      const normalized = normalizeMediaSniffingBlacklist(entry);
      return !(hostname === normalized || hostname.endsWith(`.${normalized}`));
    })
    .join(',');
}

function normalizeLocationColor(color = '') {
  const value = String(color || '').trim().toLowerCase();
  return MACOS_TAG_COLORS.includes(value) ? value : '#ff9500';
}

function normalizeAria2SaveLocations(locations = []) {
  if (!Array.isArray(locations)) return [];
  return locations
    .map((item) => ({
      name: String(item?.name || '').trim(),
      path: String(item?.path || '').trim(),
      color: normalizeLocationColor(item?.color),
    }))
    .filter((item) => item.name && item.path);
}

function isAria2TrackerUrl(value) {
  return /^(https?|udp|ws|wss):\/\//i.test(String(value || '').trim());
}

function normalizeAria2TrackerSubscriptions(subscriptions = []) {
  if (!Array.isArray(subscriptions)) return [];
  const unique = [];
  for (const item of subscriptions) {
    const value = String(item || '').trim();
    if (value && !unique.includes(value)) unique.push(value);
  }
  return unique;
}

function normalizeAria2Trackers(trackers = []) {
  if (!Array.isArray(trackers)) return [];
  const unique = [];
  for (const item of trackers) {
    const value = String(item || '').trim();
    if (isAria2TrackerUrl(value) && !unique.includes(value)) unique.push(value);
  }
  return unique;
}

function resolveStoredBlacklist(value, overrides, resolveRules) {
  const text = value == null ? undefined : String(value).trim();
  const domains = text === undefined ? undefined : normalizeDomainBlacklist(text);
  const effective = resolveRules(domains, overrides);
  return effective === domains ? text : effective;
}

function normalizeConfig(nextConfig = {}) {
  const normalized = {
    ...nextConfig,
    aria2CustomSaveEnabled: !!nextConfig.aria2CustomSaveEnabled,
    aria2SaveLocations: normalizeAria2SaveLocations(nextConfig.aria2SaveLocations),
    aria2TrackerSubscriptions: nextConfig.aria2TrackerSubscriptions === undefined
      ? [DEFAULT_ARIA2_TRACKER_SUBSCRIPTION]
      : normalizeAria2TrackerSubscriptions(nextConfig.aria2TrackerSubscriptions),
    aria2Trackers: normalizeAria2Trackers(nextConfig.aria2Trackers),
    aria2TrackersUpdatedAt: Math.max(0, Number(nextConfig.aria2TrackersUpdatedAt) || 0),
    motrixNextPort: String(nextConfig.motrixNextPort || '29110').trim() || '29110',
    externalLauncherName: 'AB DM',
    externalLauncherHost: 'localhost',
    mediaSniffingBlacklist: nextConfig.mediaSniffing === false
      ? '*'
      : resolveStoredBlacklist(
        nextConfig.mediaSniffingBlacklist, nextConfig.mediaSniffingBlacklistOverrides, globalThis.ConfigDefaults.resolveMediaSniffingBlacklist
      ),
    downloadInterceptionBlacklist: resolveStoredBlacklist(
        nextConfig.downloadInterceptionBlacklist, nextConfig.downloadInterceptionBlacklistOverrides, globalThis.ConfigDefaults.resolveDownloadInterceptionBlacklist
      ),
    captureExtensions: globalThis.ConfigDefaults.resolveCaptureExtensions(nextConfig.captureExtensions, nextConfig.captureExtensionOverrides),
    safariDownloadAllowlist: globalThis.ConfigDefaults.resolveSafariDownloadRules(nextConfig.safariDownloadAllowlist, nextConfig.safariDownloadRuleOverrides),
  };
  delete normalized.mediaSniffing;
  delete normalized.skipSmallDownloads;
  delete normalized.smallDownloadThresholdBytes;
  return normalized;
}

function isMediaSniffingEnabled(nextConfig = config) {
  return Boolean(nextConfig.autoCapture) && nextConfig.mediaSniffingEnabled === true;
}

function applyLocaleFromConfig(nextConfig = config) {
  i18n.setLocalePreference?.(nextConfig.language || 'auto');
}

async function saveConfigAndSync(nextConfig) {
  const previousMediaSniffingEnabled = isMediaSniffingEnabled(config);
  const previousAutoCapture = config.autoCapture;
  const previousMediaSniffingBlacklist = config.mediaSniffingBlacklist;
  // Keep legacy connection editors and every download adapter on the active profile.
  if ('aria2Rpc' in nextConfig || 'aria2Secret' in nextConfig || 'aria2Profiles' in nextConfig) {
    const merged = { ...config, ...nextConfig };
    const profiles = Array.isArray(merged.aria2Profiles) ? merged.aria2Profiles.map((item) => ({ ...item })) : [];
    if (!profiles.length) profiles.push({ id: 'default', name: '默认配置', rpc: merged.aria2Rpc, secret: merged.aria2Secret });
    const active = profiles.find((item) => item.id === merged.aria2ActiveProfileId) || profiles[0];
    active.rpc = merged.aria2Rpc;
    active.secret = merged.aria2Secret;
    nextConfig = { ...nextConfig, aria2Profiles: profiles, aria2ActiveProfileId: active.id };
  }
  if ('safariDownloadAllowlist' in nextConfig) {
    nextConfig = {
      ...nextConfig,
      safariDownloadRuleOverrides: globalThis.ConfigDefaults.getSafariDownloadRuleOverrides(nextConfig.safariDownloadAllowlist),
    };
  }
  if ('captureExtensions' in nextConfig) {
    nextConfig = {
      ...nextConfig,
      captureExtensionOverrides: globalThis.ConfigDefaults.getCaptureExtensionOverrides(nextConfig.captureExtensions),
    };
  }
  if ('mediaSniffingBlacklist' in nextConfig || nextConfig.mediaSniffing === false) {
    nextConfig = {
      ...nextConfig,
      mediaSniffingBlacklistOverrides: globalThis.ConfigDefaults.getRuleListOverrides(
        normalizeDomainBlacklist(nextConfig.mediaSniffing === false ? '*' : nextConfig.mediaSniffingBlacklist),
        DEFAULT_MEDIA_SNIFFING_BLACKLIST
      ),
    };
  }
  if ('downloadInterceptionBlacklist' in nextConfig) {
    nextConfig = {
      ...nextConfig,
      downloadInterceptionBlacklistOverrides: globalThis.ConfigDefaults.getRuleListOverrides(
        normalizeDomainBlacklist(nextConfig.downloadInterceptionBlacklist),
        DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST
      ),
    };
  }
  let storedConfig = nextConfig;
  if (nextConfig.mediaSniffing === false) {
    storedConfig = { ...nextConfig, mediaSniffing: true, mediaSniffingBlacklist: '*' };
  } else if (Object.prototype.hasOwnProperty.call(nextConfig, 'mediaSniffingBlacklist')) {
    storedConfig = { ...nextConfig, mediaSniffing: true };
  }
  await saveStoredConfig(storedConfig);
  const previousConfig = config;
  config = normalizeConfig({ ...config, ...nextConfig });
  applyLocaleFromConfig(config);
  if (previousConfig.downloaderType !== config.downloaderType) uiAlert = null;
  if (previousConfig.downloaderType !== config.downloaderType || previousConfig.language !== config.language) {
    refreshContextMenus();
  }
  const autoCaptureChanged = previousAutoCapture !== config.autoCapture;
  if (autoCaptureChanged || 'captureExtensions' in nextConfig || 'captureExtensionOverrides' in nextConfig || 'safariDownloadAllowlist' in nextConfig) {
    await installSafariDownloadRedirectRules();
  }
  if (
    autoCaptureChanged ||
    previousMediaSniffingEnabled !== isMediaSniffingEnabled(config) ||
    previousMediaSniffingBlacklist !== config.mediaSniffingBlacklist ||
    previousConfig.downloaderType !== config.downloaderType
  ) {
    await syncMediaSniffingStateForActiveTabs();
    broadcastUpdate();
  }
  return config;
}

const ARIA2_TRACKER_FETCH_TIMEOUT_MS = 8000;
const ARIA2_TRACKER_AUTO_REFRESH_MS = 24 * 60 * 60 * 1000;
let aria2TrackerRefreshQueue = Promise.resolve();
const aria2TrackerRefreshJobs = new Map();

function parseTrackerSubscriptionText(text = '') {
  const candidates = String(text || '').match(/(?:https?|udp|ws|wss):\/\/[^\s"'<>,;]+/gi) || [];
  const trackers = [];
  for (const candidate of candidates) {
    const value = String(candidate || '').trim().replace(/[)\]}>.,;:!?]+$/, '');
    if (isAria2TrackerUrl(value) && !trackers.includes(value)) trackers.push(value);
  }
  return trackers;
}

async function fetchAria2TrackerSubscription(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ARIA2_TRACKER_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(String(url), { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const trackers = parseTrackerSubscriptionText(await response.text());
    if (!trackers.length) throw new Error('未解析到有效 Tracker');
    return trackers;
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('请求超时');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function refreshAria2TrackersFromSubscriptions({ force = true } = {}) {
  const subscriptions = normalizeAria2TrackerSubscriptions(config.aria2TrackerSubscriptions);
  if (!force && Date.now() - config.aria2TrackersUpdatedAt < ARIA2_TRACKER_AUTO_REFRESH_MS) {
    return Promise.resolve({ ok: true, trackers: config.aria2Trackers, failed: [], updated: false, cached: true });
  }
  const refreshKey = JSON.stringify(subscriptions);
  if (aria2TrackerRefreshJobs.has(refreshKey)) return aria2TrackerRefreshJobs.get(refreshKey);

  const refreshJob = aria2TrackerRefreshQueue
    .catch(() => {})
    .then(async () => {
      if (!subscriptions.length) {
        if (config.aria2Trackers?.length || config.aria2TrackersUpdatedAt) {
          await saveConfigAndSync({ aria2Trackers: [], aria2TrackersUpdatedAt: 0 });
        }
        return { ok: true, trackers: [], failed: [], updated: false };
      }

      const results = await Promise.allSettled(subscriptions.map(async (url) => {
        const trackers = await fetchAria2TrackerSubscription(url);
        return { url, trackers };
      }));

      const merged = [];
      const failed = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          merged.push(...result.value.trackers);
        } else {
          failed.push({
            url: subscriptions[index],
            error: result.reason?.message || String(result.reason),
          });
        }
      });
      const successfulCount = results.length - failed.length;
      if (!successfulCount) {
        return { ok: true, trackers: config.aria2Trackers, failed, updated: false, preserved: true };
      }
      const trackers = normalizeAria2Trackers(failed.length ? [...merged, ...config.aria2Trackers] : merged);
      const updatedAt = Date.now();
      await saveConfigAndSync({ aria2Trackers: trackers, aria2TrackersUpdatedAt: updatedAt });
      return { ok: true, trackers, failed, updated: true, updatedAt };
    });
  aria2TrackerRefreshQueue = refreshJob;
  aria2TrackerRefreshJobs.set(refreshKey, refreshJob);
  const clearRefreshJob = () => {
    if (aria2TrackerRefreshJobs.get(refreshKey) === refreshJob) aria2TrackerRefreshJobs.delete(refreshKey);
  };
  refreshJob.then(clearRefreshJob, clearRefreshJob);
  return refreshJob;
}

function queueAutoCaptureToggle() {
  autoCaptureTogglePromise = autoCaptureTogglePromise
    .catch(() => {})
    .then(async () => {
      await configReady;
      await saveConfigAndSync({ autoCapture: !config.autoCapture });
    });
  return autoCaptureTogglePromise;
}

function refreshContextMenus() {
  const refreshVersion = ++contextMenuRefreshVersion;

  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    if (refreshVersion !== contextMenuRefreshVersion) return;
    const label = getDownloaderLabel(config.downloaderType, {});
    // Keep the Chinese menu literal ASCII-escaped for Safari's AppKit bridge.
    const title = i18n.getLocale?.() === 'en'
      ? t('sendToDownloader', [label], `Download with ${label}`)
      : `\u4f7f\u7528 ${label} \u4e0b\u8f7d`;
    chrome.contextMenus.create({ id: `send-to-${config.downloaderType}`, title, contexts: ['link', 'selection'] }, () => {
      void chrome.runtime.lastError;
    });
  });
}

function buildConnectionFailureText(label) {
  return t('connectionFailedWithLabel', [label], `与 ${label} 连接失败，检查 ${label} 是否正在运行`);
}

function shouldConfirmBeforeSend() {
  return (
    (config.downloaderType === 'motrix' && !config.motrixSilent) ||
    (config.downloaderType === 'aria2' && !config.aria2Silent) ||
    (config.downloaderType === 'gopeed' && !config.gopeedSilent)
  );
}

function normalizeIntentUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return String(url).split('#')[0];
  }
}

function normalizeSourceFilename(filename = '') {
  return sanitizeFilenamePart(decodeHttpFilename(filename));
}

function extensionFromDownloadMime(mime = '') {
  const normalized = String(mime || '').split(';')[0].trim().toLowerCase();
  const map = {
    'application/zip': 'zip',
    'application/x-zip-compressed': 'zip',
    'application/x-rar': 'rar',
    'application/vnd.rar': 'rar',
    'application/x-7z-compressed': '7z',
    'application/x-tar': 'tar',
    'application/gzip': 'gz',
    'application/x-bzip2': 'bz2',
    'application/x-xz': 'xz',
    'application/x-iso9660-image': 'iso',
    'application/x-msdownload': 'exe',
    'application/vnd.microsoft.portable-executable': 'exe',
    'application/vnd.android.package-archive': 'apk',
    'application/x-apple-diskimage': 'dmg',
    'application/x-deb': 'deb',
    'application/pdf': 'pdf',
    'application/x-bittorrent': 'torrent',
  };
  return map[normalized] || '';
}

function addExtensionFromCandidates(filename = '', { mime = '', candidates = [] } = {}) {
  const cleanName = normalizeSourceFilename(filename);
  if (!cleanName || extOf(cleanName)) return cleanName;
  const ext = candidates.map((item) => extOf(item)).find(Boolean) || extensionFromDownloadMime(mime);
  return ext ? `${cleanName}.${ext}` : cleanName;
}

function resolveCapturedFilename(primaryFilename = '', { sourceFilename = '', mime = '', candidates = [] } = {}) {
  const primary = decodeHttpFilename(primaryFilename);
  const source = normalizeSourceFilename(sourceFilename);
  if (source && !isLowQualityFilename(source) && (!primary || isLowQualityFilename(primary))) {
    return addExtensionFromCandidates(source, { mime, candidates: [primary, ...candidates] });
  }
  return primary;
}

function rememberDownloadClickIntent({ url, tabId, windowId, filename, pageUrl } = {}) {
  const normalizedUrl = normalizeIntentUrl(url);
  if (!normalizedUrl || typeof tabId !== 'number' || tabId < 0) return false;
  downloadClickIntents.set(normalizedUrl, {
    tabId,
    windowId: typeof windowId === 'number' ? windowId : undefined,
    filename: normalizeSourceFilename(filename),
    pageUrl: String(pageUrl || ''),
    expiresAt: Date.now() + 30000,
  });
  cleanExpired(downloadClickIntents);
  return true;
}

function getDownloadClickIntent(...urls) {
  cleanExpired(downloadClickIntents);
  for (const url of urls) {
    const normalizedUrl = normalizeIntentUrl(url);
    if (!normalizedUrl) continue;
    const intent = downloadClickIntents.get(normalizedUrl);
    if (intent) {
      downloadClickIntents.delete(normalizedUrl);
      return intent;
    }
  }
  return null;
}

function getEffectiveConfig(override = {}) {
  return normalizeConfig({ ...config, ...(override || {}) });
}

function setUiAlert(alert) {
  uiAlert = alert;
  broadcastUpdate();
}

function clearUiAlert() {
  if (!uiAlert) return;
  uiAlert = null;
  broadcastUpdate();
}

async function openTaskSurface() {
  if (taskSurfaceOpenPromise) {
    console.info('[Downlink][popup] reuse pending popup open request');
    return taskSurfaceOpenPromise;
  }

  taskSurfaceOpenPromise = (async () => {
    try {
      console.info('[Downlink][popup] opening extension popup');
      await chrome.action.openPopup();
      console.info('[Downlink][popup] extension popup opened');
      return true;
    } catch (error) {
      console.warn('[Downlink][popup] failed to open extension popup', {
        error: error?.message || String(error),
      });
      return false;
    }
  })();

  try {
    return await taskSurfaceOpenPromise;
  } finally {
    taskSurfaceOpenPromise = null;
  }
}

async function openTaskFallbackWindow(taskInfo = {}) {
  if (!chrome.windows?.create || !chrome.runtime?.getURL) return false;
  if (taskFallbackWindowOpenPromise) return taskFallbackWindowOpenPromise;

  taskFallbackWindowOpenPromise = (async () => {
    if (typeof taskFallbackWindowId === 'number' && chrome.windows?.update) {
      try {
        await callChromeApi(chrome.windows.update.bind(chrome.windows), taskFallbackWindowId, { focused: true });
        console.info('[Downlink][popup] focused existing fallback task window', { windowId: taskFallbackWindowId });
        return true;
      } catch {
        taskFallbackWindowId = null;
      }
    }

    try {
      const created = await callChromeApi(chrome.windows.create.bind(chrome.windows), {
        url: chrome.runtime.getURL('popup.html'),
        type: 'popup',
        width: 520,
        height: 720,
        focused: true,
      });
      taskFallbackWindowId = typeof created?.id === 'number' ? created.id : null;
      console.info('[Downlink][popup] fallback task window opened', {
        windowId: taskFallbackWindowId,
        url: taskInfo.url || '',
      });
      return true;
    } catch (error) {
      console.warn('[Downlink][popup] failed to open fallback task window', {
        error: error?.message || String(error),
      });
      return false;
    }
  })();

  try {
    return await taskFallbackWindowOpenPromise;
  } finally {
    taskFallbackWindowOpenPromise = null;
  }
}

function getTab(tabId) {
  return new Promise((resolve) => {
    if (typeof tabId !== 'number' || tabId < 0 || !chrome.tabs?.get) {
      resolve(null);
      return;
    }
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        resolve(null);
        return;
      }
      resolve(tab);
    });
  });
}

function callChromeApi(method, ...args) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error = '') => {
      if (settled) return;
      settled = true;
      if (error) reject(new Error(error));
      else resolve(value);
    };
    try {
      const result = method(...args, (value) => finish(value, getRuntimeLastErrorMessage()));
      result?.then?.((value) => finish(value)).catch?.((error) => finish(null, error?.message || String(error)));
    } catch (error) {
      finish(null, error?.message || String(error));
    }
  });
}

async function focusPopupTarget({ tabId, windowId } = {}) {
  const tab = await getTab(tabId);
  const targetWindowId = typeof windowId === 'number' ? windowId : tab?.windowId;
  try {
    if (typeof targetWindowId === 'number') await chrome.windows?.update?.(targetWindowId, { focused: true });
  } catch {}
  try {
    if (typeof tab?.id === 'number') await chrome.tabs?.update?.(tab.id, { active: true });
  } catch {}
}

async function openTaskSurfaceForTask(taskInfo = {}) {
  console.info('[Downlink][popup] popup requested for task', {
    url: taskInfo.url || '',
    filename: taskInfo.filename || '',
    captureSource: taskInfo.captureSource || '',
    captureReason: taskInfo.captureReason || '',
    sourceTabId: taskInfo.sourceTabId,
    sourceWindowId: taskInfo.sourceWindowId,
    downloaderType: config.downloaderType,
  });
  await focusPopupTarget({
    tabId: taskInfo.sourceTabId,
    windowId: taskInfo.sourceWindowId,
  });
  if (await openTaskSurface()) return true;
  return openTaskFallbackWindow(taskInfo);
}

function scheduleSafariBridgePendingSurface(key = '') {
  if (!key) return;
  // The bridge content script calls history.back() after receiving the
  // capture response. Opening Safari's action popup before that navigation
  // makes Safari immediately dismiss it, so wait until the source page is
  // active again. openTaskSurfaceForTask provides a standalone popup-window
  // fallback when Safari rejects action.openPopup without a user gesture.
  setTimeout(() => {
    const taskInfo = pendingDownloads[key];
    if (!taskInfo) return;
    openTaskSurfaceForTask(taskInfo).catch(() => {});
  }, 300);
}

function scheduleSafariBridgeRecovery({ tabId, sourceTabId, openerTabId, sourcePageUrl = '', targetUrl = '' } = {}) {
  if (typeof tabId !== 'number') return '';
  const externalSourceTabId = [sourceTabId, openerTabId]
    .find((value) => typeof value === 'number' && value !== tabId);
  const returnUrl = isUsableSafariBridgeSourcePage(sourcePageUrl, targetUrl) ? sourcePageUrl : '';
  const mode = typeof externalSourceTabId === 'number' && chrome.tabs?.remove
    ? 'close'
    : 'replace';
  if (mode === 'replace' && (!returnUrl || !chrome.tabs?.update)) return 'stay';
  setTimeout(async () => {
    try {
      if (mode === 'close') {
        if (chrome.tabs?.update) {
          await callChromeApi(chrome.tabs.update.bind(chrome.tabs), externalSourceTabId, { active: true }).catch(() => {});
        }
        await callChromeApi(chrome.tabs.remove.bind(chrome.tabs), tabId);
      } else if (chrome.tabs?.update) {
        // Never replay browser history here. In a multi-hop download redirect the
        // previous history entry is commonly the terminal file URL, so going
        // back immediately triggers the same DNR rule again.
        await callChromeApi(chrome.tabs.update.bind(chrome.tabs), tabId, {
          url: returnUrl,
        });
      }
      writeProbeLog('successful local bridge navigation recovered', {
        tabId,
        sourceTabId,
        openerTabId,
        externalSourceTabId,
        returnUrl,
        mode,
      });
    } catch (error) {
      writeProbeLog('successful local bridge navigation recovery failed', {
        tabId,
        sourceTabId,
        openerTabId,
        returnUrl,
        mode,
        message: error?.message || String(error),
      });
    }
  }, 50);
  return mode;
}

async function closeFirefoxInterceptedDownloadTab() {
  // Safari 不适用
  return false;
}

async function enqueuePendingDownload(taskInfo, { openSurface = true } = {}) {
  const key = taskInfo?.key || `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  pendingDownloads[key] = { ...taskInfo, key };
  console.info('[Downlink][popup] pending download queued', {
    key,
    url: taskInfo?.url || '',
    filename: taskInfo?.filename || '',
    captureSource: taskInfo?.captureSource || '',
    captureReason: taskInfo?.captureReason || '',
    openSurface,
    downloaderType: config.downloaderType,
  });
  broadcastUpdate();
  if (openSurface) await openTaskSurfaceForTask(taskInfo);
  return key;
}

function preferredUrlFilename(urlFilename = '') {
  return urlFilename && extOf(urlFilename) ? urlFilename : '';
}

function getCachedResponseHeaders(...urls) {
  for (const url of urls) {
    if (!url) continue;
    const cached = responseHeadersCache.get(url);
    if (cached) return cached;
  }
  return {};
}

function getResponseHeaderValue(headers = [], name = '') {
  const lower = String(name || '').toLowerCase();
  for (const header of headers || []) {
    if (String(header.name || '').toLowerCase() === lower) return header.value || header.binaryValue || '';
  }
  return '';
}

function parseResponseSize(headers = []) {
  const contentRange = getResponseHeaderValue(headers, 'content-range');
  const rangeMatch = String(contentRange || '').match(/^bytes\s+\d+-\d+\/(\d+)$/i);
  if (rangeMatch) return Number.parseInt(rangeMatch[1], 10) || 0;
  return Number.parseInt(getResponseHeaderValue(headers, 'content-length'), 10) || 0;
}

function firstKnownSize(...values) {
  for (const value of values) {
    const size = Number(value);
    if (Number.isFinite(size) && size > 0) return size;
  }
  return 0;
}

function shouldDeferBrowserDownloadCaptureForFilename() {
  // Safari 无 onDeterminingFilename，不延迟捕获
  return false;
}

function isBenignBrowserDownloadCancelResult(result = {}) {
  if (result.cancelled) return true;
  const reason = String(result.reason || '');
  if (reason === 'not-in-progress' || reason === 'not-active-on-recheck') return true;
  const error = String(result.error || '').toLowerCase();
  return error.includes('download must be in progress');
}

async function captureBrowserDownloadItem(item = {}, reason = 'browser-download:onCreated:capture', { allowFilenameDefer = false } = {}) {
  while (settingsSaved) await settingsSaved;
  if (!config.autoCapture || !isDownloadInProgress(item)) return false;
  if (isRestoredBrowserDownloadItem(item)) return false;

  const url = item.finalUrl || item.url;
  if (isBrowserLocalDownloadUrl(url) || isBrowserLocalDownloadUrl(item.url)) {
    pendingBrowserDownloadCaptures.delete(item.id);
    return false;
  }
  const marked = markedUrls.get(url) || markedUrls.get(item.url);
  const cachedResponse = getCachedResponseHeaders(url, item.url);
  const finalRequestMeta = requestHeadersCache.get(url);
  const requestMeta = finalRequestMeta || requestHeadersCache.get(item.url) || {};
  const fluxdown = config.downloaderType === 'fluxdown';
  if (fluxdown && String(requestMeta.method || 'GET').toUpperCase() !== 'GET') return false;
  if (isDownloadInterceptionBlockedForSource(
    marked?.sourcePageUrl,
    requestMeta.sourcePageUrl,
    cachedResponse.sourcePageUrl,
    item.referrer
  )) return false;

  const browserFilename = item.filename ? decodeHttpFilename(item.filename.split(/[\\/]/).pop()) : '';
  const urlFilename = filenameFromUrl(url);
  const urlPreferredFilename = preferredUrlFilename(urlFilename);
  const headerFilename = filenameFromCD(marked?.contentDisposition || cachedResponse.contentDisposition || '');
  const headerPreferredFilename = preferredUrlFilename(headerFilename);
  const lanzouFilename = filenameFromLanzouUrl(url, headerFilename);
  const markedPreferredFilename = preferredUrlFilename(marked?.filename || '');
  const sourceFilename = marked?.sourceFilename || requestHeadersCache.get(url)?.sourceFilename || requestHeadersCache.get(item.url)?.sourceFilename || cachedResponse.sourceFilename || '';
  const classification = classifyDownloadCandidate(config, {
    url,
    filename: headerPreferredFilename || urlPreferredFilename || browserFilename || headerFilename,
    mime: item.mime || cachedResponse.contentType || '',
    contentDisposition: marked?.contentDisposition || cachedResponse.contentDisposition || '',
    source: 'browser-download',
  });
  if (!marked && !classification.shouldCapture) return false;
  if (allowFilenameDefer && shouldDeferBrowserDownloadCaptureForFilename(item, {
    headerPreferredFilename,
    markedPreferredFilename,
    browserFilename,
  })) {
    pendingBrowserDownloadCaptures.set(item.id, {
      url,
      itemUrl: item.url,
      finalUrl: item.finalUrl,
      sourcePageUrl: marked?.sourcePageUrl || requestMeta.sourcePageUrl || cachedResponse.sourcePageUrl || item.referrer || '',
      expiresAt: Date.now() + 30000,
    });
    cleanExpired(pendingBrowserDownloadCaptures);
    console.info('[Downlink][browser-download] defer capture until browser determines filename', {
      ...describeBrowserDownloadItem(item),
      reason,
    });
    return true;
  }

  pendingBrowserDownloadCaptures.delete(item.id);
  const cancelResult = await cancelBrowserDownloadItem(item, reason);
  if (!isBenignBrowserDownloadCancelResult(cancelResult)) {
    console.warn('[Downlink][browser-download] skip captured task because browser download was not cancelled', {
      ...describeBrowserDownloadItem(item),
      reason,
      cancelResult,
    });
    if (marked) {
      markedUrls.delete(url);
      markedUrls.delete(item.url);
    }
    return false;
  }

  const reqHeaders = (fluxdown && url !== item.url ? finalRequestMeta?.headers : requestMeta.headers) || {};
  const queryFilename = !urlPreferredFilename && isLowQualityFilename(browserFilename)
    ? preferredUrlFilename(filenameFromUrl(url, { download: true }))
    : '';
  const filename = resolveCapturedFilename(
    lanzouFilename || headerPreferredFilename || urlPreferredFilename || queryFilename || browserFilename || markedPreferredFilename || classification.filename || headerFilename || urlFilename || '',
    {
      sourceFilename,
      mime: marked?.mime || cachedResponse.contentType || item.mime || classification.mime || '',
      candidates: [urlPreferredFilename, headerPreferredFilename, browserFilename, markedPreferredFilename, classification.filename, headerFilename, urlFilename],
    }
  );

  if (marked) {
    markedUrls.delete(url);
    markedUrls.delete(item.url);
  }

  const key = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const taskInfo = {
    key,
    url,
    filename,
    size: firstKnownSize(item.totalBytes, marked?.size, cachedResponse.totalBytes),
    mime: marked?.mime || cachedResponse.contentType || item.mime || classification.mime || '',
    contentDisposition: marked?.contentDisposition || cachedResponse.contentDisposition || '',
    captureSource: marked?.captureSource || classification.source,
    captureReason: marked?.captureReason || classification.reason,
    headers: reqHeaders,
    method: requestMeta.method || 'GET',
    origin: reqHeaders.origin || deriveOrigin(url, reqHeaders.referer || ''),
    referrer: reqHeaders.referer || '',
    sourceTabId: typeof marked?.sourceTabId === 'number' ? marked.sourceTabId : requestMeta.sourceTabId || cachedResponse.sourceTabId,
    sourceWindowId: typeof marked?.sourceWindowId === 'number' ? marked.sourceWindowId : requestMeta.sourceWindowId || cachedResponse.sourceWindowId,
    sourceFilename,
    addedAt: Date.now(),
  };

  await queueOrSendCapturedDownload(taskInfo, { retainOnFailure: true });
  return true;
}

function getResponseCaptureClaim(...urls) {
  cleanExpired(responseCaptureClaims);
  for (const url of urls) {
    if (!url) continue;
    const claim = responseCaptureClaims.get(url);
    if (claim) return claim;
  }
  return null;
}

function deleteResponseCaptureClaim(...urls) {
  for (const url of urls) {
    if (url) responseCaptureClaims.delete(url);
  }
}

function discardResponseCaptureClaim(...urls) {
  const claim = getResponseCaptureClaim(...urls);
  deleteResponseCaptureClaim(...urls);
  if (!claim) return;
  claim.discarded = true;
  if (claim.claimState) claim.claimState.discarded = true;
  claim.promise
    .catch(() => null)
    .then((claimResult) => {
      const key = claimResult?.result?.key;
      if (key && pendingDownloads[key]) {
        delete pendingDownloads[key];
        broadcastUpdate();
      }
    });
}

async function queueOrSendCapturedDownload(taskInfo, {
  openPopupOnFailure = true,
  openPendingSurface = true,
  shouldReportFailure,
  retainOnFailure = false,
  resolveMetadata,
} = {}) {
  while (settingsSaved) await settingsSaved;
  if (shouldConfirmBeforeSend()) {
    // Let the bridge return to the source page before its recovery timer
    // fires. Only submission needs to wait for the filename, not the panel.
    const pending = resolveMetadata
      ? { ...taskInfo, filename: '', filenameResolving: true, autoDetectFilename: true }
      : taskInfo;
    const key = await enqueuePendingDownload(pending, { openSurface: openPendingSurface });
    if (resolveMetadata) {
      const item = pendingDownloads[key];
      resolveMetadata().then((metadata) => {
        if (!item || pendingDownloads[key] !== item) return;
        Object.assign(item, metadata, { filenameResolving: false });
        broadcastUpdate();
      });
    }
    return { ok: true, pending: true, key };
  }
  if (resolveMetadata) {
    Object.assign(taskInfo, await resolveMetadata());
    // A downloader switch during the lookup may require confirmation.
    return queueOrSendCapturedDownload(taskInfo, {
      openPopupOnFailure, openPendingSurface, shouldReportFailure, retainOnFailure,
    });
  }
  const retainFailedCapture = retainOnFailure && config.downloaderType === 'fluxdown';
  const result = await sendTask(taskInfo, {}, {
    openPopupOnFailure: openPopupOnFailure && !retainFailedCapture,
    shouldReportFailure,
  });
  if (result.ok || !retainFailedCapture || shouldReportFailure?.() === false) return result;
  const key = await enqueuePendingDownload(taskInfo, { openSurface: openPopupOnFailure && openPendingSurface });
  return { ok: true, pending: true, key };
}

async function resolveSafariDownloadMetadata(url, headers, referrer, { sourceFilename = '', downloadFilename = '', isFrameDownload = false } = {}) {
  const target = new URL(url);
  target.hash = '';
  const urlFilename = preferredUrlFilename(filenameFromUrl(target.href));

  const cached = getCachedResponseHeaders(target.href);
  const hasFreshResponse = cached.expiresAt > Date.now();
  let contentDisposition = (hasFreshResponse && cached.contentDisposition)
    || target.searchParams.get('response-content-disposition') || '';
  let mime = hasFreshResponse ? cached.contentType || '' : '';
  let filename = filenameFromCD(contentDisposition);
  const directLanzouFilename = filenameFromLanzouUrl(target.href, filename);
  const allowlisted = isFrameDownload || isSafariDownloadAllowlisted(target.href);

  const fallback = allowlisted ? safariPathFilename(target.href) : urlFilename;
  if (!filename && (allowlisted
    || (!directLanzouFilename && !downloadFilename && (!urlFilename || isLowQualityFilename(urlFilename))))) {
    const controller = new AbortController();
    // Safari may take longer to reject a redirected fetch after abort().
    let timeout;
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error('Filename probe timed out'));
      }, allowlisted ? 2000 : 1000);
    });
    let method = 'HEAD';
    const probe = { url: target.href, method, hint: '' };
    if (allowlisted) activeFilenameProbes.add(probe);
    try {
      while (true) {
        probe.method = method;
        const requestHeaders = headers.authorization ? { Authorization: headers.authorization } : {};
        if (method === 'GET') requestHeaders.Range = 'bytes=0-0';
        const response = await Promise.race([deadline, fetch(target.href, {
          method,
          credentials: 'include',
          headers: requestHeaders,
          referrer: /^https?:\/\//i.test(referrer) ? referrer : '',
          signal: controller.signal,
        })]);
        // Some servers ignore Range and return the whole file. Read only the
        // headers and cancel the body as soon as it becomes available.
        if (method === 'GET') response.body?.cancel().catch(() => {});
        const disposition = response.headers.get('content-disposition') || '';
        const contentType = response.headers.get('content-type') || '';
        const responseFilename = filenameFromCD(disposition);
        const isHtml = /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType.trim());
        const attachment = /^\s*attachment(?:\s*;|$)/i.test(disposition);
        if (response.redirected && response.url) probe.hint = safariQueryFilename(response.url) || probe.hint;
        if (response.ok && (!isHtml || (attachment && responseFilename))) {
          contentDisposition = disposition || contentDisposition;
          mime = contentType || mime;
          filename = filenameFromLanzouUrl(response.url, responseFilename) ||
            filenameFromLanzouUrl(target.href, responseFilename) || responseFilename ||
            probe.hint || (response.url && response.url !== target.href ? safariPathFilename(response.url) : '');
        }
        if (allowlisted) {
          writeProbeLog('Safari download filename probe response', {
            host: target.host,
            finalHost: response.url ? new URL(response.url).host : '',
            method,
            status: response.status,
            redirected: response.redirected,
            mime: contentType,
            hasContentDisposition: Boolean(disposition),
            filenameFound: Boolean(filename),
          });
        }
        if (!allowlisted || method !== 'HEAD' || filename || probe.hint
          || !([403, 405, 501].includes(response.status) || (response.ok && (isHtml || !fallback)))) break;
        method = 'GET';
      }
    } catch {
      if (allowlisted) {
        writeProbeLog('Safari download filename probe failed', {
          host: target.host,
          method,
          reason: controller.signal.aborted ? 'timeout' : 'request-failed',
        });
      }
    } finally {
      activeFilenameProbes.delete(probe);
      clearTimeout(timeout);
    }
    filename ||= probe.hint;
  }

  filename = filenameFromLanzouUrl(target.href, filename) || filename;
  filename ||= safariQueryFilename(target.href);
  filename ||= downloadFilename || resolveCapturedFilename(fallback, {
    sourceFilename: preferredUrlFilename(addExtensionFromCandidates(sourceFilename, { mime })),
    mime,
  });
  filename = filename.split(/[/\\]/).pop().trim();
  if (filename === '.' || filename === '..') filename = '';
  return { filename, contentDisposition, mime, autoDetectFilename: !filename };
}

// Observe only in-flight extension probes. Fetch may hide an intermediate
// Location or reject after the CDN receives the redirected request.
const activeFilenameProbes = new Set();

function safariPathFilename(url) {
  const name = preferredUrlFilename(filenameFromUrl(url));
  // A version selector on a reverse-DNS identifier suggests a package route.
  // Apply this only to inferred paths, never to explicit server filenames.
  if (/^(?:com|org|net|io|dev|app|edu|gov)(?:\.[a-z_]\w*){2,}$/i.test(name)
    && new URL(url).searchParams.has('version')) return '';
  return name;
}

function safariQueryFilename(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    for (const key of ['filename', 'file_name']) {
      const value = decodeHttpFilename(parsed.searchParams.get(key) || '');
      if (/[/\\\x00-\x1f]/.test(value)) continue;
      const hint = normalizeSourceFilename(value);
      if (preferredUrlFilename(hint) && !isLowQualityFilename(hint)) return hint;
    }
  } catch {}
  return '';
}

function observeFilenameRedirect(details, redirectUrl) {
  if (!redirectUrl || details.tabId >= 0) return;
  for (const probe of activeFilenameProbes) {
    if (probe.url !== details.url || probe.method !== details.method) continue;
    probe.hint = safariQueryFilename(redirectUrl) || probe.hint;
  }
}

function captureSafariUrlDirectly({
  url = '',
  referrer = '',
  sourcePageUrl = '',
  sourceFilename = '',
  sourceTabId,
  tabId,
  windowId,
  captureSource = 'safari-dnr-block',
  captureReason = 'url-extension',
  openPendingSurface = true,
  isFrameDownload = false,
} = {}) {
  const captureKey = `${typeof tabId === 'number' ? tabId : -1}:${url}`;
  cleanExpired(safariUrlCaptureClaims);
  const existing = safariUrlCaptureClaims.get(captureKey);
  // A dismissed confirmation is no longer a live task. A new click must
  // not return the previous pending key during the deduplication window.
  if (existing?.promise && (!existing.pendingKey || pendingDownloads[existing.pendingKey])) return existing.promise;

  const promise = (async () => {
    await configReady;
    if (await isSafariDnrBypassActive(tabId, url)) {
      writeProbeLog('Safari URL capture skipped for active browser bypass', { tabId, url });
      return { ok: false, bypass: true, resumeUrl: url };
    }
    if (!config.autoCapture || (!isFrameDownload && !isSafariDnrDownloadCandidate(url)) || isDownloadInterceptionBlockedForSource(sourcePageUrl, referrer)) {
      return { ok: false, bypass: true };
    }
    const cachedRequest = requestHeadersCache.get(url) || {};
    const headers = { ...(cachedRequest.headers || {}) };
    const cookieHeader = await getCookieHeaderForUrl(url);
    if (cookieHeader) headers.cookie = cookieHeader;
    if (referrer && !headers.referer) headers.referer = referrer;
    if (!headers['user-agent'] && typeof navigator !== 'undefined' && navigator.userAgent) {
      headers['user-agent'] = navigator.userAgent;
    }
    const urlFilename = filenameFromUrl(url, { download: true });
    const redirectFilename = filenameFromSafariRedirectUrl(url);
    const cached = getCachedResponseHeaders(url);
    const serverFilename = cached.expiresAt > Date.now() ? filenameFromCD(cached.contentDisposition) : '';
    const preferredLanzouFilename = filenameFromLanzouUrl(url, serverFilename);
    const filename = resolveCapturedFilename(preferredLanzouFilename || redirectFilename || urlFilename, {
      sourceFilename,
      candidates: [redirectFilename, urlFilename],
    });
    const resolveMetadata = isFrameDownload || isSafariDownloadAllowlisted(normalizeIntentUrl(url))
      ? () => resolveSafariDownloadMetadata(url, headers, referrer, { sourceFilename, isFrameDownload })
        .catch(() => ({ filename: '', autoDetectFilename: true }))
      : undefined;
    const taskInfo = {
      key: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
      url,
      filename,
      headers,
      method: 'GET',
      origin: deriveOrigin(url, referrer || sourcePageUrl),
      referrer,
      captureSource,
      captureReason,
      sourceTabId: typeof sourceTabId === 'number' ? sourceTabId : tabId,
      sourceWindowId: windowId,
      sourcePageUrl,
      addedAt: Date.now(),
    };
    writeProbeLog('Safari URL captured before browser download', {
      url,
      filename: taskInfo.filename,
      tabId,
      referrer,
      sourcePageUrl,
      captureSource,
      sourceFilename,
      redirectFilename,
    });
    return queueOrSendCapturedDownload(taskInfo, {
      resolveMetadata,
      openPopupOnFailure: false,
      openPendingSurface,
    });
  })().catch((error) => {
    writeProbeLog('Safari URL capture failed', {
      url,
      tabId,
      message: error?.message || String(error),
    });
    return { ok: false, error: error?.message || String(error) };
  });

  const claim = { promise, expiresAt: Date.now() + 30000 };
  safariUrlCaptureClaims.set(captureKey, claim);
  promise.then((result) => {
    if (safariUrlCaptureClaims.get(captureKey) !== claim) return;
    if (!result?.ok) safariUrlCaptureClaims.delete(captureKey);
    else if (result.pending) claim.pendingKey = result.key;
  });
  return promise;
}

function createResponseCaptureGate(waitForBrowserCancel = false) {
  if (!waitForBrowserCancel) {
    return {
      promise: Promise.resolve(),
      release() {},
    };
  }

  let released = false;
  let releaseGate;
  const promise = new Promise((resolve) => {
    releaseGate = resolve;
  });
  return {
    promise,
    release() {
      if (released) return;
      released = true;
      releaseGate();
    },
  };
}

function releaseResponseCaptureClaimAfterBrowserCancel(responseClaim) {
  if (!responseClaim) return;
  responseClaim.browserDownloadCancelCompleted = true;
  if (responseClaim.claimState) responseClaim.claimState.browserDownloadCancelCompleted = true;
  responseClaim.browserCancelGate?.release();
}

function rememberResponseCaptureClaim(url, promise, { cancelBrowserDownloadImmediately = false, claimState, browserCancelGate } = {}) {
  if (!url) return;
  responseCaptureClaims.set(url, {
    promise,
    cancelBrowserDownloadImmediately,
    browserDownloadCancelled: false,
    browserDownloadCancelCompleted: false,
    pendingSurfaceOpenRequested: false,
    claimState,
    browserCancelGate,
    expiresAt: Date.now() + 30000,
  });
  cleanExpired(responseCaptureClaims);
}

function openPendingSurfaceForResponseClaim(responseClaim, reason = '') {
  if (!responseClaim || responseClaim.pendingSurfaceOpenRequested) return Promise.resolve(false);
  responseClaim.pendingSurfaceOpenRequested = true;
  if (responseClaim.claimState) responseClaim.claimState.pendingSurfaceOpenRequested = true;

  return responseClaim.promise
    .catch(() => null)
    .then((claimResult) => {
      if (responseClaim.discarded || responseClaim.claimState?.discarded) return false;
      const key = claimResult?.result?.key;
      if (!claimResult?.result?.pending || !key) return false;
      const taskInfo = (key && pendingDownloads[key]) || responseClaim.claimState?.taskInfo;
      if (!taskInfo) return false;
      console.info('[Downlink][popup] opening deferred popup after browser download cancel', {
        key,
        url: taskInfo.url || '',
        filename: taskInfo.filename || '',
        reason,
      });
      return openTaskSurfaceForTask(taskInfo);
    });
}

function rememberRedirectIntent(sourceUrl = '', redirectUrl = '', details = {}) {
  if (!sourceUrl || !redirectUrl) return null;
  const requestMeta = requestHeadersCache.get(sourceUrl) || {};
  const intent = {
    sourceUrl,
    redirectUrl,
    method: details.method || requestMeta.method || '',
    headers: requestMeta.headers || {},
    tabId: details.tabId,
    sourceTabId: requestMeta.sourceTabId,
    sourceWindowId: requestMeta.sourceWindowId,
    sourceFilename: requestMeta.sourceFilename,
    sourcePageUrl: requestMeta.sourcePageUrl || details.initiator || requestMeta.headers?.referer || '',
    expiresAt: Date.now() + 30000,
  };
  redirectIntents.set(redirectUrl, intent);
  cleanExpired(redirectIntents);
  return intent;
}

function getRedirectIntent(...urls) {
  cleanExpired(redirectIntents);
  for (const url of urls) {
    if (!url) continue;
    const intent = redirectIntents.get(url);
    if (intent) return intent;
  }
  return null;
}

function deleteRedirectIntent(...urls) {
  for (const url of urls) {
    if (url) redirectIntents.delete(url);
  }
}

function isUserDownloadLikeResponse(details = {}) {
  const type = String(details.type || '').toLowerCase();
  if (!type) return true;
  return ['main_frame', 'sub_frame', 'object', 'other'].includes(type);
}

function shouldSendFromResponseHeaders(details = {}, classification = {}, redirectIntent = null) {
  if (redirectIntent) {
    return Boolean(classification.shouldCapture && (classification.byDisposition || classification.byExt || classification.byMime));
  }
  return Boolean(
    classification.shouldCapture &&
    classification.byDisposition &&
    (classification.byExt || classification.byMime) &&
    isUserDownloadLikeResponse(details)
  );
}

function isRedirectStatus(statusCode) {
  const status = Number(statusCode);
  return status >= 300 && status < 400;
}

function resolveRedirectUrl(baseUrl = '', location = '') {
  if (!location) return '';
  try {
    return new URL(location, baseUrl).href;
  } catch {
    return '';
  }
}

function isPostRedirectIntentCandidate(details = {}, redirectUrl = '') {
  if (!redirectUrl || !isRedirectStatus(details.statusCode)) return false;
  const method = String(details.method || requestHeadersCache.get(details.url)?.method || '').toUpperCase();
  if (!method || method === 'GET' || method === 'HEAD') return false;
  return true;
}

function isLikelyDownloadRedirectCandidate(details = {}, redirectUrl = '', contentDisposition = '') {
  if (!redirectUrl || !isRedirectStatus(details.statusCode) || !isUserDownloadLikeResponse(details)) return false;
  const classification = classifyDownloadCandidate(config, {
    url: redirectUrl,
    contentDisposition,
    source: 'redirect',
  });
  return Boolean(classification.shouldCapture && (classification.byDisposition || classification.byExt || classification.byMime));
}

function rememberSafariDnrRedirectCandidate(details = {}, redirectUrl = details.redirectUrl || '') {
  if (!config.autoCapture || !['main_frame', 'other'].includes(details.type) || typeof details.tabId !== 'number') return false;
  if (!isSafariDnrDownloadCandidate(redirectUrl)) return false;
  const requestMeta = requestHeadersCache.get(details.url) || {};
  const navigationSource = getSafariNavigationSource(details.tabId, redirectUrl);
  dnrNavigationCandidates.set(details.tabId, {
    url: redirectUrl,
    referrer: navigationSource.sourcePageUrl || requestMeta.sourcePageUrl || details.initiator || requestMeta.headers?.referer || details.url,
    sourcePageUrl: navigationSource.sourcePageUrl || requestMeta.sourcePageUrl || details.initiator || requestMeta.headers?.referer || details.url,
    stableSourcePageUrl: navigationSource.sourcePageUrl,
    sourceFilename: requestMeta.sourceFilename || filenameFromSafariRedirectUrl(redirectUrl),
    sourceTabId: navigationSource.sourceTabId ?? requestMeta.sourceTabId,
    sourceWindowId: navigationSource.sourceWindowId ?? requestMeta.sourceWindowId,
    requestId: details.requestId,
    expiresAt: Date.now() + 30000,
  });
  cleanExpired(dnrNavigationCandidates);
  writeProbeLog('DNR redirect target candidate observed', {
    tabId: details.tabId,
    sourceUrl: details.url,
    redirectUrl,
  });
  return true;
}

function safariBlockedNavigationFallback(candidate = {}, blockedUrl = '') {
  const urls = [candidate.sourcePageUrl, candidate.referrer];
  return urls.find((url) => /^https?:\/\//i.test(String(url || '')) && url !== blockedUrl) || 'about:blank';
}

function recoverSafariBlockedNavigation({
  tabId,
  blockedUrl = '',
  fallbackUrl = 'about:blank',
  trigger = 'unknown',
} = {}) {
  if (typeof tabId !== 'number') return Promise.resolve(false);
  const targetUrl = /^https?:\/\//i.test(String(fallbackUrl || '')) && fallbackUrl !== blockedUrl
    ? fallbackUrl
    : 'about:blank';
  return (async () => {
    const tab = await getTab(tabId);
    const currentUrl = String(tab?.url || '');
    const isSafariErrorPage = /^safari-resource:\/\/?.*ErrorPage\.html/i.test(currentUrl);
    if (currentUrl && currentUrl !== blockedUrl && currentUrl !== 'about:blank' && currentUrl !== targetUrl && !isSafariErrorPage) {
      writeProbeLog('blocked navigation recovery skipped because tab moved', {
        trigger,
        tabId,
        blockedUrl,
        currentUrl,
        targetUrl,
      });
      return false;
    }
    if (currentUrl === targetUrl) return true;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok, message = '') => {
        if (settled) return;
        settled = true;
        writeProbeLog(ok ? 'blocked navigation recovered' : 'blocked navigation recovery failed', {
          trigger,
          tabId,
          blockedUrl,
          targetUrl,
          message,
        });
        resolve(ok);
      };
      try {
        const result = chrome.tabs.update(tabId, { url: targetUrl }, () => {
          const message = getRuntimeLastErrorMessage();
          finish(!message, message);
        });
        result?.then?.(() => finish(true)).catch?.((error) => finish(false, error?.message || String(error)));
      } catch (error) {
        finish(false, error?.message || String(error));
      }
    });
  })();
}

function scheduleSafariBlockedNavigationRecovery(args = {}) {
  for (const delay of [0, 120, 400, 900]) {
    setTimeout(() => {
      recoverSafariBlockedNavigation({
        ...args,
        trigger: `${args.trigger || 'unknown'}:${delay}ms`,
      }).catch(() => {});
    }, delay);
  }
}

async function recoverSafariLocalBridgeFailure(details = {}, candidate = {}) {
  if (typeof details.tabId !== 'number') return false;
  const tab = await getTab(details.tabId);
  const hasSourcePage = /^https?:\/\//i.test(String(candidate.sourcePageUrl || ''));
  if (typeof tab?.openerTabId === 'number' && !hasSourcePage && chrome.tabs?.remove) {
    try {
      await callChromeApi(chrome.tabs.remove.bind(chrome.tabs), details.tabId);
      writeProbeLog('failed local bridge download tab closed', {
        tabId: details.tabId,
        openerTabId: tab.openerTabId,
        url: details.url,
      });
      return true;
    } catch {}
  }
  if (chrome.tabs?.goBack) {
    try {
      await callChromeApi(chrome.tabs.goBack.bind(chrome.tabs), details.tabId);
      writeProbeLog('failed local bridge navigation went back', {
        tabId: details.tabId,
        url: details.url,
      });
      return true;
    } catch {}
  }
  scheduleSafariBlockedNavigationRecovery({
    tabId: details.tabId,
    blockedUrl: details.url,
    fallbackUrl: safariBlockedNavigationFallback(candidate, details.url),
    trigger: 'local-bridge-onErrorOccurred',
  });
  return true;
}

function navigateSafariRedirectToDnrBridge(details = {}, redirectUrl = details.redirectUrl || '', trigger = 'redirect') {
  if (!rememberSafariDnrRedirectCandidate(details, redirectUrl)) return false;
  const navigationKey = `${details.tabId}:${redirectUrl}`;
  cleanExpired(dnrRedirectBridgeNavigations);
  if (dnrRedirectBridgeNavigations.has(navigationKey)) return true;
  dnrRedirectBridgeNavigations.set(navigationKey, { expiresAt: Date.now() + 30000 });

  writeProbeLog('redirect download candidate recorded for DNR bridge', {
    trigger,
    tabId: details.tabId,
    sourceUrl: details.url,
    redirectUrl,
  });
  // Observation alone is not proof that Safari's final request was stopped.
  // The task is submitted only after webNavigation reaches the loopback URL,
  // which can happen only after the DNR redirect has actually won.
  return true;
}

function isDownloadInProgress(item = {}) {
  return !item.state || item.state === 'in_progress';
}

function describeBrowserDownloadItem(item = {}) {
  return {
    id: item.id,
    url: item.finalUrl || item.url || '',
    filename: item.filename || '',
    state: item.state || '',
    mime: item.mime || '',
    totalBytes: item.totalBytes,
    danger: item.danger || '',
    exists: item.exists,
  };
}

function eraseBrowserDownloadItem(downloadId, reason = '') {
  // Safari 无 chrome.downloads API，浏览器下载由 webRequest blocking 直接取消，无需 erase
}

function cancelBrowserDownloadItem(item = {}, reason = 'captured-download') {
  // Safari 无 chrome.downloads API；下载已在 webRequest 阶段 cancel，这里仅标记完成
  return Promise.resolve({ cancelled: true, reason });
}

function isRestoredBrowserDownloadItem(item = {}) {
  if (!item.startTime) return false;
  const startTime = Date.parse(item.startTime);
  if (!Number.isFinite(startTime)) return false;
  return startTime < backgroundSessionStartedAt - RESTORED_DOWNLOAD_GRACE_MS;
}

const configReady = new Promise((resolve) => {
  loadStoredConfigCallback((stored) => {
    config = normalizeConfig({ ...DEFAULT_CONFIG, ...stored });
    applyLocaleFromConfig(config);
    resolve(config);
    syncMediaSniffingStateForActiveTabs().then(() => {
      broadcastUpdate();
    }).catch(() => {});
  });
});
configReady.then(refreshContextMenus);

configReady.then(async () => {
  startSafariLocalBridgeKeepalive();
  await refreshAppSafariRules().catch(() => {});
  return installSafariDownloadRedirectRules();
}).catch(() => {});

chrome.webNavigation?.onCommitted?.addListener?.((details) => {
  if (details.frameId !== 0 || typeof details.tabId !== 'number') return;
  getTab(details.tabId).then((tab) => {
    rememberSafariCommittedPage(details.tabId, details.url, tab?.windowId);
    return syncMediaSniffingStateForTab(details.tabId, details.url);
  }).then(() => {
    broadcastUpdate(details.tabId);
  }).catch(() => {});
});

chrome.webNavigation?.onCreatedNavigationTarget?.addListener?.((details) => {
  if (typeof details.tabId !== 'number' || typeof details.sourceTabId !== 'number') return;
  const committedSource = safariCommittedTabPages.get(details.sourceTabId) || {};
  const navigationSource = {
    sourcePageUrl: isUsableSafariBridgeSourcePage(committedSource.sourcePageUrl, details.url)
      ? committedSource.sourcePageUrl
      : '',
    sourceTabId: details.sourceTabId,
    sourceWindowId: committedSource.sourceWindowId,
    expiresAt: Date.now() + 30000,
  };
  // Record the source tab synchronously. A cached/loopback redirect can reach
  // the bridge before tabs.get(sourceTabId) resolves in Safari.
  safariCreatedNavigationSources.set(details.tabId, navigationSource);
  cleanExpired(safariCreatedNavigationSources);
  getTab(details.sourceTabId).then((sourceTab) => {
    const sourcePageUrl = String(sourceTab?.url || navigationSource.sourcePageUrl || '');
    navigationSource.sourcePageUrl = isUsableSafariBridgeSourcePage(sourcePageUrl, details.url) ? sourcePageUrl : '';
    navigationSource.sourceWindowId = sourceTab?.windowId;
    writeProbeLog('Safari created navigation target source recorded', {
      tabId: details.tabId,
      sourceTabId: details.sourceTabId,
      sourcePageUrl,
      targetUrl: details.url || '',
    });
  }).catch(() => {});
});

chrome.webNavigation?.onBeforeNavigate?.addListener?.(async (details) => {
  if (details.frameId > 0) {
    await handleSafariFrameBridgeNavigation(details);
    return;
  }
  if (details.frameId !== 0 || typeof details.tabId !== 'number') return;
  const bridgedUrl = safariLocalBridgeTargetUrl(details.url);
  if (bridgedUrl) {
    cleanExpired(dnrNavigationCandidates);
    const candidate = dnrNavigationCandidates.get(details.tabId);
    if (candidate && candidate.url !== bridgedUrl) {
      writeProbeLog('local DNR bridge navigation rejected for mismatched candidate', {
        tabId: details.tabId,
        url: bridgedUrl,
        candidateUrl: candidate?.url || '',
      });
      return;
    }
    if (!candidate) {
      // Safari may apply DNR before webNavigation/webRequest reports the
      // original URL. Wait for the content script running in the real
      // loopback document to confirm sender URL and target instead of
      // rejecting a takeover that has already stopped the browser download.
      writeProbeLog('local DNR bridge navigation awaiting document confirmation', {
        tabId: details.tabId,
        url: bridgedUrl,
      });
      return;
    }
    writeProbeLog('local DNR bridge navigation confirmed takeover; awaiting document confirmation', {
      tabId: details.tabId,
      url: bridgedUrl,
      sourcePageUrl: candidate.sourcePageUrl || '',
    });
    return;
  }
  if (!isSafariDnrDownloadCandidate(details.url)) {
    // Reset synchronously at the earliest main-frame navigation event. Safari
    // may report HLS responses before onCommitted/onUpdated, so clearing in
    // either later event can erase freshly captured media and its badge.
    mediaManager.clearTabState(details.tabId);
    mediaBlacklistBlockedTabs.delete(details.tabId);
    mediaManager.clearPreviewRule(details.tabId);
    return;
  }
  if (await isSafariDnrBypassActive(details.tabId, details.url)) {
    writeProbeLog('DNR download navigation left to Safari by active bypass', {
      tabId: details.tabId,
      url: details.url,
    });
    return;
  }
  const existingCandidate = dnrNavigationCandidates.get(details.tabId);
  if (existingCandidate?.url === details.url) {
    writeProbeLog('DNR download navigation reused redirect candidate', {
      tabId: details.tabId,
      url: details.url,
    });
    return;
  }
  const navigationSource = getSafariNavigationSource(details.tabId, details.url);
  const candidate = {
    url: details.url,
    sourcePageUrl: navigationSource.sourcePageUrl,
    stableSourcePageUrl: navigationSource.sourcePageUrl,
    sourceTabId: navigationSource.sourceTabId,
    sourceWindowId: navigationSource.sourceWindowId,
    sourceFilename: filenameFromSafariRedirectUrl(details.url),
    expiresAt: Date.now() + 30000,
  };
  dnrNavigationCandidates.set(details.tabId, candidate);
  cleanExpired(dnrNavigationCandidates);
  getTab(details.tabId).then((tab) => {
    const currentUrl = String(tab?.url || '');
    if (/^https?:\/\//i.test(currentUrl) && currentUrl !== candidate.url) candidate.sourcePageUrl = currentUrl;
    if (typeof candidate.sourceWindowId !== 'number') candidate.sourceWindowId = tab?.windowId;
  }).catch(() => {});
  writeProbeLog('DNR download navigation candidate observed', {
    tabId: details.tabId,
    url: details.url,
  });
});

chrome.webNavigation?.onErrorOccurred?.addListener?.((details) => {
  if (details.frameId > 0) {
    return handleSafariFrameBridgeNavigation(details);
  }
  if (details.frameId !== 0 || typeof details.tabId !== 'number') return;
  cleanExpired(dnrNavigationCandidates);
  const candidate = dnrNavigationCandidates.get(details.tabId);
  if (isSafariLocalBridgeNavigationUrl(details.url)) {
    writeProbeLog('local DNR bridge navigation error observed', {
      tabId: details.tabId,
      url: details.url,
      error: details.error || '',
    });
    recoverSafariLocalBridgeFailure(details, candidate || {}).catch(() => {});
    return;
  }
  if (!candidate || candidate.url !== details.url || !isSafariDnrDownloadCandidate(details.url)) return;
  writeProbeLog('blocked download navigation error observed', {
    tabId: details.tabId,
    url: details.url,
    error: details.error || '',
  });
  scheduleSafariBlockedNavigationRecovery({
    tabId: details.tabId,
    blockedUrl: details.url,
    fallbackUrl: safariBlockedNavigationFallback(candidate, details.url),
    trigger: 'onErrorOccurred',
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName && !['sync', 'local'].includes(areaName)) return;
  if (!activeConfigStorageArea || (areaName && areaName !== activeConfigStorageArea)) return;
  const previousMediaSniffingEnabled = isMediaSniffingEnabled(config);
  const previousAutoCapture = config.autoCapture;
  for (const key in changes) {
    if (key === CONFIG_STORAGE_AREA_KEY || key === 'effectiveSafariDownloadRules') continue;
    config[key] = changes[key].newValue;
  }
  config = normalizeConfig(config);
  applyLocaleFromConfig(config);
  if (changes.downloaderType && changes.downloaderType.oldValue !== changes.downloaderType.newValue) uiAlert = null;
  if (changes.language || changes.downloaderType) refreshContextMenus();
  const autoCaptureChanged = changes.autoCapture && previousAutoCapture !== config.autoCapture;
  const mediaSniffingEnabledChanged = previousMediaSniffingEnabled !== isMediaSniffingEnabled(config);
  if (autoCaptureChanged || changes.captureExtensions || changes.captureExtensionOverrides || changes.safariDownloadAllowlist || changes.safariDownloadRuleOverrides) {
    installSafariDownloadRedirectRules().catch(() => {});
  }
  if (autoCaptureChanged || mediaSniffingEnabledChanged || changes.downloaderType || changes.mediaSniffingBlacklist || changes.mediaSniffingBlacklistOverrides || changes.mediaSniffing) {
    syncMediaSniffingStateForActiveTabs().then(() => {
      broadcastUpdate();
    }).catch(() => {});
  }
});

function notify(title, message) {
  if (!chrome.notifications?.create) {
    writeProbeLog('notification API unavailable', { title, message });
    return;
  }
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title,
      message,
    }, () => {
      const error = getRuntimeLastErrorMessage();
      if (error) writeProbeLog('notification create failed', { title, message, error });
    });
  } catch (error) {
    writeProbeLog('notification create failed', {
      title,
      message,
      error: error?.message || String(error),
    });
  }
}

function buildGopeedDeepLink() {
  return 'gopeed://';
}

function buildGopeedBridgeUrl() {
  return chrome.runtime.getURL('gopeed-open.html');
}

async function openGopeedView() {
  const deepLink = buildGopeedDeepLink();
  try {
    const bridgeUrl = buildGopeedBridgeUrl();
    await chrome.tabs.create({ url: bridgeUrl });
    return { ok: true, url: bridgeUrl, target: deepLink, mode: 'bridge' };
  } catch (error) {
    try {
      await chrome.tabs.create({ url: deepLink });
      return { ok: true, url: deepLink, target: deepLink, mode: 'direct-fallback' };
    } catch (fallbackError) {
      const errorMessage = fallbackError?.message || error?.message || t('cannotLaunchGopeed', undefined, '无法唤起 Gopeed');
      notify(t('gopeedOpenFailed', undefined, 'Gopeed 打开失败'), errorMessage);
      return { ok: false, error: errorMessage };
    }
  }
}

const BROADCAST_UPDATE_DELAY_MS = 60;
let broadcastUpdateTimer = null;
const pendingMediaBroadcastTabs = new Set();

function flushBroadcastUpdate() {
  broadcastUpdateTimer = null;
  const mediaState = mediaManager.getState();
  const message = {
    type: 'TASKS_UPDATE',
    tasks,
    pending: pendingDownloads,
    pausedTabs: mediaState.pausedTabs,
    mediaBlacklistBlockedTabs: Array.from(mediaBlacklistBlockedTabs),
    hiddenTaskGids: Object.keys(hiddenTaskGids),
    uiAlert,
    config,
  };
  if (pendingMediaBroadcastTabs.size) {
    message.mediaPatch = true;
    message.media = {};
    for (const tabId of pendingMediaBroadcastTabs) {
      message.media[tabId] = mediaState.media[tabId] || [];
    }
    pendingMediaBroadcastTabs.clear();
  }
  try {
    const pending = chrome.runtime.sendMessage(message);
    pending?.catch?.(() => {});
  } catch {}
}

function broadcastUpdate(mediaTabId) {
  if (typeof mediaTabId === 'number' && mediaTabId >= 0) {
    pendingMediaBroadcastTabs.add(mediaTabId);
  }
  if (broadcastUpdateTimer) return;
  broadcastUpdateTimer = setTimeout(flushBroadcastUpdate, BROADCAST_UPDATE_DELAY_MS);
}

globalThis.DownlinkMotrix = globalThis.BackgroundMotrix?.createBridge({
  onUpdate: (incoming) => {
    for (const task of incoming) {
      if (tasks[task.gid]?.provider === 'motrix') tasks[task.gid] = { ...tasks[task.gid], ...task };
    }
    broadcastUpdate();
  },
});

const downloaderClients = downloaders.createClients({
  getPageRequestHeaders: (url, tabId) => {
    const request = requestHeadersCache.get(url);
    if (Number.isInteger(tabId) && request?.tabId === tabId && request.expiresAt > Date.now()) {
      return request.headers;
    }
    return {};
  },
  getConfig: () => config,
  notify,
  onTaskAccepted: ({ provider, gid, taskInfo, status, trackable }) => {
    if (provider === 'fluxdown') {
      clearUiAlert();
      return;
    }
    for (const [oldGid, task] of Object.entries(tasks)) {
      if (!task?.gid || task.status === 'paused') continue;
      delete tasks[oldGid];
      delete hiddenTaskGids[oldGid];
    }
    clearUiAlert();
    if (!trackable || !gid) {
      broadcastUpdate();
      return undefined;
    }
    const addedAt = taskInfo.addedAt || Date.now();
    tasks[gid] = {
      gid,
      url: taskInfo.url,
      filename: taskInfo.filename,
      addedAt,
      status,
      provider,
    };
    delete hiddenTaskGids[gid];
    broadcastUpdate();
    if (provider === 'aria2') {
      return Promise.all([
        rememberAria2OriginalUris(gid, [taskInfo.url]),
        rememberAria2TaskAddedAt(gid, addedAt),
      ]);
    }
    return undefined;
  },
  getPendingRayburstRequest,
  savePendingRayburstRequest,
  removePendingRayburstRequest,
  fetchRequest: safariLocalServiceFetch,
});

function rayburstMergeTrackType(media = {}) {
  if (media.streamProtocol || media.isLive === true) return '';
  if (media.kind === 'audio' || media.kind === 'video') return media.kind;
  const mime = String(media.mime || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (Number(media.width) > 0 && Number(media.height) > 0) return 'video';
  const ext = extOf(media.filename || media.resourceUrl || '');
  if (['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus'].includes(ext)) return 'audio';
  if (['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', 'ogv', 'flv'].includes(ext)) return 'video';
  return '';
}

function mediaResourceToRayburstTrack(media, trackType) {
  return {
    url: media.resourceUrl,
    filename: media.filename || '',
    headers: media.headers || {},
    referrer: media.referrer || media.headers?.referer || media.pageUrl || '',
    downloadPage: media.pageUrl || media.referrer || '',
    pageTitle: media.pageTitle || '',
    rayburstTrackType: trackType,
  };
}

const {
  aria2Call,
  buildExternalEndpoint,
  getAria2GlobalStat,
  getAria2Status,
  getGopeedTasks,
  getDownloaderLabel,
  sendRayburstCollection,
  sendTask: sendTaskToDownloader,
  testNeatdmConnection,
  testMotrixNextConnection,
  testGopeedConnection,
  testFluxdownConnection,
} = downloaderClients;

async function getSafariFluxdownBilibiliSourceOrigin(video, audio) {
  if (!Number.isInteger(video?.tabId) || video.tabId < 0 || video.tabId !== audio?.tabId) return '';
  const parse = (address) => {
    try {
      const url = new URL(address);
      return url.protocol === 'https:' && !url.username && !url.password ? url : null;
    } catch { return null; }
  };
  const cdn = (address) => {
    const host = parse(address)?.hostname || '';
    return ['bilivideo.com', 'bilivideo.cn'].some((domain) => host === domain || host.endsWith('.' + domain));
  };
  if (!cdn(video.resourceUrl) || !cdn(audio.resourceUrl)) return '';
  const tab = await callChromeApi(chrome.tabs.get.bind(chrome.tabs), video.tabId).catch(() => null);
  const page = parse(tab?.url);
  if (!page || !['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(page.hostname)) return '';
  if (!/^\/(?:video|bangumi\/play|cheese\/play)\//.test(page.pathname)) return '';
  // Do not reuse tracks from a previous page when Safari did record the page.
  for (const track of [video, audio]) {
    const recorded = parse(track.pageUrl);
    if (recorded && ['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(recorded.hostname)
      && (recorded.origin !== page.origin || recorded.pathname !== page.pathname)) return '';
  }
  return page.origin + '/';
}

async function hydrateSafariTaskRequestContext(taskInfo = {}) {
  if (config.downloaderType === 'fluxdown' && !taskInfo.audioTrack && shared.getYouTubePage(taskInfo.url)) {
    return taskInfo;
  }
  const headers = { ...(taskInfo.headers || {}) };
  const cookieHeader = headers.cookie ? '' : await getCookieHeaderForUrl(taskInfo.url);
  if (cookieHeader) headers.cookie = cookieHeader;
  const referrer = taskInfo.referrer || taskInfo.downloadPage || headers.referer || '';
  if (referrer && !headers.referer) headers.referer = referrer;
  if (!headers['user-agent'] && typeof navigator !== 'undefined' && navigator.userAgent) {
    headers['user-agent'] = navigator.userAgent;
  }
  return {
    ...taskInfo,
    headers,
    referrer,
    origin: taskInfo.origin || headers.origin || deriveOrigin(taskInfo.url, referrer),
  };
}

async function sendTask(
  taskInfo,
  extraOpts = {},
  { openPopupOnFailure = false, shouldReportFailure = () => true } = {},
  providerContext = {},
) {
  const provider = config.downloaderType;
  const hydratedTaskInfo = await hydrateSafariTaskRequestContext(taskInfo);
  if (provider !== config.downloaderType) {
    return { ok: false, actionable: true, error: t('downloaderChanged', undefined, '下载器设置不一致，请重新选择后再发送。') };
  }
  const result = await sendTaskToDownloader(hydratedTaskInfo, extraOpts, providerContext);
  if (result?.ok) {
    clearUiAlert();
    return result;
  }

  const message = result?.error || buildConnectionFailureText(getDownloaderLabel(provider));
  if (provider === config.downloaderType && shouldReportFailure()) {
    setUiAlert({
      type: result?.unsupported ? 'unsupported' : result?.actionable ? 'downloader-error' : 'connection-failure',
      downloaderLabel: getDownloaderLabel(provider),
      message,
    });
    if (openPopupOnFailure) await openTaskSurfaceForTask(hydratedTaskInfo);
  }
  return {
    ...result,
    error: message,
    downloaderLabel: getDownloaderLabel(provider),
  };
}

function observeTabScopedActionCall(result, operation, tabId) {
  if (!result || typeof result.catch !== 'function') return;
  result.catch((error) => {
    const message = error?.message || String(error || '');
    // A tab can disappear between a webRequest/tab event and this badge update.
    // WebExtension action APIs report that normal race as a rejected Promise.
    if (/\bNo tab with id\b/i.test(message)) return;
    console.warn('[Downlink][badge] failed to update tab badge', {
      operation,
      tabId,
      error: message,
    });
  });
}

function updateActionBadgeForTab(tabId, count, isPaused = false) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const isYouTubePage = youTubePageTabs.has(tabId);
  const showYouTubePage = isYouTubePage && shared.supportsYouTubePageDownload(config.downloaderType);
  const isCaptureDisabled = !config.autoCapture && !showYouTubePage;
  const badgeCount = isYouTubePage ? Number(showYouTubePage) : count;
  try {
    observeTabScopedActionCall(
      chrome.action.setBadgeBackgroundColor({ color: isCaptureDisabled || (isPaused && !showYouTubePage) ? '#6b7280' : '#e05c2a', tabId }),
      'setBadgeBackgroundColor',
      tabId
    );
  } catch {}
  try {
    observeTabScopedActionCall(chrome.action.setBadgeTextColor?.({ color: '#ffffff', tabId }), 'setBadgeTextColor', tabId);
  } catch {}
  try {
    observeTabScopedActionCall(
      chrome.action.setBadgeText({ text: isCaptureDisabled ? 'OFF' : (badgeCount > 0 ? String(Math.min(badgeCount, 99)) : ''), tabId }),
      'setBadgeText',
      tabId
    );
  } catch {}
}

function getActiveTabs() {
  return new Promise((resolve) => {
    if (!chrome.tabs?.query) {
      resolve([]);
      return;
    }
    try {
      const result = chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        resolve(Array.isArray(tabs) ? tabs : []);
      });
      if (result && typeof result.then === 'function') {
        result.then((tabs) => resolve(Array.isArray(tabs) ? tabs : [])).catch(() => resolve([]));
      }
    } catch {
      resolve([]);
    }
  });
}

async function syncMediaSniffingStateForTab(tabId, tabUrl = '') {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const snapshot = tabUrl ? { url: tabUrl } : await getTabSnapshot(tabId);
  if (shared.getYouTubePage(snapshot.url)) youTubePageTabs.add(tabId);
  else youTubePageTabs.delete(tabId);
  if (isMediaSniffingBlockedForUrl(snapshot.url, config)) {
    mediaBlacklistBlockedTabs.add(tabId);
    mediaManager.clearMediaResources(tabId);
  } else {
    mediaBlacklistBlockedTabs.delete(tabId);
  }
  const nextState = mediaManager.getState();
  updateActionBadgeForTab(
    tabId,
    nextState.media[tabId]?.length || 0,
    !isMediaSniffingEnabled(config) || nextState.pausedTabs.includes(tabId) || mediaBlacklistBlockedTabs.has(tabId)
  );
}

async function syncMediaSniffingStateForActiveTabs() {
  const tabs = await getActiveTabs();
  for (const tab of tabs) await syncMediaSniffingStateForTab(tab?.id, tab?.url || '');
}

function getTabSnapshot(tabId) {
  return new Promise((resolve) => {
    if (typeof tabId !== 'number' || tabId < 0) {
      resolve({ title: '', url: '' });
      return;
    }
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        resolve({ title: '', url: '' });
        return;
      }
      resolve({ title: tab.title || '', url: tab.url || '' });
    });
  });
}

function probeMediaMetadataInTab(media, timeoutMs = 12500) {
  if (!chrome.tabs?.sendMessage || !Number.isInteger(media?.tabId)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result?.ok ? result : null);
    };
    const timeout = setTimeout(() => finish(null), timeoutMs);
    try {
      const request = chrome.tabs.sendMessage(media.tabId, {
        type: 'PROBE_MEDIA_METADATA_IN_PAGE',
        resourceUrl: media.resourceUrl,
        kind: media.kind,
        streamProtocol: media.streamProtocol,
      });
      // Safari's WebExtension implementation is Promise-first here and can
      // leave the Chromium-style callback pending indefinitely.
      if (request && typeof request.then === 'function') {
        request.then(finish, () => finish(null));
      } else {
        finish(request);
      }
    } catch {
      finish(null);
    }
  });
}

const mediaManager = mediaModule.createMediaManager({
  fallbackMediaFilename,
  escapeRegex: shared.escapeRegex,
  hashString: shared.hashString,
  totalSizeFromHeaders: shared.totalSizeFromHeaders,
  mediaKindOf: shared.mediaKindOf,
  deriveOrigin,
  updateActionBadgeForTab,
  broadcastUpdate,
  getRequestHeaders: ({ requestId, tabId, url }) => {
    const request = mediaRequestHeadersCache.get(requestId);
    if (request?.tabId === tabId && request.url === url && request.expiresAt > Date.now()) {
      return request.headers;
    }
    return {};
  },
  getTabSnapshot,
  probeMediaMetadata: probeMediaMetadataInTab,
  canAutoProbeMediaMetadata: Boolean(chrome.tabs?.sendMessage),
  updateSessionRules: updateSafariSessionRules,
});

async function pollTasks() {
  await configReady;
  if (!Object.keys(tasks).length) return;
  if (Object.values(tasks).some(task => task.provider === 'motrix')) void globalThis.DownlinkMotrix?.refresh().catch(() => {});
  let gopeedTasksById = null;
  if (Object.values(tasks).some((task) => task?.provider === 'gopeed')) {
    try {
      const gopeedTasks = await getGopeedTasks();
      if (Array.isArray(gopeedTasks)) {
        gopeedTasksById = new Map(gopeedTasks.map((task) => [task.id, task]));
      }
    } catch {}
  }
  for (const gid of Object.keys(tasks)) {
    if (tasks[gid]?.provider === 'gopeed') {
      const status = gopeedTasksById?.get(gid);
      if (!status) continue;
      const taskOpts = status.meta?.opts || status.meta?.opt || {};
      const optName = taskOpts.name || '';
      const fileName = optName || status.meta?.res?.files?.[0]?.name || '';
      const filePath = status.meta?.res?.files?.[0]?.path || '';
      const mappedStatus = {
        ready: 'waiting',
        wait: 'waiting',
        running: 'active',
        pause: 'paused',
        done: 'complete',
        error: 'error',
      }[status.status] || status.status || tasks[gid].status;
      tasks[gid] = {
        ...tasks[gid],
        status: mappedStatus,
        totalLength: Number(status.size || status.meta?.res?.size) || 0,
        completedLength: Number(status.progress?.downloaded) || 0,
        downloadSpeed: Number(status.progress?.speed) || 0,
        connections: Number(taskOpts.extra?.connections) || 0,
        filePath: filePath || tasks[gid].filePath || '',
        dirPath: dirname(filePath || tasks[gid].filePath || ''),
        filename: fileName || tasks[gid].filename,
      };
      continue;
    }
    if (tasks[gid]?.provider && tasks[gid].provider !== 'aria2') continue;
    try {
      const status = await getAria2Status(gid);
      tasks[gid] = {
        ...tasks[gid],
        status: status.status,
        totalLength: parseInt(status.totalLength, 10) || 0,
        completedLength: parseInt(status.completedLength, 10) || 0,
        downloadSpeed: parseInt(status.downloadSpeed, 10) || 0,
        connections: parseInt(status.connections, 10) || 0,
        filePath: status.files?.[0]?.path || tasks[gid].filePath || '',
        dirPath: dirname(status.files?.[0]?.path || tasks[gid].filePath || ''),
        filename: status.files?.[0]?.path?.split(/[\\/]/).pop() || tasks[gid].filename,
      };
    } catch {}
  }
  broadcastUpdate();
}

setInterval(pollTasks, 1200);

// Safari 专用：webRequest blocking 取消下载，无 chrome.downloads API，无 extraHeaders

// media sniffing 作为 fire-and-forget 调用，避免占用 onHeadersReceived 的 cancel 返回值
function runMediaSniffing(details) {
  if (!isMediaSniffingEnabled(config)) return;
  (async () => {
    try {
      const tabSnapshot = await getTabSnapshot(details.tabId);
      if (!isMediaSniffingEnabled(config)) return;
      if (isMediaSniffingBlockedForUrl(tabSnapshot.url || details.initiator || '', config)) {
        mediaBlacklistBlockedTabs.add(details.tabId);
        return;
      }
      mediaBlacklistBlockedTabs.delete(details.tabId);
      if (shared.getYouTubePage(tabSnapshot.url || details.initiator)) return;
      await mediaManager.handleMediaResponse(details, tabSnapshot);
    } catch (error) {
      console.warn('[Downlink][media] sniffing failed', error?.message || String(error));
    }
  })();
}

const requestHeaderExtraInfoSpec = ['requestHeaders'];
const responseHeaderExtraInfoSpec = ['responseHeaders'];
writeProbeLog('runtime detection', { runtime: 'safari', requestHeaderExtraInfoSpec, responseHeaderExtraInfoSpec, userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'no navigator', hasDNR: Boolean(chrome.declarativeNetRequest), hasDNRDynamic: Boolean(chrome.declarativeNetRequest?.updateDynamicRules), hasWebRequestBlocking: false });

async function captureSafariFrameBridge({ url, tabId, referrer = '', sourcePageUrl = '', windowId }) {
  if (typeof tabId !== 'number' || tabId < 0 || !matchesSafariFrameDownloadRule(url)) {
    return { ok: false, error: 'iframe-download-not-eligible' };
  }
  const navigationSource = getSafariNavigationSource(tabId, url);
  const source = sourcePageUrl || navigationSource.sourcePageUrl || (await getTab(tabId))?.url || referrer;
  const result = await captureSafariUrlDirectly({
    url,
    referrer: referrer || source,
    sourcePageUrl: source,
    sourceFilename: filenameFromSafariRedirectUrl(url),
    sourceTabId: tabId,
    tabId,
    windowId: windowId ?? navigationSource.sourceWindowId,
    captureSource: 'safari-local-dnr-frame',
    captureReason: 'iframe-local-rule',
    isFrameDownload: true,
  });
  writeProbeLog('local DNR iframe handoff completed', {
    tabId,
    ok: Boolean(result?.ok),
    pending: Boolean(result?.pending),
    error: result?.error || '',
  });
  return result;
}

async function handleSafariFrameBridgeNavigation({ tabId, url }) {
  try {
    await configReady;
    if (!config.autoCapture) return;
    // Confirm the GET-only DNR redirect. An original subframe navigation can
    // also be a form POST, and webNavigation does not report its method.
    const targetUrl = safariFrameBridgeTargetUrl(url);
    if (targetUrl) await captureSafariFrameBridge({ url: targetUrl, tabId });
  } catch {
    // The loopback network listener and bridge document can also hand off.
  }
}

async function handleSafariSendHeaders(details) {
    await configReady;
    if (!config.autoCapture || details.method === 'HEAD') return;
    const headers = {};
    for (const header of details.requestHeaders || []) headers[header.name.toLowerCase()] = header.value;
    const frameTargetUrl = safariFrameBridgeTargetUrl(details.url);
    if (frameTargetUrl) {
      // A sandboxed iframe may never run the bridge content script. The
      // authenticated loopback request itself confirms the DNR handoff.
      if (details.method === 'GET') {
        await captureSafariFrameBridge({ url: frameTargetUrl, tabId: details.tabId, referrer: headers.referer })
          .catch(() => {});
      }
      return;
    }
    const bridgeTargetUrl = safariLocalBridgeRequestTargetUrl(details.url);
    if (bridgeTargetUrl && details.type === 'other' && typeof details.tabId === 'number') {
      cleanExpired(dnrNavigationCandidates);
      const candidate = dnrNavigationCandidates.get(details.tabId);
      if (!candidate && (details.tabId < 0 || mediaManager.getActivePreviewRequestInfo(bridgeTargetUrl))) {
        return;
      }
      if (candidate && candidate.url !== bridgeTargetUrl) {
        writeProbeLog('local DNR other-resource request rejected for mismatched candidate', {
          tabId: details.tabId,
          url: bridgeTargetUrl,
          candidateUrl: candidate.url || '',
        });
        return;
      }
      if (candidate) dnrNavigationCandidates.delete(details.tabId);
      const navigationSource = getSafariNavigationSource(details.tabId, bridgeTargetUrl);
      const sourcePageUrl = String(candidate?.sourcePageUrl || navigationSource.sourcePageUrl || details.initiator || headers.referer || '');
      const referrer = String(candidate?.referrer || sourcePageUrl);
      writeProbeLog('local DNR other-resource takeover confirmed', {
        tabId: details.tabId,
        url: bridgeTargetUrl,
        sourcePageUrl,
      });
      captureSafariUrlDirectly({
        url: bridgeTargetUrl,
        referrer,
        sourcePageUrl,
        sourceFilename: candidate?.sourceFilename || filenameFromSafariRedirectUrl(bridgeTargetUrl),
        sourceTabId: candidate?.sourceTabId ?? navigationSource.sourceTabId,
        tabId: details.tabId,
        windowId: candidate?.sourceWindowId ?? navigationSource.sourceWindowId,
        captureSource: 'safari-local-dnr-other',
        captureReason: 'dnr-regex-substitution-other',
        openPendingSurface: true,
      }).then((result) => {
        writeProbeLog('local DNR other-resource takeover completed', {
          tabId: details.tabId,
          url: bridgeTargetUrl,
          ok: Boolean(result?.ok),
          pending: Boolean(result?.pending),
          error: result?.error || '',
        });
      }).catch(() => {});
      return;
    }
    const previewRequest = mediaManager.getActivePreviewRequestInfo(details.url);
    if (previewRequest) {
      const actualHeaders = Object.keys(headers);
      writeProbeLog('preview media request observed', {
        resourceType: details.type || '',
        tabId: details.tabId,
        modes: previewRequest.modes,
        expectedHeaders: previewRequest.expectedHeaders,
        observedExpectedHeaders: previewRequest.expectedHeaders.filter((name) => actualHeaders.includes(name)),
        missingHeaders: previewRequest.expectedHeaders.filter((name) => !actualHeaders.includes(name)),
      });
    }
    const clickIntent = getDownloadClickIntent(details.url);
    if (isMediaSniffingEnabled() && details.requestId != null && details.tabId >= 0) {
      mediaRequestHeadersCache.set(details.requestId, {
        headers,
        tabId: details.tabId,
        url: details.url,
        expiresAt: Date.now() + 60000,
      });
      cleanExpired(mediaRequestHeadersCache);
    }
    requestHeadersCache.set(details.url, {
      headers,
      method: details.method,
      tabId: details.tabId,
      sourceTabId: clickIntent?.tabId,
      sourceWindowId: clickIntent?.windowId,
      sourceFilename: clickIntent?.filename,
      sourcePageUrl: clickIntent?.pageUrl || details.initiator || headers.referer || '',
      expiresAt: Date.now() + 60000,
    });
    cleanExpired(requestHeadersCache);
}

try {
  chrome.webRequest.onSendHeaders.addListener(
    handleSafariSendHeaders,
    { urls: ['<all_urls>'] },
    requestHeaderExtraInfoSpec
  );
  writeProbeLog('onSendHeaders listener registered', { extraInfoSpec: requestHeaderExtraInfoSpec });
} catch (error) {
  writeProbeLog('onSendHeaders listener registration failed', {
    extraInfoSpec: requestHeaderExtraInfoSpec,
    message: error?.message || String(error),
    stack: error?.stack || '',
  });
}

// Safari 的 webRequest 只能观察响应；返回 { cancel: true } 不会可靠地停止下载。
// 响应头链路记录 302 目标，DNR 在目标请求发出前完成真正接管。
async function handleSafariHeadersReceived(details) {
    if (activeFilenameProbes.size && isRedirectStatus(details.statusCode)) {
      observeFilenameRedirect(details, resolveRedirectUrl(details.url, getResponseHeaderValue(details.responseHeaders, 'location')));
    }
    if (details.method === 'HEAD') return;
    await configReady;
    // media sniffing：fire-and-forget，不阻塞监听器返回值
    runMediaSniffing(details);
    if (await isSafariDnrBypassActive(details.tabId, details.url)) {
      // Keep the allow rule across 3xx hops. Once the terminal response has
      // passed DNR evaluation it is safe to remove the one-shot rule.
      if (!isRedirectStatus(details.statusCode)) {
        const bypass = safariDnrBypassRules.get(details.tabId);
        if (bypass) setTimeout(() => clearSafariDnrBypassRule(details.tabId, bypass), 1000);
      }
      writeProbeLog('Safari response left to browser by active bypass', {
        tabId: details.tabId,
        url: details.url,
        statusCode: details.statusCode,
      });
      return;
    }
    if (!config.autoCapture) return;

    const contentDisposition = getResponseHeaderValue(details.responseHeaders, 'content-disposition');
    const contentType = getResponseHeaderValue(details.responseHeaders, 'content-type');
    const redirectUrl = resolveRedirectUrl(details.url, getResponseHeaderValue(details.responseHeaders, 'location'));
    const totalBytes = parseResponseSize(details.responseHeaders);
    const requestMeta = requestHeadersCache.get(details.url) || {};
    const explicitAttachment = /attachment/i.test(contentDisposition);
    const downloadLikeRequest = isUserDownloadLikeResponse(details);

    // Playback segments and XHR/fetch resources may use configured download
    // suffixes such as .m4s, but they are not browser download navigations.
    // Keep media sniffing above, then leave these responses out of the download
    // caches, candidate map, and persistent probe log.
    if (!isRedirectStatus(details.statusCode) && !explicitAttachment && !downloadLikeRequest) return;

    if (contentDisposition || contentType) {
      responseHeadersCache.set(details.url, {
        contentDisposition,
        contentType,
        totalBytes,
        tabId: details.tabId,
        sourceTabId: requestMeta.sourceTabId,
        sourceWindowId: requestMeta.sourceWindowId,
        sourceFilename: requestMeta.sourceFilename,
        sourcePageUrl: requestMeta.sourcePageUrl || details.initiator || requestMeta.headers?.referer || '',
        expiresAt: Date.now() + 60000,
      });
      cleanExpired(responseHeadersCache);
    }

    if (isRedirectStatus(details.statusCode) && redirectUrl) {
      navigateSafariRedirectToDnrBridge(details, redirectUrl, 'onHeadersReceived');
      const existingIntent = getRedirectIntent(details.url);
      if (existingIntent) {
        redirectIntents.set(redirectUrl, {
          ...existingIntent,
          redirectUrl,
          expiresAt: Date.now() + 30000,
        });
        deleteRedirectIntent(details.url);
        return;
      }
      if (typeof requestMeta.sourceTabId === 'number') {
        rememberRedirectIntent(details.url, redirectUrl, details);
        return;
      }
      if (isLikelyDownloadRedirectCandidate(details, redirectUrl, contentDisposition)) {
        rememberRedirectIntent(details.url, redirectUrl, details);
        return;
      }
      if (isPostRedirectIntentCandidate(details, redirectUrl)) rememberRedirectIntent(details.url, redirectUrl, details);
      return;
    }

    if (details.statusCode && ![200, 206].includes(details.statusCode)) return;
    const redirectIntent = getRedirectIntent(details.url);
    if (isDownloadInterceptionBlockedForSource(
      redirectIntent?.sourcePageUrl,
      requestMeta.sourcePageUrl,
      details.initiator,
      requestMeta.headers?.referer
    )) {
      if (redirectIntent) deleteRedirectIntent(details.url, redirectIntent.sourceUrl, redirectIntent.redirectUrl);
      return;
    }

    const classification = classifyDownloadCandidate(config, {
      url: details.url,
      mime: contentType,
      contentDisposition,
      source: 'headers',
    });
    if (!classification.shouldCapture) { writeProbeLog('capture skip: shouldCapture=false', { url: details.url, mime: contentType, contentDisposition, byExt: classification.byExt, byMime: classification.byMime, byDisposition: classification.byDisposition, reason: classification.reason }); return; }

    const markedInfo = {
      filename: classification.filename,
      mime: classification.mime,
      contentDisposition,
      captureSource: redirectIntent ? 'redirect' : classification.source,
      captureReason: classification.reason,
      tabId: typeof redirectIntent?.tabId === 'number' ? redirectIntent.tabId : details.tabId,
      sourceTabId: typeof redirectIntent?.sourceTabId === 'number' ? redirectIntent.sourceTabId : requestMeta.sourceTabId,
      sourceWindowId: typeof redirectIntent?.sourceWindowId === 'number' ? redirectIntent.sourceWindowId : requestMeta.sourceWindowId,
      sourceFilename: redirectIntent?.sourceFilename || requestMeta.sourceFilename,
      sourcePageUrl: redirectIntent?.sourcePageUrl || requestMeta.sourcePageUrl || details.initiator || requestMeta.headers?.referer || '',
      size: totalBytes,
      expiresAt: Date.now() + 30000,
    };
    markedUrls.set(details.url, markedInfo);
    cleanExpired(markedUrls);
    if (redirectIntent) deleteRedirectIntent(details.url, redirectIntent.sourceUrl, redirectIntent.redirectUrl);
    writeProbeLog('download response observed without takeover', {
      url: details.url,
      reason: classification.reason,
      hasRedirectIntent: Boolean(redirectIntent),
    });
}

try {
  chrome.webRequest.onBeforeRedirect?.addListener?.(
    (details) => {
      observeFilenameRedirect(details, details.redirectUrl);
      if (details.method === 'HEAD') return;
      isSafariDnrBypassActive(details.tabId, details.redirectUrl || details.url).then((bypassed) => {
        if (!bypassed) navigateSafariRedirectToDnrBridge(details, details.redirectUrl, 'onBeforeRedirect');
      }).catch(() => {});
    },
    { urls: ['<all_urls>'] }
  );
  writeProbeLog('onBeforeRedirect listener registered');
} catch (error) {
  writeProbeLog('onBeforeRedirect listener registration failed', {
    message: error?.message || String(error),
  });
}

try {
  chrome.webRequest.onHeadersReceived.addListener(
    handleSafariHeadersReceived,
    { urls: ['<all_urls>'] },
    responseHeaderExtraInfoSpec
  );
  writeProbeLog('onHeadersReceived listener registered', {
    mode: 'observe-only',
    extraInfoSpec: responseHeaderExtraInfoSpec,
  });
} catch (error) {
  writeProbeLog('onHeadersReceived blocking registration failed', {
    extraInfoSpec: responseHeaderExtraInfoSpec,
    message: error?.message || String(error),
    stack: error?.stack || '',
  });
  try {
    chrome.webRequest.onHeadersReceived.addListener(
      handleSafariHeadersReceived,
      { urls: ['<all_urls>'] },
      ['responseHeaders']
    );
    writeProbeLog('onHeadersReceived listener registered', {
      mode: 'non-blocking-fallback',
      extraInfoSpec: ['responseHeaders'],
    });
  } catch (fallbackError) {
    writeProbeLog('onHeadersReceived fallback registration failed', {
      message: fallbackError?.message || String(fallbackError),
      stack: fallbackError?.stack || '',
    });
  }
}

// media sniffing 已并入上方 blocking 监听器，避免 Safari 多监听器干扰 cancel 返回值
// Safari 无 chrome.downloads API，下载捕获完全由 webRequest blocking 完成

// A popup can submit or close immediately after changing the downloader.
// Re-check after each wait: another switch can be queued during the write.
let settingsSaved = null;
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (String(msg?.type || '').startsWith('MOTRIX_')) return;
  (async () => {
    await configReady;

    if (msg && msg.type === 'PROBE_PING') {
      writeProbeLog('probe ping received', { senderUrl: sender?.url || '' });
      sendResponse({ type: 'PROBE_PONG', at: new Date().toISOString() });
      return;
    }

    if (['CAPTURE_LINK_DOWNLOAD', 'CAPTURE_DNR_DOWNLOAD', 'GET_STATE', 'ADD_URL', 'CONFIRM_DOWNLOAD', 'ADD_MEDIA_TASK',
      'ADD_MOTRIX_MEDIA_MERGE', 'ADD_FLUXDOWN_MEDIA_MERGE', 'ADD_RAYBURST_MEDIA_COLLECTION'].includes(msg.type)) {
      while (settingsSaved) await settingsSaved;
      if (!msg.youTubePage && msg.downloaderType && msg.downloaderType !== config.downloaderType) {
        sendResponse({ ok: false, actionable: true, error: t('downloaderChanged', undefined, '下载器设置不一致，请重新选择后再发送。') });
        return;
      }
    }
    switch (msg.type) {
      case 'GET_HOST_SERVICE_STATUS': {
        let connected = false;
        try {
          const status = await Promise.race([
            sendSafariNativeMessage({ type: 'HOST_SERVICE_STATUS' }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('host-status-timeout')), 2200)),
          ]);
          connected = status?.connected === true;
        } catch (_) { /* A failed probe must never start the host app. */ }
        sendResponse({ connected });
        // Refresh redirect rules as well, so stopping the host removes stale
        // redirects and restarting it restores capture without reloading Safari.
        await ensureSafariLocalBridge({ force: true });
        await installSafariDownloadRedirectRules({ useCachedBridge: true });
        break;
      }
      case 'MEDIA_PLAYER_UPDATE': {
        const pageUrl = sender.tab?.url || sender.url;
        const enabled = isMediaSniffingEnabled(config) && !isMediaSniffingBlockedForUrl(pageUrl, config);
        sendResponse({ ok: true, enabled: mediaManager.updatePlayer(sender, msg, enabled) });
        break;
      }
      case 'GET_STATE':
        {
          const mediaState = mediaManager.getState();
          const requestedTabId = Number.isInteger(msg.tabId) && msg.tabId >= 0 ? msg.tabId : null;
          const media = requestedTabId === null
            ? mediaState.media
            : { [requestedTabId]: mediaState.media[requestedTabId] || [] };
          sendResponse({ tasks, pending: pendingDownloads, media, pausedTabs: mediaState.pausedTabs, mediaBlacklistBlockedTabs: Array.from(mediaBlacklistBlockedTabs), config, hiddenTaskGids: Object.keys(hiddenTaskGids), uiAlert });
        }
        break;
      case 'TRACK_DOWNLOAD_CLICK':
        sendResponse({
          ok: rememberDownloadClickIntent({
            url: msg.url,
            filename: msg.filename,
            tabId: sender?.tab?.id,
            windowId: sender?.tab?.windowId,
            pageUrl: sender?.tab?.url,
          }),
        });
        break;
      case 'REGISTER_SAFARI_PAGE_CONTEXT': {
        const tabId = sender?.tab?.id;
        const ok = rememberSafariCommittedPage(tabId, msg.url, sender?.tab?.windowId);
        if (ok) {
          await syncMediaSniffingStateForTab(tabId, msg.url);
          broadcastUpdate(tabId);
        }
        sendResponse({ ok });
        break;
      }
      case 'CAPTURE_SAFARI_IFRAME_NAVIGATION': {
        const url = String(msg.url || '');
        const tabId = sender?.tab?.id;
        const sourcePageUrl = String(sender?.url || sender?.tab?.url || '');
        if (!config.autoCapture || !/^https?:\/\//i.test(sourcePageUrl) ||
            !matchesSafariFrameDownloadRule(url) || !safariLocalBridgeUrl) {
          sendResponse({ ok: false, error: 'iframe-download-not-eligible' });
          break;
        }
        // Only submit when Safari has an installed redirect for this URL.
        const rules = await chrome.declarativeNetRequest.getSessionRules();
        const frameRedirect = `${safariLocalBridgeUrl}/?iframe=1&url=\\1#\\1`;
        if (!rules.some(({ action, condition }) => action.redirect?.regexSubstitution === frameRedirect &&
            condition.resourceTypes?.includes('sub_frame') && new RegExp(condition.regexFilter).test(url))) {
          sendResponse({ ok: false, error: 'iframe-redirect-not-installed' });
          break;
        }
        sendResponse(await captureSafariFrameBridge({
          url,
          tabId,
          sourcePageUrl,
          referrer: new URL(sourcePageUrl).origin + '/',
          windowId: sender?.tab?.windowId,
        }));
        break;
      }
      case 'CAPTURE_LOCAL_DNR_BRIDGE': {
        const tabId = sender?.tab?.id;
        const openerTabId = sender?.tab?.openerTabId;
        const url = String(msg.url || '');
        const senderUrl = String(sender?.url || sender?.tab?.url || '');
        const frameTargetUrl = safariFrameBridgeTargetUrl(senderUrl);
        if (frameTargetUrl) {
          if (frameTargetUrl !== url) {
            sendResponse({ ok: false, error: 'invalid-dnr-document-context' });
            break;
          }
          const result = await captureSafariFrameBridge({
            url,
            tabId,
            referrer: msg.referrer,
            sourcePageUrl: sender?.tab?.url,
            windowId: sender?.tab?.windowId,
          });
          const bypass = !result?.ok && await installSafariDnrBypassRule(tabId, url);
          sendResponse({ ...result, bridgeHandled: Boolean(result?.ok), bypass, resumeUrl: bypass ? url : '' });
          break;
        }
        if (sender?.frameId > 0) {
          sendResponse({ ok: false, error: 'invalid-dnr-document-context' });
          break;
        }
        cleanExpired(dnrNavigationCandidates);
        const candidate = typeof tabId === 'number' ? dnrNavigationCandidates.get(tabId) : null;
        if (!isValidSafariLocalBridgeMessageContext(senderUrl, url, candidate)) {
          writeProbeLog('local DNR bridge message rejected for invalid document context', {
            tabId,
            url,
            senderUrl,
            candidateUrl: candidate?.url || '',
          });
          sendResponse({ ok: false, error: 'invalid-dnr-document-context' });
          break;
        }
        if (candidate) dnrNavigationCandidates.delete(tabId);
        cleanExpired(safariCreatedNavigationSources);
        const createdSource = safariCreatedNavigationSources.get(tabId);
        const sourceTabId = candidate?.sourceTabId ?? createdSource?.sourceTabId ?? openerTabId;
        const sourcePageUrl = String(candidate?.sourcePageUrl || msg.referrer || '');
        const stableSourcePageUrl = String(candidate?.stableSourcePageUrl || createdSource?.sourcePageUrl || '');
        const referrer = String(candidate?.referrer || sourcePageUrl);
        if (!config.autoCapture || !isSafariDnrDownloadCandidate(url) || isDownloadInterceptionBlockedForSource(sourcePageUrl, referrer)) {
          const bypass = await installSafariDnrBypassRule(tabId, url);
          sendResponse({
            ok: false,
            error: 'download-not-eligible',
            bypass,
            resumeUrl: bypass ? url : '',
          });
          break;
        }
        writeProbeLog('local DNR bridge carried download target', {
          tabId,
          url,
          referrer,
          sourcePageUrl,
        });
        const result = await captureSafariUrlDirectly({
          url,
          referrer,
          sourcePageUrl,
          sourceFilename: candidate?.sourceFilename || filenameFromSafariRedirectUrl(url),
          sourceTabId,
          tabId,
          windowId: candidate?.sourceWindowId ?? sender?.tab?.windowId,
          captureSource: 'safari-local-dnr-bridge',
          captureReason: 'dnr-regex-substitution',
          openPendingSurface: false,
        });
        const recoveryMode = result?.ok ? scheduleSafariBridgeRecovery({
          tabId,
          sourceTabId,
          openerTabId,
          sourcePageUrl: stableSourcePageUrl,
          targetUrl: url,
        }) : '';
        const bridgeHandled = Boolean(result?.ok && recoveryMode);
        const closeBridgeTab = recoveryMode === 'close';
        sendResponse({ ...result, url, bridgeHandled, closeBridgeTab, recoveryMode });
        if (result?.pending && result?.key) scheduleSafariBridgePendingSurface(result.key);
        break;
      }
      case 'CAPTURE_DNR_DOWNLOAD': {
        const tabId = sender?.tab?.id;
        cleanExpired(dnrNavigationCandidates);
        const candidate = typeof tabId === 'number' ? dnrNavigationCandidates.get(tabId) : null;
        if (typeof tabId === 'number') dnrNavigationCandidates.delete(tabId);
        const url = String(candidate?.url || '');
        const sourcePageUrl = String(candidate?.sourcePageUrl || msg.referrer || '');
        const referrer = String(candidate?.referrer || sourcePageUrl);
        if (!config.autoCapture || !isSafariDnrDownloadCandidate(url) || isDownloadInterceptionBlockedForSource(sourcePageUrl)) {
          sendResponse({ ok: false, error: 'download-not-eligible', bypass: true });
          break;
        }
        writeProbeLog('DNR download bridge received navigation', {
          tabId,
          url,
          referrer,
          sourcePageUrl,
        });
        const result = await captureSafariUrlDirectly({
          url,
          referrer,
          sourcePageUrl,
          sourceFilename: candidate?.sourceFilename || '',
          sourceTabId: candidate?.sourceTabId,
          tabId,
          windowId: candidate?.sourceWindowId ?? sender?.tab?.windowId,
          captureSource: 'safari-dnr-bridge',
          captureReason: 'main-frame-redirect',
        });
        sendResponse({ ...result, url });
        break;
      }
      case 'OPEN_TASK_SURFACE':
        sendResponse({ ok: await openTaskSurface() });
        break;
      case 'CAPTURE_LINK_DOWNLOAD': {
        const url = String(msg.url || '');
        const sourcePageUrl = String(msg.referrer || sender?.tab?.url || '');
        let protocol = '';
        try {
          protocol = new URL(url).protocol;
        } catch {}
        if (!config.autoCapture || !['http:', 'https:'].includes(protocol) || isDownloadInterceptionBlockedForSource(sourcePageUrl)) {
          sendResponse({ ok: false, bypass: true });
          break;
        }

        const referrer = sourcePageUrl;
        const cachedRequest = requestHeadersCache.get(url) || {};
        const headers = { ...(cachedRequest.headers || {}) };
        const cookieHeader = await getCookieHeaderForUrl(url);
        if (cookieHeader) headers.cookie = cookieHeader;
        if (referrer && !headers.referer) headers.referer = referrer;
        if (!headers['user-agent'] && typeof navigator !== 'undefined' && navigator.userAgent) {
          headers['user-agent'] = navigator.userAgent;
        }
        const taskInfo = {
          key: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
          url,
          headers,
          method: 'GET',
          origin: deriveOrigin(url, referrer),
          referrer,
          captureSource: 'safari-link-click',
          captureReason: 'pre-navigation',
          sourceTabId: sender?.tab?.id,
          sourceWindowId: sender?.tab?.windowId,
          sourcePageUrl,
          addedAt: Date.now(),
        };
        const resolveMetadata = () => resolveSafariDownloadMetadata(url, headers, referrer, {
          downloadFilename: String(msg.downloadFilename || ''),
        }).catch(() => ({ filename: '', autoDetectFilename: true }));
        while (settingsSaved) await settingsSaved;
        if (shouldConfirmBeforeSend()) {
          const key = await enqueuePendingDownload({
            ...taskInfo,
            filenameResolving: true,
            autoDetectFilename: true,
          }, { openSurface: false });
          openTaskSurfaceForTask(taskInfo).catch(() => {});
          sendResponse({ ok: true, pending: true, key });
          const metadata = await resolveMetadata();
          const pending = pendingDownloads[key];
          if (pending) {
            Object.assign(pending, metadata, { filenameResolving: false });
            broadcastUpdate();
          }
          break;
        }
        Object.assign(taskInfo, await resolveMetadata());
        writeProbeLog('capture link before navigation', {
          url,
          filename: taskInfo.filename,
          sourceTabId: taskInfo.sourceTabId,
        });
        sendResponse(await queueOrSendCapturedDownload(taskInfo, {
          openPopupOnFailure: false,
          openPendingSurface: true,
        }));
        break;
      }
      case 'CONFIRM_DOWNLOAD': {
        const info = pendingDownloads[msg.key];
        if (!info) break;
        if (info.filenameResolving) {
          sendResponse({ ok: false, filenameResolving: true });
          break;
        }
        const filename = typeof msg.filename === 'string' ? msg.filename : info.filename;
        const autoDetectFilename = !filename && (info.autoDetectFilename || info.captureSource === 'safari-link-click');
        const result = await sendTask({ ...info, filename, autoDetectFilename }, msg.opts || {}, { openPopupOnFailure: false });
        if (result?.ok) delete pendingDownloads[msg.key];
        sendResponse(result);
        broadcastUpdate();
        break;
      }
      case 'REJECT_DOWNLOAD':
        delete pendingDownloads[msg.key];
        broadcastUpdate();
        sendResponse({ ok: true });
        break;
      case 'ADD_URL':
        if (msg.youTubePage && (!shared.supportsYouTubePageDownload(config.downloaderType) ||
            (msg.downloaderType && msg.downloaderType !== config.downloaderType))) {
          sendResponse({ ok: false, actionable: true, error: t('youTubeDownloaderUnavailable', undefined, '请确认当前下载器支持发送 YouTube 链接。') });
          break;
        }
        sendResponse(await sendTask({
          url: msg.url,
          youTubePage: msg.youTubePage === true,
          sourceTabId: msg.youTubePage === true ? msg.sourceTabId : undefined,
          autoDetectFilename: msg.youTubePage === true,
          filename: msg.filename || filenameFromLanzouUrl(msg.url) || '',
          headers: msg.headers || {},
          method: msg.method || 'GET',
          body: typeof msg.body === 'string' ? msg.body : undefined,
          labels: msg.labels || undefined,
          referrer: msg.referrer || '',
          addedAt: Date.now(),
        }, msg.opts || {}, { openPopupOnFailure: false }));
        break;
      case 'ADD_MEDIA_TASK': {
        const media = mediaManager.findMediaResourceById(msg.id);
        if (!media) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        sendResponse(await sendTask({
          url: media.resourceUrl,
          filename: msg.filename || media.filename || '',
          headers: media.headers || {},
          method: 'GET',
          mime: media.mime || '',
          contentDisposition: media.contentDisposition || '',
          referrer: media.referrer || media.headers?.referer || media.pageUrl || '',
          downloadPage: media.pageUrl || media.referrer || '',
          origin: media.origin || '',
          kind: media.kind || '',
          streamProtocol: media.streamProtocol || '',
          isLive: typeof media.isLive === 'boolean' ? media.isLive : undefined,
          pageTitle: media.pageTitle || '',
          taskOrigin: 'media-sniffing',
          addedAt: Date.now(),
        }, msg.opts || {}, { openPopupOnFailure: false }, {
          motrixNextConnectionConfig: msg.connectionConfig,
        }));
        break;
      }
      case 'ADD_FLUXDOWN_MEDIA_MERGE':
      case 'ADD_RAYBURST_MEDIA_COLLECTION': {
        const fluxdown = msg.type === 'ADD_FLUXDOWN_MEDIA_MERGE';
        if (config.downloaderType !== (fluxdown ? 'fluxdown' : 'motrixnext')) {
          const error = fluxdown
            ? t('fluxdownMergeOnly', undefined, '请选择 FluxDown 后再提交合并任务。')
            : t('rayburstMergeOnly', undefined, '智能合并仅支持 Rayburst');
          sendResponse({ ok: false, unsupported: true, error });
          break;
        }
        const ids = Array.isArray(msg.ids) ? [...new Set(msg.ids.map(String))] : [];
        const selected = ids.map((id) => mediaManager.findMediaResourceById(id)).filter(Boolean);
        if (selected.length !== ids.length) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        const tracks = selected.map((media) => ({ media, type: rayburstMergeTrackType(media) }));
        if (tracks.some((track) => !track.type)) {
          sendResponse({ ok: false, unsupported: true, error: t('rayburstMergeUnrecognized', undefined, '部分所选资源无法识别为音频或视频') });
          break;
        }
        const video = tracks.find((track) => track.type === 'video')?.media;
        const filename = msg.filename || video?.filename || '';
        if (fluxdown) {
          const audio = tracks.find((track) => track.type === 'audio')?.media;
          if (tracks.length !== 2 || !video || !audio || video.tabId !== audio.tabId
            || video.resourceUrl === audio.resourceUrl) {
            sendResponse({ ok: false, error: t('rayburstMergeSelectionHint', undefined, '请选择一条视频和一条音频') });
            break;
          }
          const sourceOrigin = await getSafariFluxdownBilibiliSourceOrigin(video, audio);
          const asTrack = (media, type) => {
            const track = mediaResourceToRayburstTrack(media, type);
            return sourceOrigin ? { ...track, downloadPage: sourceOrigin } : track;
          };
          const audioTrack = await hydrateSafariTaskRequestContext(asTrack(audio, 'audio'));
          sendResponse(await sendTask({ ...asTrack(video, 'video'), filename, audioTrack }));
          break;
        }
        const hydratedTracks = await Promise.all(tracks.map(({ media, type }) =>
          hydrateSafariTaskRequestContext(mediaResourceToRayburstTrack(media, type))
        ));
        sendResponse(await sendRayburstCollection(
          hydratedTracks,
          filename,
          msg.format,
          msg.connectionConfig,
        ));
        break;
      }
      case 'GET_MEDIA_ITEM': {
        const media = mediaManager.findMediaResourceById(msg.id);
        if (!media) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        sendResponse({ ok: true, media });
        break;
      }
      case 'PREPARE_MEDIA_PREVIEW': {
        const media = mediaManager.findMediaResourceById(msg.id);
        if (!media) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        try {
          const result = await mediaManager.preparePreviewRule(msg.tabId, media);
          sendResponse({ ok: true, ...result });
        } catch (error) {
          sendResponse({ ok: false, error: error?.message || t('previewPatchFailed', undefined, '预览请求补头失败') });
        }
        break;
      }
      case 'PREPARE_MEDIA_METADATA': {
        const media = mediaManager.findMediaResourceById(msg.id);
        if (!media) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        try {
          const result = await mediaManager.prepareMetadataRule(media);
          sendResponse({ ok: true, ...result });
        } catch (error) {
          sendResponse({ ok: false, error: error?.message || t('previewPatchFailed', undefined, '预览请求补头失败') });
        }
        break;
      }
      case 'PREPARE_MEDIA_METADATA_BATCH': {
        const media = Array.from(new Set(msg.ids || []))
          .map((id) => mediaManager.findMediaResourceById(id))
          .filter(Boolean);
        if (!media.length) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        try {
          sendResponse(await mediaManager.prepareMetadataRules(media));
        } catch (error) {
          sendResponse({ ok: false, error: error?.message || t('previewPatchFailed', undefined, '预览请求补头失败') });
        }
        break;
      }
      case 'PREPARE_MEDIA_HOVER_PREVIEW': {
        const media = mediaManager.findMediaResourceById(msg.id);
        if (!media) {
          sendResponse({ ok: false, error: t('mediaExpired', undefined, '媒体资源不存在或已过期。') });
          break;
        }
        try {
          const result = await mediaManager.prepareHoverPreviewRule(media);
          sendResponse({ ok: true, ...result });
        } catch (error) {
          sendResponse({ ok: false, error: error?.message || t('previewPatchFailed', undefined, '预览请求补头失败') });
        }
        break;
      }
      case 'CLEAR_MEDIA_PREVIEW':
        await mediaManager.clearPreviewRule(msg.tabId);
        sendResponse({ ok: true });
        break;
      case 'CLEAR_MEDIA_METADATA': {
        await mediaManager.clearMetadataRule(msg.id);
        sendResponse({ ok: true });
        break;
      }
      case 'CLEAR_MEDIA_HOVER_PREVIEW': {
        await mediaManager.clearHoverPreviewRule(msg.id);
        sendResponse({ ok: true });
        break;
      }
      case 'UPDATE_MEDIA_METADATA': {
        const updated = mediaManager.updateMediaMetadata(msg.id, {
          duration: typeof msg.duration === 'number' ? msg.duration : undefined,
          isLive: typeof msg.isLive === 'boolean' ? msg.isLive : undefined,
          width: typeof msg.width === 'number' ? msg.width : undefined,
          height: typeof msg.height === 'number' ? msg.height : undefined,
          kind: ['audio', 'video', 'media'].includes(msg.kind) ? msg.kind : undefined,
          metadataFailed: typeof msg.metadataFailed === 'boolean' ? msg.metadataFailed : undefined,
          metadataProbed: typeof msg.metadataProbed === 'boolean' ? msg.metadataProbed : undefined,
        });
        if (!updated) {
          sendResponse({ ok: false });
          break;
        }
        sendResponse({ ok: true });
        break;
      }
      case 'CLEAR_MEDIA':
        mediaManager.clearMediaResources(msg.tabId);
        broadcastUpdate(msg.tabId);
        sendResponse({ ok: true });
        break;
      case 'ADD_SITE_TO_MEDIA_BLACKLIST': {
        const tabSnapshot = await getTabSnapshot(msg.tabId);
        const hostname = hostnameFromUrl(tabSnapshot.url);
        if (!hostname) {
          sendResponse({ ok: false, error: t('mediaBlacklistSiteUnavailable', undefined, '当前页面无法加入媒体嗅探黑名单') });
          break;
        }
        const mediaSniffingBlacklist = addHostnameToMediaSniffingBlacklist(config.mediaSniffingBlacklist, hostname);
        await saveConfigAndSync({ mediaSniffingBlacklist });
        await syncMediaSniffingStateForTab(msg.tabId, tabSnapshot.url);
        broadcastUpdate(msg.tabId);
        sendResponse({ ok: true, hostname, mediaSniffingBlacklist });
        break;
      }
      case 'REMOVE_SITE_FROM_MEDIA_BLACKLIST': {
        const tabSnapshot = await getTabSnapshot(msg.tabId);
        const hostname = hostnameFromUrl(tabSnapshot.url);
        if (!hostname) {
          sendResponse({ ok: false, error: t('mediaBlacklistSiteUnavailable', undefined, '当前页面无法修改媒体嗅探黑名单') });
          break;
        }
        if (normalizeMediaSniffingBlacklist(config.mediaSniffingBlacklist).split(',').includes('*')) {
          sendResponse({
            ok: false,
            globalDisabled: true,
            error: t('mediaBlacklistGlobalDisabled', undefined, '媒体嗅探已全局禁用，请在设置中删除 * 后再恢复'),
          });
          break;
        }
        const mediaSniffingBlacklist = removeHostnameFromMediaSniffingBlacklist(config.mediaSniffingBlacklist, hostname);
        await saveConfigAndSync({ mediaSniffingBlacklist });
        await syncMediaSniffingStateForTab(msg.tabId, tabSnapshot.url);
        broadcastUpdate(msg.tabId);
        sendResponse({ ok: true, hostname, mediaSniffingBlacklist });
        break;
      }
      case 'PAUSE_MEDIA_SNIFFING':
        mediaManager.pauseSniffing(msg.tabId);
        updateActionBadgeForTab(msg.tabId, mediaManager.getState().media[msg.tabId]?.length || 0, true);
        broadcastUpdate(msg.tabId);
        sendResponse({ ok: true });
        break;
      case 'RESUME_MEDIA_SNIFFING':
        if (!Number.isInteger(msg.tabId) || msg.tabId < 0) {
          sendResponse({ ok: false });
          break;
        }
        await syncMediaSniffingStateForTab(msg.tabId);
        if (mediaBlacklistBlockedTabs.has(msg.tabId)) {
          broadcastUpdate(msg.tabId);
          sendResponse({ ok: false, disabled: true, blacklisted: true });
          break;
        }
        if (!config.autoCapture) {
          sendResponse({ ok: false, disabled: true });
          break;
        }
        if (config.mediaSniffingEnabled !== true) {
          try {
            await saveConfigAndSync({ mediaSniffingEnabled: true });
          } catch {
            sendResponse({ ok: false });
            break;
          }
        }
        mediaManager.resumeSniffing(msg.tabId);
        updateActionBadgeForTab(msg.tabId, mediaManager.getState().media[msg.tabId]?.length || 0, false);
        broadcastUpdate(msg.tabId);
        sendResponse({ ok: true });
        break;
      case 'CLEAR_MEDIA_BADGE':
        if (typeof msg.tabId === 'number' && msg.tabId >= 0) {
          const state = mediaManager.getState();
          updateActionBadgeForTab(msg.tabId, state.media[msg.tabId]?.length || 0, state.pausedTabs.includes(msg.tabId));
        }
        sendResponse({ ok: true });
        break;
      case 'PAUSE_TASK':
        if (tasks[msg.gid]?.provider === 'motrix') {
          sendResponse({ ok: false });
          break;
        }
        if (tasks[msg.gid]?.provider === 'aria2' || !tasks[msg.gid]?.provider) await aria2Call('pause', [msg.gid]).catch(() => {});
        sendResponse({ ok: true });
        break;
      case 'RESUME_TASK':
        if (tasks[msg.gid]?.provider === 'motrix') {
          sendResponse({ ok: false });
          break;
        }
        if (tasks[msg.gid]?.provider === 'aria2' || !tasks[msg.gid]?.provider) await aria2Call('unpause', [msg.gid]).catch(() => {});
        sendResponse({ ok: true });
        break;
      case 'REMOVE_TASK':
        if (tasks[msg.gid]?.provider === 'motrix') {
          sendResponse({ ok: false });
          break;
        }
        if (tasks[msg.gid]?.provider === 'aria2' || !tasks[msg.gid]?.provider) {
          await aria2Call('remove', [msg.gid]).catch(() => {});
          await aria2Call('removeDownloadResult', [msg.gid]).catch(() => {});
        }
        await forgetAria2OriginalUris(msg.gid);
        delete hiddenTaskGids[msg.gid];
        delete tasks[msg.gid];
        broadcastUpdate();
        sendResponse({ ok: true });
        break;
      case 'TEST_CONNECTION':
        const testConfig = getEffectiveConfig(msg.config);
        if (testConfig.downloaderType === 'motrix') {
          sendResponse(await globalThis.DownlinkMotrix.test());
          break;
        }
        if (testConfig.downloaderType === 'abdownload') {
          try {
            const endpoint = buildExternalEndpoint(testConfig, '/queues');
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), EXTERNAL_LAUNCHER_TIMEOUT_MS);
            let res;
            try {
              res = await fetch(endpoint, { signal: controller.signal });
            } finally {
              clearTimeout(timer);
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            clearUiAlert();
            sendResponse({ ok: true, mode: 'abdownload', message: t('connectedToEndpoint', [endpoint], `已连接 ${endpoint}`) });
          } catch (error) {
            sendResponse({ ok: false, mode: 'abdownload', error: buildConnectionFailureText('AB DM') });
          }
          break;
        }
        if (testConfig.downloaderType === 'neatdm') {
          const result = await testNeatdmConnection();
          if (result?.ok) clearUiAlert();
          sendResponse(result);
          break;
        }
        if (testConfig.downloaderType === 'motrixnext') {
          const result = await testMotrixNextConnection(testConfig);
          if (result?.ok) clearUiAlert();
          sendResponse(result);
          break;
        }
        if (testConfig.downloaderType === 'fluxdown') {
          const result = await testFluxdownConnection(testConfig);
          if (result.ok) clearUiAlert();
          sendResponse(result);
          break;
        }
        if (testConfig.downloaderType === 'gopeed') {
          const result = await testGopeedConnection(testConfig);
          if (result?.ok) clearUiAlert();
          sendResponse(result);
          break;
        }
        try {
          const stat = await getAria2GlobalStat(testConfig);
          clearUiAlert();
          sendResponse({ ok: true, stat, mode: 'aria2' });
        } catch (error) {
          sendResponse({ ok: false, error: buildConnectionFailureText('Aria2'), mode: 'aria2' });
        }
        break;
      case 'SAVE_CONFIG': {
        const save = (settingsSaved || Promise.resolve()).then(() => saveConfigAndSync(msg.config || {}));
        const pending = save.then(() => true, () => false);
        settingsSaved = pending;
        const ok = await pending;
        if (settingsSaved === pending) settingsSaved = null;
        sendResponse({ ok, downloaderType: config.downloaderType });
        break;
      }
      case 'REFRESH_ARIA2_TRACKERS':
        {
          const result = await refreshAria2TrackersFromSubscriptions();
          sendResponse({ ok: true, ...result });
        }
        break;
      case 'OPEN_GOPEED_VIEW':
        sendResponse(await openGopeedView());
        break;
      case 'ARIA2_RPC':
        {
          const method = String(msg.method || '');
          if (!ARIA2_MANAGER_METHODS.has(method)) {
            sendResponse({ ok: false, error: `Unsupported aria2 method: ${method}` });
            break;
          }
          try {
            let params = Array.isArray(msg.params) ? msg.params : [];
            let purgedGids = [];
            if (method === 'purgeDownloadResult') {
              try {
                const stopped = await aria2Call('tellStopped', [0, MAX_ARIA2_ORIGINAL_URI_RECORDS], msg.config);
                purgedGids = (Array.isArray(stopped) ? stopped : [])
                  .map((task) => task?.gid)
                  .filter(Boolean);
              } catch {}
            }
            const effectiveConfig = getEffectiveConfig(msg.config);
            if (method === 'addUri' && Array.isArray(effectiveConfig.aria2Trackers) && effectiveConfig.aria2Trackers.length) {
              const uris = Array.isArray(params[0]) ? params[0] : [];
              const hasMagnet = uris.some((uri) => /^magnet:/i.test(String(uri || '')));
              const opts = params[1] && typeof params[1] === 'object' && !Array.isArray(params[1]) ? params[1] : {};
              if (hasMagnet && !opts['bt-tracker']) {
                params = [...params];
                params[1] = { ...opts, 'bt-tracker': effectiveConfig.aria2Trackers.join(',') };
              }
            }
            let result = await aria2Call(method, params, msg.config);
            if (method === 'addUri') {
              await rememberAria2OriginalUris(result, params[0]);
              const gid = String(result || '').trim();
              const addedAt = Date.now();
              if (gid) {
                await rememberAria2TaskAddedAt(gid, addedAt);
              }
            } else if (ARIA2_TASK_RESULT_METHODS.has(method)) {
              result = await attachAria2OriginalUris(result);
            }
            if (ARIA2_REMOVE_METHODS.has(method)) {
              await forgetAria2OriginalUris(params[0]);
              await forgetAria2TaskAddedAt(params[0]);
            } else if (method === 'purgeDownloadResult') {
              await forgetAria2OriginalUris(purgedGids);
              await forgetAria2TaskAddedAt(purgedGids);
            }
            sendResponse({ ok: true, result });
          } catch (error) {
            sendResponse({ ok: false, error: error?.message || String(error) });
          }
        }
        break;
    }
  })();

  return true;
});

chrome.commands?.onCommand?.addListener((command) => {
  if (command !== 'toggle-auto-capture') return;
  queueAutoCaptureToggle().catch((error) => {
    console.warn('[Downlink] failed to toggle auto capture from shortcut', error);
  });
});

chrome.runtime.onInstalled.addListener(() => {
  configReady
    .then(() => refreshAria2TrackersFromSubscriptions({ force: false }))
    .catch(() => {});
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  await configReady;
  while (settingsSaved) await settingsSaved;
  if (info.menuItemId !== `send-to-${config.downloaderType}`) return;
  const url = shared.selectedDownloadUrl(info.selectionText) || info.linkUrl;
  if (!url) return;
  const isMagnet = /^magnet:/i.test(url);
  if (isLanrarVerificationDownloadUrl(url)) {
    writeProbeLog('context menu opening verification download page', {
      url,
      sourceTabId: tab?.id,
    });
    try {
      await chrome.tabs.create({
        url,
        active: true,
        ...(typeof tab?.id === 'number' ? { openerTabId: tab.id } : {}),
      });
    } catch {
      if (typeof tab?.id === 'number') await chrome.tabs.update(tab.id, { url });
    }
    return;
  }
  const reqHeaders = { ...(requestHeadersCache.get(url)?.headers || {}) };
  const cookieHeader = isMagnet ? '' : await getCookieHeaderForUrl(url);
  while (settingsSaved) await settingsSaved;
  if (info.menuItemId !== `send-to-${config.downloaderType}`) return;
  if (cookieHeader) reqHeaders.cookie = cookieHeader;
  if (tab?.url && !reqHeaders.referer) reqHeaders.referer = tab.url;
  if (!reqHeaders['user-agent'] && typeof navigator !== 'undefined' && navigator.userAgent) {
    reqHeaders['user-agent'] = navigator.userAgent;
  }
  const taskInfo = {
    url,
    autoDetectFilename: isMagnet,
    filename: isMagnet ? '' : filenameFromLanzouUrl(url) || url.split('?')[0].split('/').pop() || '',
    headers: reqHeaders,
    method: config.downloaderType === 'fluxdown' ? 'GET' : requestHeadersCache.get(url)?.method || 'GET',
    referrer: reqHeaders.referer || tab?.url || '',
    sourceTabId: tab?.id,
    sourceWindowId: tab?.windowId,
    addedAt: Date.now(),
  };
  if (shouldConfirmBeforeSend()) {
    await enqueuePendingDownload(taskInfo);
    return;
  }
  await sendTask(taskInfo, {}, { openPopupOnFailure: true });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  youTubePageTabs.delete(tabId);
  mediaBlacklistBlockedTabs.delete(tabId);
  safariCommittedTabPages.delete(tabId);
  safariCreatedNavigationSources.delete(tabId);
  dnrNavigationCandidates.delete(tabId);
  clearSafariDnrBypassRule(tabId);
  mediaManager.clearTabState(tabId);
  mediaManager.clearPreviewRule(tabId);
});

chrome.windows?.onRemoved?.addListener?.((windowId) => {
  if (windowId === taskFallbackWindowId) taskFallbackWindowId = null;
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  syncMediaSniffingStateForTab(tabId).then(() => broadcastUpdate()).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') {
    if (changeInfo.url) {
      return syncMediaSniffingStateForTab(tabId, changeInfo.url).then(() => broadcastUpdate()).catch(() => {});
    }
    return;
  }
  // Main-frame navigation cleanup is handled by webNavigation.onCommitted.
  // Clearing here races with Safari's early media responses and makes the
  // toolbar badge flash before being reset to an empty value.
  return syncMediaSniffingStateForTab(tabId, changeInfo.url).then(() => broadcastUpdate()).catch(() => {});
});

chrome.runtime.onStartup.addListener(async () => {
  await configReady;
  refreshAria2TrackersFromSubscriptions({ force: false }).catch(() => {});
  if (config.downloaderType !== 'aria2') return;
  await Promise.all([aria2OriginalUrisReady, aria2TaskMetaReady]);
  try {
    for (const status of await aria2Call('tellActive')) {
      const filePath = status.files?.[0]?.path || '';
      tasks[status.gid] = {
        gid: status.gid,
        url: getAria2OriginalUris(status.gid)[0] || status.files?.[0]?.uris?.[0]?.uri || '',
        filename: filePath.split(/[\\/]/).pop() || '',
        filePath,
        dirPath: dirname(filePath),
        addedAt: getAria2TaskAddedAt(status.gid),
        status: status.status,
      };
    }
  } catch {}
});

globalThis.isDirectMediaResource = isDirectMediaResource;
globalThis.openGopeedView = openGopeedView;
globalThis.getBackgroundConfig = () => config;
globalThis.__backgroundTestHooks = {
  setUiAlert,
  clearUiAlert,
  pollTasks,
  openTaskSurface,
  waitForAutoCaptureToggle: () => autoCaptureTogglePromise,
  mediaManager,
};
