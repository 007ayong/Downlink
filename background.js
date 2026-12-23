// background.js — Downlink Service Worker
// 拆分为：基础工具 / 下载器适配 / 事件注册

try {
  importScripts(
    'filename-logic.js',
    'lib/config-defaults.js',
    'lib/archive-volumes.js',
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
} catch {}

const {
  DEFAULT_CAPTURE_EXTENSIONS,
} = globalThis.ConfigDefaults;
const DEFAULT_MEDIA_SNIFFING_BLACKLIST = globalThis.ConfigDefaults.DEFAULT_MEDIA_SNIFFING_BLACKLIST;
const DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST = globalThis.ConfigDefaults.DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST;
const DEFAULT_ARIA2_TRACKER_SUBSCRIPTION = 'https://ngosang.github.io/trackerslist/trackers_best.txt';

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
  captureMime: true,
  skipSmallDownloads: false,
  smallDownloadThresholdBytes: 1048576,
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
let taskOpenForTaskPromise = null;
const pendingTaskPopupRequests = new Map();
let lastTaskSurfaceOpenError = '';
let firefoxPopupRetryTimer = null;
let firefoxPopupRetryAttempts = 0;
const FIREFOX_PANEL_RETRY_DELAYS_MS = [250, 500, 1000, 1500, 2000, 3000, 5000];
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
const mediaPanelAttachmentResponses = new Map();
const redirectIntents = new Map();
const EXTERNAL_LAUNCHER_TIMEOUT_MS = 3000;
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
const ARIA2_TASK_RESULT_METHODS = new Set(['tellActive', 'tellWaiting', 'tellStopped', 'tellStatus']);
let aria2OriginalUris = {};
let aria2OriginalUrisReady = Promise.resolve();
let aria2OriginalUrisWrite = Promise.resolve();
let aria2TaskMeta = {};
let aria2TaskMetaReady = Promise.resolve();
let aria2TaskMetaWrite = Promise.resolve();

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

function loadStoredConfigCallback(callback) {
  let settled = false;
  const finish = (stored) => {
    if (settled) return;
    settled = true;
    if (!stored) return callback(DEFAULT_CONFIG);
    const restored = { ...stored };
    for (const [listKey, overrideKey] of SYNCED_RULE_LISTS) {
      const overrides = restored[overrideKey];
      if (overrides && Object.hasOwn(overrides, 'savedText') && overrides.savedText !== restored[listKey]) {
        restored[overrideKey] = null;
      }
    }
    callback(restored);
  };
  const finishWithLocalConfig = (stored) => {
    // Local settings include saves made while sync was unavailable.
    // Read them over sync defaults so restarting cannot restore stale ports.
    const cacheDefaults = { ...DEFAULT_CONFIG, ...stored };
    try {
      const localResult = chrome.storage.local?.get?.(cacheDefaults, (cached) => {
        finish({ ...stored, ...cached });
      });
      if (localResult && typeof localResult.then === 'function') {
        localResult.then((cached) => finish({ ...stored, ...cached })).catch(() => finish(stored));
      }
      if (!chrome.storage.local?.get) finish(stored);
    } catch {
      finish(stored);
    }
  };
  const fallbackToLocal = () => {
    try {
      const localResult = chrome.storage.local?.get?.(DEFAULT_CONFIG, (stored) => finish(stored));
      if (localResult && typeof localResult.then === 'function') {
        localResult.then((stored) => finish(stored)).catch(() => finish(DEFAULT_CONFIG));
      }
      if (!chrome.storage.local?.get) finish(DEFAULT_CONFIG);
    } catch {
      finish(DEFAULT_CONFIG);
    }
  };

  try {
    const syncResult = chrome.storage.sync?.get?.(DEFAULT_CONFIG, (stored) => {
      const error = getRuntimeLastErrorMessage();
      if (error) fallbackToLocal();
      else finishWithLocalConfig(stored);
    });
    if (syncResult && typeof syncResult.then === 'function') {
      syncResult.then((stored) => finishWithLocalConfig(stored)).catch(fallbackToLocal);
    }
    if (!chrome.storage.sync?.get) fallbackToLocal();
  } catch {
    fallbackToLocal();
  }
}

async function saveStoredConfig(nextConfig) {
  // A successful save must be durable on this device, regardless of sync.
  await storageSet(chrome.storage.local, nextConfig);
  const syncConfig = { ...nextConfig };
  for (const key of ['aria2Trackers', 'aria2TrackersUpdatedAt']) {
    if (!Object.prototype.hasOwnProperty.call(syncConfig, key)) continue;
    delete syncConfig[key];
  }
  try {
    if (Object.keys(syncConfig).length) await storageSet(chrome.storage.sync, syncConfig);
    return 'sync';
  } catch {
    return 'local';
  }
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
  };
  delete normalized.mediaSniffing;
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
  // Tie overrides to their text so text-only writes from older clients
  // cannot leave an unrelated set of overrides active after restart.
  for (const [listKey, overrideKey] of SYNCED_RULE_LISTS) {
    if (Object.hasOwn(storedConfig, listKey) && storedConfig[overrideKey]) {
      storedConfig[overrideKey] = { ...storedConfig[overrideKey], savedText: storedConfig[listKey] };
    }
  }
  await saveStoredConfig(storedConfig);
  const previousConfig = config;
  config = normalizeConfig({ ...config, ...nextConfig });
  applyLocaleFromConfig(config);
  if (previousConfig.downloaderType !== config.downloaderType) uiAlert = null;
  if (previousConfig.downloaderType !== config.downloaderType || previousConfig.language !== config.language) {
    refreshContextMenus();
  }
  if (
    previousAutoCapture !== config.autoCapture ||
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
    const title = t('sendToDownloader', [label], `使用 ${label} 下载`);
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

async function openTaskSurface(targetWindowId) {
  if (taskSurfaceOpenPromise) {
    console.info('[Downlink][popup] reuse pending popup open request');
    return taskSurfaceOpenPromise;
  }

  taskSurfaceOpenPromise = (async () => {
    try {
      lastTaskSurfaceOpenError = '';
      console.info('[Downlink][popup] opening extension popup');
      if (isFirefoxRuntime && typeof targetWindowId === 'number') {
        await chrome.action.openPopup({ windowId: targetWindowId });
      } else {
        await chrome.action.openPopup();
      }
      console.info('[Downlink][popup] extension popup opened');
      return true;
    } catch (error) {
      lastTaskSurfaceOpenError = error?.message || String(error);
      console.warn('[Downlink][popup] failed to open extension popup', {
        error: lastTaskSurfaceOpenError,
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

function clearFirefoxPopupRetry() {
  if (firefoxPopupRetryTimer) clearTimeout(firefoxPopupRetryTimer);
  firefoxPopupRetryTimer = null;
  firefoxPopupRetryAttempts = 0;
}

function scheduleFirefoxPopupRetry(taskInfo = {}) {
  if (!isFirefoxRuntime || firefoxPopupRetryTimer || !taskInfo.key) return;
  const delayMs = FIREFOX_PANEL_RETRY_DELAYS_MS[firefoxPopupRetryAttempts];
  if (!delayMs) {
    console.warn('[Downlink][popup] Firefox panel-open retries exhausted; pending task remains queued', {
      key: taskInfo.key,
    });
    return;
  }

  firefoxPopupRetryAttempts += 1;
  console.info('[Downlink][popup] retrying Firefox action popup while another panel is open', {
    key: taskInfo.key,
    attempt: firefoxPopupRetryAttempts,
    delayMs,
  });
  firefoxPopupRetryTimer = setTimeout(() => {
    firefoxPopupRetryTimer = null;
    if (!pendingDownloads[taskInfo.key]) {
      pendingTaskPopupRequests.delete(taskInfo.key);
      if (!pendingTaskPopupRequests.size) clearFirefoxPopupRetry();
      return;
    }
    openTaskSurfaceForTask(taskInfo).catch((error) => {
      console.warn('[Downlink][popup] Firefox action popup retry failed', error?.message || String(error));
    });
  }, delayMs);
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

function getLastFocusedNormalWindow() {
  if (!chrome.windows?.getLastFocused) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (windowInfo) => {
      if (settled) return;
      settled = true;
      resolve(windowInfo || null);
    };
    try {
      const result = chrome.windows.getLastFocused({ windowTypes: ['normal'] }, finish);
      result?.then?.(finish).catch?.(() => finish(null));
    } catch {
      finish(null);
    }
  });
}

async function focusPopupTarget({ tabId, windowId } = {}) {
  const tab = await getTab(tabId);
  let targetWindowId = typeof windowId === 'number' ? windowId : tab?.windowId;
  if (typeof targetWindowId !== 'number' && isFirefoxRuntime) {
    const lastFocusedWindow = await getLastFocusedNormalWindow();
    targetWindowId = lastFocusedWindow?.id;
    if (typeof targetWindowId === 'number') {
      console.info('[Downlink][popup] using Firefox last focused normal window', { windowId: targetWindowId });
    }
  }
  try {
    if (typeof targetWindowId === 'number' && chrome.windows?.update) {
      await chrome.windows.update(targetWindowId, { focused: true });
      console.info('[Downlink][popup] focused target browser window', { windowId: targetWindowId });
    }
  } catch (error) {
    console.warn('[Downlink][popup] failed to focus target browser window', {
      windowId: targetWindowId,
      error: error?.message || String(error),
    });
  }
  try {
    if (typeof tab?.id === 'number') await chrome.tabs?.update?.(tab.id, { active: true });
  } catch {}
  return targetWindowId;
}

async function openTaskSurfaceForTask(taskInfo = {}) {
  if (taskOpenForTaskPromise) {
    console.info('[Downlink][popup] reuse pending task surface request');
    return taskOpenForTaskPromise;
  }

  console.info('[Downlink][popup] popup requested for task', {
    url: taskInfo.url || '',
    filename: taskInfo.filename || '',
    captureSource: taskInfo.captureSource || '',
    captureReason: taskInfo.captureReason || '',
    sourceTabId: taskInfo.sourceTabId,
    sourceWindowId: taskInfo.sourceWindowId,
    downloaderType: config.downloaderType,
  });
  taskOpenForTaskPromise = (async () => {
    const targetWindowId = await focusPopupTarget({
      tabId: taskInfo.sourceTabId,
      windowId: taskInfo.sourceWindowId,
    });

    if (await openTaskSurface(targetWindowId)) {
      pendingTaskPopupRequests.clear();
      clearFirefoxPopupRetry();
      return true;
    }
    if (taskInfo.key) pendingTaskPopupRequests.set(taskInfo.key, taskInfo);
    if (isFirefoxRuntime && /another panel is open/i.test(lastTaskSurfaceOpenError)) {
      scheduleFirefoxPopupRetry(taskInfo);
    } else {
      console.warn('[Downlink][popup] extension popup unavailable; will retry on the next browser focus or tab activation');
    }
    return false;
  })();

  try {
    return await taskOpenForTaskPromise;
  } finally {
    taskOpenForTaskPromise = null;
  }
}

function retryPendingTaskPopupOnBrowserEvent() {
  if (taskOpenForTaskPromise) return;
  for (const [key, taskInfo] of pendingTaskPopupRequests) {
    if (!pendingDownloads[key]) pendingTaskPopupRequests.delete(key);
  }
  const taskInfo = pendingTaskPopupRequests.values().next().value;
  if (!taskInfo) return;
  // Let the current focus/navigation event finish before trying to open the
  // action popup. The retry is driven by browser state changes, not a timeout.
  setTimeout(() => {
    if (taskOpenForTaskPromise) return;
    openTaskSurfaceForTask(taskInfo).catch((error) => {
      console.warn('[Downlink][popup] deferred action popup retry failed', error?.message || String(error));
    });
  }, 0);
}

async function closeFirefoxInterceptedDownloadTab(taskInfo = {}, reason = '') {
  if (!isFirefoxRuntime || typeof taskInfo.downloadTabId !== 'number' || taskInfo.downloadTabId < 0) return false;
  if (typeof taskInfo.sourceTabId === 'number') return false;

  const tab = await getTab(taskInfo.downloadTabId);
  if (typeof tab?.openerTabId !== 'number' || tab.openerTabId < 0) {
    console.info('[Downlink][firefox-tab] keep intercepted download tab because opener is unknown', {
      tabId: taskInfo.downloadTabId,
      url: taskInfo.url || '',
      reason,
    });
    return false;
  }

  try {
    console.info('[Downlink][firefox-tab] closing intercepted download tab', {
      tabId: taskInfo.downloadTabId,
      openerTabId: tab.openerTabId,
      url: taskInfo.url || '',
      reason,
    });
    await chrome.tabs?.remove?.(taskInfo.downloadTabId);
    return true;
  } catch (error) {
    console.warn('[Downlink][firefox-tab] failed to close intercepted download tab', {
      tabId: taskInfo.downloadTabId,
      error: error?.message || String(error),
      reason,
    });
    return false;
  }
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
  if (openSurface) await openTaskSurfaceForTask({ ...taskInfo, key });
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

function getSmallDownloadThresholdBytes(cfg = config) {
  const raw = Number(cfg.smallDownloadThresholdBytes);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CONFIG.smallDownloadThresholdBytes;
}

function shouldSkipSmallDownloadSize(totalBytes, cfg = config) {
  if (!cfg.skipSmallDownloads) return false;
  const size = Number(totalBytes);
  if (!Number.isFinite(size) || size <= 0) return false;
  return size < getSmallDownloadThresholdBytes(cfg);
}

function firstKnownSize(...values) {
  for (const value of values) {
    const size = Number(value);
    if (Number.isFinite(size) && size > 0) return size;
  }
  return 0;
}

function shouldDeferBrowserDownloadCaptureForFilename(item = {}, filenames = {}) {
  if (isFirefoxRuntime || typeof item.id !== 'number') return false;
  if (item.filename) return false;
  if (filenames.headerPreferredFilename || filenames.markedPreferredFilename || filenames.browserFilename) return false;
  return Boolean(chrome.downloads.onDeterminingFilename?.addListener);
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
  if (shouldSkipSmallDownloadSize(firstKnownSize(item.totalBytes, marked?.size, cachedResponse.totalBytes), config)) {
    if (marked) {
      markedUrls.delete(url);
      markedUrls.delete(item.url);
    }
    return false;
  }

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
  retainOnFailure = true,
} = {}) {
  while (settingsSaved) await settingsSaved;
  if (shouldConfirmBeforeSend()) {
    const key = await enqueuePendingDownload(taskInfo, { openSurface: openPendingSurface });
    return { ok: true, pending: true, key };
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

function isDownlinkPageUrl(url) {
  const root = chrome.runtime.getURL('');
  return typeof url === 'string' && (url === root.slice(0, -1) || url.startsWith(root));
}

function isDownlinkPageResource(details) {
  return details.type !== 'main_frame' &&
    [details.initiator, details.documentUrl, details.originUrl].some(isDownlinkPageUrl);
}

function isMediaPanelDownload(item) {
  const fromPanel = isDownlinkPageUrl(item.referrer);
  return [item.finalUrl, item.url].some((url) =>
    mediaPanelAttachmentResponses.get(url)?.expiresAt > Date.now() ||
    (fromPanel && mediaManager.getActivePreviewRequestInfo(url))
  );
}

function shouldSendFromResponseHeaders(details = {}, classification = {}, redirectIntent = null, sourceFilename = '') {
  if (redirectIntent) {
    return Boolean(classification.shouldCapture && (classification.byDisposition || classification.byExt || classification.byMime));
  }
  // Firefox opens its native downloads panel as soon as the browser download is created.
  // An explicit attachment must be cancelled here, even if its suffix is not configured.
  if (isFirefoxRuntime && classification.byDisposition && isUserDownloadLikeResponse(details)) {
    return Boolean(classification.shouldCapture);
  }
  if (isFirefoxRuntime && sourceFilename) {
    return Boolean(
      classification.shouldCapture &&
      (classification.byExt || classification.byMime) &&
      isUserDownloadLikeResponse(details)
    );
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

function isInvalidDownloadIdError(error) {
  return /\bInvalid downloadId\b/i.test(error?.message || String(error || ''));
}

function eraseBrowserDownloadItem(downloadId, reason = '') {
  console.info('[Downlink][browser-download] erase browser download record', {
    id: downloadId,
    reason,
  });
  chrome.downloads.erase({ id: downloadId }, () => {
    const ignoredError = chrome.runtime.lastError;
    if (ignoredError) {
      console.warn('[Downlink][browser-download] erase browser download record failed', {
        id: downloadId,
        reason,
        error: ignoredError.message || String(ignoredError),
      });
    }
  });
}

function cancelBrowserDownloadItem(item = {}, reason = 'captured-download') {
  if (typeof item.id !== 'number') return Promise.resolve({ cancelled: false, reason: 'missing-id' });
  const summary = describeBrowserDownloadItem(item);
  console.info('[Downlink][browser-download] cancel browser download requested', {
    ...summary,
    reason,
  });

  return new Promise((resolve) => {
    if (!isDownloadInProgress(item)) {
      console.info('[Downlink][browser-download] browser download already stopped before cancel', {
        ...summary,
        reason,
      });
      eraseBrowserDownloadItem(item.id, `${reason}:not-in-progress`);
      resolve({ cancelled: false, reason: 'not-in-progress' });
      return;
    }

    const cancel = () => {
      console.info('[Downlink][browser-download] calling chrome.downloads.cancel', {
        id: item.id,
        reason,
      });
      chrome.downloads.cancel(item.id, () => {
        const ignoredError = chrome.runtime.lastError;
        if (ignoredError) {
          console.warn('[Downlink][browser-download] chrome.downloads.cancel failed', {
            id: item.id,
            reason,
            error: ignoredError.message || String(ignoredError),
          });
        } else {
          console.info('[Downlink][browser-download] chrome.downloads.cancel completed', {
            id: item.id,
            reason,
          });
        }
        // The record is already gone when Chromium reports Invalid
        // downloadId. Calling erase with the same id creates another
        // runtime.lastError and can surface as an unchecked console error.
        if (!isInvalidDownloadIdError(ignoredError)) {
          eraseBrowserDownloadItem(item.id, reason);
        }
        resolve({ cancelled: !ignoredError, error: ignoredError?.message || '' });
      });
    };

    if (!chrome.downloads.search) {
      console.info('[Downlink][browser-download] chrome.downloads.search unavailable, cancel directly', {
        id: item.id,
        reason,
      });
      cancel();
      return;
    }

    chrome.downloads.search({ id: item.id }, (items = []) => {
      const searchError = chrome.runtime.lastError;
      if (searchError) {
        console.warn('[Downlink][browser-download] chrome.downloads.search failed before cancel', {
          id: item.id,
          reason,
          error: searchError.message || String(searchError),
        });
        cancel();
        return;
      }
      const current = items?.[0];
      if (!current || !isDownloadInProgress(current)) {
        console.info('[Downlink][browser-download] browser download missing or not active when rechecked', {
          ...describeBrowserDownloadItem(current || item),
          found: Boolean(current),
          reason,
        });
        // A missing search result means there is nothing left to erase.
        // Completed/interrupted records still exist and should be removed.
        if (current) eraseBrowserDownloadItem(item.id, `${reason}:not-active-on-recheck`);
        resolve({ cancelled: false, reason: 'not-active-on-recheck' });
        return;
      }
      cancel();
    });
  });
}

function isRestoredBrowserDownloadItem(item = {}) {
  if (!item.startTime) return false;
  const startTime = Date.parse(item.startTime);
  if (!Number.isFinite(startTime)) return false;
  return startTime < backgroundSessionStartedAt - RESTORED_DOWNLOAD_GRACE_MS;
}

const SYNCED_RULE_LISTS = [
  ['captureExtensions', 'captureExtensionOverrides'],
  ['mediaSniffingBlacklist', 'mediaSniffingBlacklistOverrides'],
  ['downloadInterceptionBlacklist', 'downloadInterceptionBlacklistOverrides'],
];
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

let syncConfigChangesQueue = Promise.resolve();
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName && !['sync', 'local'].includes(areaName)) return;
  if (areaName === 'sync') {
    const values = {};
    for (const [key, change] of Object.entries(changes)) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, key)) continue;
      if (['aria2Trackers', 'aria2TrackersUpdatedAt'].includes(key)) continue;
      values[key] = change.newValue === undefined ? DEFAULT_CONFIG[key] : change.newValue;
    }
    for (const [listKey, overrideKey] of SYNCED_RULE_LISTS) {
      if (Object.hasOwn(values, listKey) && !Object.hasOwn(values, overrideKey)) {
        values[overrideKey] = null;
      }
    }
    if (!Object.keys(values).length) return;
    // Commit incoming sync updates to the same store used on restart.
    // The resulting local onChanged event applies the durable values.
    syncConfigChangesQueue = syncConfigChangesQueue.then(() => storageSet(chrome.storage.local, values))
      .catch((error) => console.warn('[Downlink] failed to persist synced settings', error));
    return syncConfigChangesQueue;
  }
  const previousMediaSniffingEnabled = isMediaSniffingEnabled(config);
  const previousAutoCapture = config.autoCapture;
  for (const key in changes) config[key] = changes[key].newValue;
  config = normalizeConfig(config);
  applyLocaleFromConfig(config);
  if (changes.downloaderType && changes.downloaderType.oldValue !== changes.downloaderType.newValue) uiAlert = null;
  if (changes.language || changes.downloaderType) refreshContextMenus();
  const autoCaptureChanged = changes.autoCapture && previousAutoCapture !== config.autoCapture;
  const mediaSniffingEnabledChanged = previousMediaSniffingEnabled !== isMediaSniffingEnabled(config);
  if (autoCaptureChanged || mediaSniffingEnabledChanged || changes.downloaderType || changes.mediaSniffingBlacklist || changes.mediaSniffingBlacklistOverrides || changes.mediaSniffing) {
    syncMediaSniffingStateForActiveTabs().then(() => {
      broadcastUpdate();
    }).catch(() => {});
  } else if (changes.aria2Profiles || changes.aria2ActiveProfileId || changes.aria2Rpc || changes.aria2Secret || changes.aria2CustomSaveEnabled || changes.aria2SaveLocations) {
    broadcastUpdate();
  }
});

function notify(title, message) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon48.png',
    title,
    message,
  });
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
const ARIA2_REMOVE_METHODS = new Set(['remove', 'forceRemove', 'removeDownloadResult']);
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

function mediaResourceToDownloadTrack(media) {
  return {
    url: media.resourceUrl,
    filename: media.filename || '',
    headers: media.headers || {},
    referrer: media.referrer || media.headers?.referer || media.pageUrl || '',
    downloadPage: media.pageUrl || media.referrer || '',
    pageTitle: media.pageTitle || '',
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

async function sendTask(
  taskInfo,
  extraOpts = {},
  { openPopupOnFailure = false, shouldReportFailure = () => true } = {},
  providerContext = {},
) {
  const provider = config.downloaderType;
  const result = await sendTaskToDownloader(taskInfo, extraOpts, providerContext);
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
    if (openPopupOnFailure) await openTaskSurfaceForTask(taskInfo);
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
    // Chromium reports that normal race as a rejected Promise, not a sync throw.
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
      chrome.action.setBadgeText({ text: isCaptureDisabled ? '✕' : (badgeCount > 0 ? String(Math.min(badgeCount, 99)) : ''), tabId }),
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
      chrome.tabs.sendMessage(media.tabId, {
        type: 'PROBE_MEDIA_METADATA_IN_PAGE',
        resourceUrl: media.resourceUrl,
        kind: media.kind,
        streamProtocol: media.streamProtocol,
      }, (result) => {
        if (chrome.runtime.lastError) {
          finish(null);
          return;
        }
        finish(result);
      });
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

const isFirefoxRuntime = Boolean(chrome.runtime.getBrowserInfo || globalThis.browser?.runtime?.getBrowserInfo);
const requestHeaderExtraInfoSpec = isFirefoxRuntime
  ? ['requestHeaders']
  : ['requestHeaders', 'extraHeaders'];
const responseHeaderExtraInfoSpec = isFirefoxRuntime
  ? ['responseHeaders', 'blocking']
  : ['responseHeaders', 'extraHeaders'];

chrome.webRequest.onSendHeaders.addListener(
  async (details) => {
    await configReady;
    if (!config.autoCapture || isDownlinkPageResource(details)) return;
    const headers = {};
    for (const header of details.requestHeaders || []) headers[header.name.toLowerCase()] = header.value;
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
  },
  { urls: ['<all_urls>'] },
  requestHeaderExtraInfoSpec
);

chrome.webRequest.onHeadersReceived.addListener(
  async (details) => {
    await configReady;
    if (!config.autoCapture) return;

    const contentDisposition = getResponseHeaderValue(details.responseHeaders, 'content-disposition');
    if (isDownlinkPageResource(details)) {
      // downloads events can omit the initiator or report a rewritten Referer.
      if (/^\s*attachment\b/i.test(contentDisposition)) {
        cleanExpired(mediaPanelAttachmentResponses);
        mediaPanelAttachmentResponses.set(details.url, { expiresAt: Date.now() + 5000 });
      }
      return;
    }
    if (details.type === 'main_frame' || getDownloadClickIntent(details.url)) {
      mediaPanelAttachmentResponses.delete(details.url);
    }
    const contentType = getResponseHeaderValue(details.responseHeaders, 'content-type');
    const redirectUrl = resolveRedirectUrl(details.url, getResponseHeaderValue(details.responseHeaders, 'location'));
    const totalBytes = parseResponseSize(details.responseHeaders);
    const requestMeta = requestHeadersCache.get(details.url) || {};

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
      filename: redirectIntent?.sourceFilename || requestMeta.sourceFilename || '',
      mime: contentType,
      contentDisposition,
      source: 'headers',
    });
    if (!classification.shouldCapture) return;
    // Firefox can block the response here. Only wait for download candidates.
    while (settingsSaved) await settingsSaved;
    if (!config.autoCapture) return;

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

    if (!shouldSendFromResponseHeaders(
      details,
      classification,
      redirectIntent,
      redirectIntent?.sourceFilename || requestMeta.sourceFilename || '',
    )) return;
    if (shouldSkipSmallDownloadSize(totalBytes, config)) return;

    const captureResponse = () => {
      const existingClaim = getResponseCaptureClaim(details.url);
      if (existingClaim) return undefined;

      const fluxdown = config.downloaderType === 'fluxdown';
      const finalMethod = details.method || requestMeta.method || redirectIntent?.method || 'GET';
      if (fluxdown && finalMethod.toUpperCase() !== 'GET') return undefined;
      const reqHeaders = requestMeta.headers || (fluxdown ? {} : redirectIntent?.headers) || {};
      const key = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const responseSourceFilename = redirectIntent?.sourceFilename || requestMeta.sourceFilename;
      const responseUrlFilename = filenameFromUrl(details.url);
      const responsePrimaryFilename = classification.filename || preferredUrlFilename(responseUrlFilename) || responseUrlFilename || '';
      const taskInfo = {
        key,
        url: details.url,
        filename: resolveCapturedFilename(responsePrimaryFilename, {
          sourceFilename: responseSourceFilename,
          mime: classification.mime,
          candidates: [classification.filename, responseUrlFilename],
        }),
        size: totalBytes,
        mime: classification.mime,
        contentDisposition,
        captureSource: redirectIntent ? 'redirect' : classification.source,
        captureReason: classification.reason,
        headers: reqHeaders,
        method: fluxdown ? finalMethod : redirectIntent?.method || requestMeta.method || 'GET',
        origin: reqHeaders.origin || deriveOrigin(details.url, reqHeaders.referer || redirectIntent?.sourceUrl || ''),
        referrer: reqHeaders.referer || redirectIntent?.sourceUrl || '',
        downloadTabId: typeof redirectIntent?.tabId === 'number' ? redirectIntent.tabId : details.tabId,
        sourceTabId: typeof redirectIntent?.sourceTabId === 'number' ? redirectIntent.sourceTabId : requestMeta.sourceTabId,
        sourceWindowId: typeof redirectIntent?.sourceWindowId === 'number' ? redirectIntent.sourceWindowId : requestMeta.sourceWindowId,
        sourceFilename: responseSourceFilename,
        sourcePageUrl: redirectIntent?.sourcePageUrl || requestMeta.sourcePageUrl || details.initiator || reqHeaders.referer || '',
        addedAt: Date.now(),
      };

      const deferPendingSurfaceUntilBrowserCancel =
        !isFirefoxRuntime &&
        shouldConfirmBeforeSend() &&
        typeof taskInfo.sourceTabId !== 'number';
      const deferPendingSurfaceUntilFirefoxTabRecovery =
        isFirefoxRuntime &&
        shouldConfirmBeforeSend();
      const deferPendingSurface = deferPendingSurfaceUntilBrowserCancel || deferPendingSurfaceUntilFirefoxTabRecovery;
      const claimState = { discarded: false, taskInfo };
      const browserCancelGate = createResponseCaptureGate(!isFirefoxRuntime && !shouldConfirmBeforeSend());
      const claimPromise = (async () => {
        await browserCancelGate.promise;
        const result = await queueOrSendCapturedDownload(taskInfo, {
          openPopupOnFailure: true,
          openPendingSurface: !deferPendingSurface,
          shouldReportFailure: () => !claimState.discarded,
        });
        return { handled: Boolean(result?.ok), result };
      })().catch((error) => ({ handled: false, result: { ok: false, error: error?.message || String(error) } }));
      const claimOptions = { cancelBrowserDownloadImmediately: true, claimState, browserCancelGate };
      rememberResponseCaptureClaim(details.url, claimPromise, claimOptions);
      if (redirectIntent) {
        rememberResponseCaptureClaim(redirectIntent.sourceUrl, claimPromise, claimOptions);
        if (redirectIntent.redirectUrl && redirectIntent.redirectUrl !== details.url) rememberResponseCaptureClaim(redirectIntent.redirectUrl, claimPromise, claimOptions);
        deleteRedirectIntent(details.url, redirectIntent.sourceUrl, redirectIntent.redirectUrl);
      }
      if (isFirefoxRuntime) {
        claimPromise.then(async (claimResult) => {
          await closeFirefoxInterceptedDownloadTab(taskInfo, 'response-headers-cancel');
          const key = claimResult?.result?.key;
          if (
            deferPendingSurfaceUntilFirefoxTabRecovery &&
            claimResult?.result?.pending &&
            key &&
            pendingDownloads[key]
          ) {
            console.info('[Downlink][popup] opening pending surface after Firefox download-tab recovery', {
              key,
              downloadTabId: taskInfo.downloadTabId,
            });
            await openTaskSurfaceForTask({ ...taskInfo, key });
          }
        });
      }
      return isFirefoxRuntime ? { cancel: true } : undefined;
    };

    return captureResponse();
  },
  { urls: ['<all_urls>'] },
  responseHeaderExtraInfoSpec
);

chrome.webRequest.onHeadersReceived.addListener(
  async (details) => {
    await configReady;
    if (!isMediaSniffingEnabled(config)) return;
    const tabSnapshot = await getTabSnapshot(details.tabId);
    if (!isMediaSniffingEnabled(config)) return;
    if (isMediaSniffingBlockedForUrl(tabSnapshot.url || details.initiator || '', config)) {
      mediaBlacklistBlockedTabs.add(details.tabId);
      return;
    }
    mediaBlacklistBlockedTabs.delete(details.tabId);
    if (shared.getYouTubePage(tabSnapshot.url || details.initiator)) return;
    return mediaManager.handleMediaResponse(details, tabSnapshot);
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

if (!isFirefoxRuntime && chrome.downloads.onDeterminingFilename?.addListener) {
  chrome.downloads.onDeterminingFilename.addListener(async (item, suggest) => {
    let didSuggest = false;
    const safeSuggest = () => {
      if (didSuggest) return;
      didSuggest = true;
      suggest?.();
    };

    if (!config.autoCapture || !isDownloadInProgress(item) || isMediaPanelDownload(item)) {
      safeSuggest();
      return;
    }

    const url = item.finalUrl || item.url;
    const pendingBrowserCapture = pendingBrowserDownloadCaptures.get(item.id);
    if (isDownloadInterceptionBlockedForSource(item.referrer, pendingBrowserCapture?.sourcePageUrl)) {
      safeSuggest();
      return;
    }
    const marked = markedUrls.get(url) || markedUrls.get(item.url);

    const responseClaim = getResponseCaptureClaim(url, item.url, item.finalUrl);
    if (responseClaim) {
      if (responseClaim.cancelBrowserDownloadImmediately) {
        responseClaim.browserDownloadCancelled = true;
        if (responseClaim.claimState) responseClaim.claimState.browserDownloadCancelled = true;
        await cancelBrowserDownloadItem(item, 'response-claim:onDeterminingFilename:immediate');
        releaseResponseCaptureClaimAfterBrowserCancel(responseClaim);
        openPendingSurfaceForResponseClaim(responseClaim, 'response-claim:onDeterminingFilename:immediate');
        markedUrls.delete(url);
        markedUrls.delete(item.url);
        return;
      }
      safeSuggest();
      responseClaim.promise.then(() => {
        cancelBrowserDownloadItem(item, 'response-claim:onDeterminingFilename:after-claim');
      });
      markedUrls.delete(url);
      markedUrls.delete(item.url);
      return;
    }

    if (pendingBrowserCapture) {
      try {
        const captured = await captureBrowserDownloadItem(item, 'browser-download:onDeterminingFilename:capture');
        if (!captured) safeSuggest();
      } catch (error) {
        console.warn('[Downlink][browser-download] deferred filename capture failed', {
          ...describeBrowserDownloadItem(item),
          error: error?.message || String(error),
        });
        safeSuggest();
      }
      return;
    }

    safeSuggest();
  });
}

chrome.downloads.onCreated.addListener(async (item) => {
  await configReady;
  while (settingsSaved) await settingsSaved;
  if (!config.autoCapture || !isDownloadInProgress(item) || isMediaPanelDownload(item)) return;
  if (isRestoredBrowserDownloadItem(item)) return;

  const url = item.finalUrl || item.url;
  if (isDownloadInterceptionBlockedForSource(item.referrer)) return;
  const marked = markedUrls.get(url) || markedUrls.get(item.url);

  const responseClaim = getResponseCaptureClaim(url, item.url, item.finalUrl);
  if (responseClaim) {
    deleteResponseCaptureClaim(url, item.url, item.finalUrl);
    if (responseClaim.browserDownloadCancelled || responseClaim.claimState?.browserDownloadCancelled) {
      console.info('[Downlink][browser-download] skip duplicate cancel for already cancelled response claim', {
        ...describeBrowserDownloadItem(item),
        reason: 'response-claim:onCreated',
      });
    } else {
      responseClaim.browserDownloadCancelled = true;
      if (responseClaim.claimState) responseClaim.claimState.browserDownloadCancelled = true;
      await cancelBrowserDownloadItem(item, 'response-claim:onCreated');
      releaseResponseCaptureClaimAfterBrowserCancel(responseClaim);
      // Firefox already blocks the response in webRequest. Its downloads
      // event can still race with that response path, so let the Firefox
      // recovery continuation open the extension action popup after the
      // intercepted tab has been handled. Chromium opens from this cancel
      // completion path instead.
      if (!isFirefoxRuntime) {
        await openPendingSurfaceForResponseClaim(responseClaim, 'response-claim:onCreated');
      }
    }
    markedUrls.delete(url);
    markedUrls.delete(item.url);
    return;
  }

  await captureBrowserDownloadItem(item, 'browser-download:onCreated:capture', { allowFilenameDefer: true });
});

// A popup can submit or close immediately after changing the downloader.
// Re-check after each wait: another switch can be queued during the write.
let settingsSaved = null;
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (String(msg?.type || '').startsWith('MOTRIX_')) return;
  (async () => {
    await configReady;

    if (['GET_STATE', 'ADD_URL', 'CONFIRM_DOWNLOAD', 'ADD_MEDIA_TASK',
      'ADD_MOTRIX_MEDIA_MERGE', 'ADD_FLUXDOWN_MEDIA_MERGE', 'ADD_RAYBURST_MEDIA_COLLECTION'].includes(msg.type)) {
      while (settingsSaved) await settingsSaved;
      if (!msg.youTubePage && msg.downloaderType && msg.downloaderType !== config.downloaderType) {
        sendResponse({ ok: false, actionable: true, error: t('downloaderChanged', undefined, '下载器设置不一致，请重新选择后再发送。') });
        return;
      }
    }
    switch (msg.type) {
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
      case 'CONFIRM_DOWNLOAD': {
        const info = pendingDownloads[msg.key];
        if (!info) break;
        const result = await sendTask({ ...info, filename: msg.filename || info.filename }, msg.opts || {}, { openPopupOnFailure: false });
        if (result?.ok) {
          delete pendingDownloads[msg.key];
          pendingTaskPopupRequests.delete(msg.key);
          if (!pendingTaskPopupRequests.size) clearFirefoxPopupRetry();
        }
        sendResponse(result);
        broadcastUpdate();
        break;
      }
      case 'REJECT_DOWNLOAD':
        delete pendingDownloads[msg.key];
        pendingTaskPopupRequests.delete(msg.key);
        if (!pendingTaskPopupRequests.size) clearFirefoxPopupRetry();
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
      case 'ADD_MOTRIX_MEDIA_MERGE':
      case 'ADD_FLUXDOWN_MEDIA_MERGE':
      case 'ADD_RAYBURST_MEDIA_COLLECTION': {
        const mergeProviders = {
          ADD_MOTRIX_MEDIA_MERGE: ['motrix', 'motrixMergeOnly', '请选择 Motrix 后再提交合并任务。'],
          ADD_FLUXDOWN_MEDIA_MERGE: ['fluxdown', 'fluxdownMergeOnly', '请选择 FluxDown 后再提交合并任务。'],
          ADD_RAYBURST_MEDIA_COLLECTION: ['motrixnext', 'rayburstMergeOnly', '智能合并仅支持 Rayburst'],
        };
        const [provider, errorKey, fallback] = mergeProviders[msg.type];
        if (config.downloaderType !== provider) {
          sendResponse({ ok: false, unsupported: true, error: t(errorKey, undefined, fallback) });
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
        if (provider !== 'motrixnext') {
          const audio = tracks.find((track) => track.type === 'audio')?.media;
          if (tracks.length !== 2 || !video || !audio || video.tabId !== audio.tabId
            || video.resourceUrl === audio.resourceUrl) {
            sendResponse({ ok: false, error: t('rayburstMergeSelectionHint', undefined, '请选择一条视频和一条音频') });
            break;
          }
          const videoTrack = { ...mediaResourceToDownloadTrack(video), taskOrigin: 'media-sniffing' };
          const audioTrack = { ...mediaResourceToDownloadTrack(audio), taskOrigin: 'media-sniffing' };
          if (provider === 'fluxdown') {
            sendResponse(await sendTask({ ...videoTrack, filename, audioTrack }));
            break;
          }
          const container = msg.format === 'mkv' ? 'mkv' : 'mp4';
          const basename = String(filename).trim().replace(/\.(mp4|mkv|webm|mov|m4v|m4s|avi|flv|ts)$/i, '');
          sendResponse(await sendTask({
            ...videoTrack,
            filename: `${(basename || 'video').slice(0, 195)}.${container}`,
            mux: { video: videoTrack, audio: audioTrack, container },
          }));
          break;
        }
        sendResponse(await sendRayburstCollection(
          tracks.map(({ media, type }) => ({ ...mediaResourceToDownloadTrack(media), rayburstTrackType: type })),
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
          variantUrls: Array.isArray(msg.variantUrls)
            ? msg.variantUrls.filter((url) => /^https?:\/\//i.test(String(url || ''))).slice(0, 50)
            : undefined,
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
      case 'RESUME_TASK': {
        const paused = msg.type === 'PAUSE_TASK';
        const task = tasks[msg.gid];
        if (task?.provider === 'motrix') {
          const allowed = paused ? task.canPause === true : task.status === 'paused';
          if (!sender?.url?.startsWith(chrome.runtime.getURL('')) || !allowed) {
            sendResponse({ ok: false });
            break;
          }
          sendResponse(await globalThis.DownlinkMotrix.setPaused(task.gid, paused));
          break;
        }
        if (task?.provider === 'aria2' || !task?.provider) {
          await aria2Call(paused ? 'pause' : 'unpause', [msg.gid]).catch(() => {});
        }
        sendResponse({ ok: true });
        break;
      }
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
      case 'REVEAL_MOTRIX_TASK': {
        const task = typeof msg.gid === 'string' && Object.hasOwn(tasks, msg.gid) ? tasks[msg.gid] : null;
        if (!sender?.url?.startsWith(chrome.runtime.getURL('')) || task?.provider !== 'motrix' || task.status !== 'complete') {
          sendResponse({ ok: false, error: t('motrixRevealTaskUnavailable', undefined, '只能定位已完成的 Motrix 任务。') });
          break;
        }
        try {
          sendResponse(await globalThis.DownlinkMotrix.reveal(task.gid));
        } catch (error) {
          sendResponse({ ok: false, error: error?.message || t('motrixRevealFailed', undefined, '无法定位下载文件') });
        }
        break;
      }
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
            if (method === 'purgeDownloadResult') {
              try {
                const stopped = await aria2Call('tellStopped', [0, MAX_ARIA2_ORIGINAL_URI_RECORDS], msg.config);
                purgedGids = (Array.isArray(stopped) ? stopped : [])
                  .map((task) => task?.gid)
                  .filter(Boolean);
              } catch {}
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
  const reqHeaders = requestHeadersCache.get(url)?.headers || {};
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
  mediaManager.clearTabState(tabId);
  mediaManager.clearPreviewRule(tabId);
});

chrome.windows?.onFocusChanged?.addListener?.((windowId) => {
  if (windowId === chrome.windows?.WINDOW_ID_NONE) return;
  retryPendingTaskPopupOnBrowserEvent();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  retryPendingTaskPopupOnBrowserEvent();
  syncMediaSniffingStateForTab(tabId).then(() => broadcastUpdate()).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Player adapters reset their sessions on a new document, not on
  // history updates that reuse preloaded media in the same document.
  if (changeInfo.status === 'loading' && globalThis.MediaAdapters.forPage(changeInfo.url || tab?.url)?.createSession) {
    return syncMediaSniffingStateForTab(tabId, changeInfo.url || tab.url).then(() => broadcastUpdate()).catch(() => {});
  }
  if (changeInfo.status !== 'loading') {
    if (changeInfo.url) {
      return syncMediaSniffingStateForTab(tabId, changeInfo.url).then(() => broadcastUpdate()).catch(() => {});
    }
    return;
  }
  mediaManager.clearTabState(tabId);
  mediaBlacklistBlockedTabs.delete(tabId);
  syncMediaSniffingStateForTab(tabId, changeInfo.url).then(() => broadcastUpdate()).catch(() => {});
  mediaManager.clearPreviewRule(tabId);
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
  updateActionBadgeForTab,
  mediaManager,
};
