// popup-app.js — Downlink popup wiring and rendering

// Replaced by packaging / Xcode at build time; source loads remain unlabelled.
const POPUP_BUILD_COMMIT = '__DOWNLINK_BUILD_COMMIT__';

const popupSettings = globalThis.PopupSettings;
const popupAppI18n = globalThis.Localization || {};
const HEADER_STATUS_MIN_CHECKING_MS = 500;
const popupAppT = popupAppI18n.t || ((key, substitutions, fallback = key) => {
  if (fallback && substitutions !== undefined) {
    const values = Array.isArray(substitutions) ? substitutions : [substitutions];
    return String(fallback).replace(/\$(\d+)/g, (_, index) => String(values[Number(index) - 1] ?? ''));
  }
  return fallback || key;
});
const pendingFilenameDrafts = new Map();
const mediaFilenameDrafts = new Map();
const motrixTaskActionsInFlight = new Set();
const selectedRayburstMediaIds = new Set();
let rayburstMatchAnchorId = null;
let rayburstAutoCompanionId = null;
let currentTabTitle = '';
let currentTabUrl = '';
let rayburstTitleRequest = 0;
let rayburstMergeSubmitting = false;
const menuOriginalParents = new Map();
const MEDIA_HOVER_PREVIEW_DELAY_MS = 280;
const MEDIA_HOVER_PREVIEW_HIDE_DELAY_MS = 360;
const MEDIA_HOVER_PREVIEW_LOAD_TIMEOUT_MS = 30000;
const MEDIA_MESSAGE_TIMEOUT_MS = 2500;
const MEDIA_METADATA_LOAD_DELAY_MS = 100;
const mediaMetadataLoads = new Set();
const mediaMetadataBatchQueue = new Map();
let mediaMetadataBatchTimer = null;
let lastRenderedPendingKey = '';
let mediaHoverPreviewState = {
  itemId: '',
  timer: null,
  hideTimer: null,
  loadTimer: null,
  popover: null,
  mediaEl: null,
};

function closeAllSaveLocationMenus() {
  document.querySelectorAll('.pending-save-location-menu.open').forEach((m) => {
    m.classList.remove('open');
    m.style.removeProperty('--pending-save-location-menu-left');
    m.style.removeProperty('--pending-save-location-menu-top');
    m.style.removeProperty('--pending-save-location-menu-width');
    const originalParent = menuOriginalParents.get(m);
    if (originalParent && m.parentNode !== originalParent) {
      originalParent.appendChild(m);
    }
    menuOriginalParents.delete(m);
  });
}
document.addEventListener?.('click', () => closeAllSaveLocationMenus());

function clearMediaHoverPreviewTimers() {
  if (mediaHoverPreviewState.timer) clearTimeout(mediaHoverPreviewState.timer);
  if (mediaHoverPreviewState.hideTimer) clearTimeout(mediaHoverPreviewState.hideTimer);
  mediaHoverPreviewState.timer = null;
  mediaHoverPreviewState.hideTimer = null;
}

function closeMediaHoverPreview() {
  const { itemId, popover, mediaEl } = mediaHoverPreviewState;
  clearMediaHoverPreviewTimers();
  if (mediaHoverPreviewState.loadTimer) clearTimeout(mediaHoverPreviewState.loadTimer);
  try {
    mediaEl?.pause?.();
  } catch {}
  popover?.remove?.();
  if (itemId) chrome.runtime.sendMessage({ type: 'CLEAR_MEDIA_HOVER_PREVIEW', id: itemId }, () => {});
  mediaHoverPreviewState = {
    itemId: '',
    timer: null,
    hideTimer: null,
    loadTimer: null,
    popover: null,
    mediaEl: null,
  };
}

globalThis.addEventListener?.('pagehide', closeMediaHoverPreview);

function scheduleCloseMediaHoverPreview() {
  if (mediaHoverPreviewState.timer) {
    clearTimeout(mediaHoverPreviewState.timer);
    mediaHoverPreviewState.timer = null;
  }
  if (!mediaHoverPreviewState.popover) return;
  if (mediaHoverPreviewState.hideTimer) clearTimeout(mediaHoverPreviewState.hideTimer);
  mediaHoverPreviewState.hideTimer = setTimeout(closeMediaHoverPreview, MEDIA_HOVER_PREVIEW_HIDE_DELAY_MS);
}

function positionMediaHoverPreview(card, popover) {
  const rect = card?.getBoundingClientRect?.();
  if (!rect || !popover?.style) return;
  const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 420;
  const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 620;
  const previewWidth = Math.min(320, Math.max(260, viewportWidth - 20));
  const previewHeight = popover.offsetHeight || (card?.dataset?.mediaKind === 'audio' ? 112 : 236);
  const left = Math.max(10, Math.min(rect.left, viewportWidth - previewWidth - 10));
  const belowTop = rect.bottom + 8;
  const top = belowTop + previewHeight <= viewportHeight - 10
    ? belowTop
    : Math.max(10, rect.top - previewHeight - 8);
  popover.style.width = `${Math.round(previewWidth)}px`;
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function openMediaHoverPreview(item, card) {
  if (isSafariPopupRuntime() || isFlvMedia(item)) return;
  if (!item?.resourceUrl || !item?.id) return;
  if (mediaHoverPreviewState.itemId === item.id && mediaHoverPreviewState.popover) {
    clearMediaHoverPreviewTimers();
    return;
  }
  closeMediaHoverPreview();

  const popover = document.createElement('div');
  popover.className = `media-hover-preview media-hover-preview-${item.kind === 'audio' ? 'audio' : 'video'}`;
  popover.addEventListener('mouseenter', clearMediaHoverPreviewTimers);
  popover.addEventListener('mouseleave', scheduleCloseMediaHoverPreview);

  const header = document.createElement('div');
  header.className = 'media-hover-preview-title';
  header.textContent = getMediaDisplayFilename(item);
  popover.appendChild(header);

  const shell = document.createElement('div');
  shell.className = 'media-hover-preview-shell';
  const tagName = item.kind === 'audio' ? 'audio' : 'video';
  const mediaEl = document.createElement(tagName);
  mediaEl.controls = true;
  mediaEl.autoplay = true;
  mediaEl.preload = 'auto';
  if (tagName === 'video') {
    mediaEl.muted = false;
    mediaEl.playsInline = true;
  }
  const failPreview = () => {
    if (mediaHoverPreviewState.itemId !== item.id || mediaHoverPreviewState.mediaEl !== mediaEl) return;
    popover.classList.add('media-hover-preview-error');
    if (mediaHoverPreviewState.loadTimer) clearTimeout(mediaHoverPreviewState.loadTimer);
    mediaHoverPreviewState.loadTimer = setTimeout(closeMediaHoverPreview, 1200);
  };
  const markPreviewReady = () => {
    if (mediaHoverPreviewState.itemId !== item.id || mediaHoverPreviewState.mediaEl !== mediaEl) return;
    if (mediaHoverPreviewState.loadTimer) clearTimeout(mediaHoverPreviewState.loadTimer);
    mediaHoverPreviewState.loadTimer = null;
  };
  mediaEl.addEventListener('loadeddata', markPreviewReady, { once: true });
  mediaEl.addEventListener('error', failPreview, { once: true });
  shell.appendChild(mediaEl);
  popover.appendChild(shell);

  document.body.appendChild(popover);
  card.dataset.mediaKind = item.kind || 'media';
  positionMediaHoverPreview(card, popover);
  mediaHoverPreviewState = {
    itemId: item.id,
    timer: null,
    hideTimer: null,
    loadTimer: setTimeout(failPreview, MEDIA_HOVER_PREVIEW_LOAD_TIMEOUT_MS),
    popover,
    mediaEl,
  };

  chrome.runtime.sendMessage({ type: 'PREPARE_MEDIA_HOVER_PREVIEW', id: item.id }, (result) => {
    if (mediaHoverPreviewState.itemId !== item.id || mediaHoverPreviewState.mediaEl !== mediaEl) {
      chrome.runtime.sendMessage({ type: 'CLEAR_MEDIA_HOVER_PREVIEW', id: item.id }, () => {});
      return;
    }
    if (chrome.runtime.lastError || !result?.ok) {
      failPreview();
      return;
    }
    const startPlayback = (sourceUrl) => {
      if (mediaHoverPreviewState.itemId !== item.id || mediaHoverPreviewState.mediaEl !== mediaEl) {
        return;
      }
      mediaEl.src = sourceUrl;
      const playResult = mediaEl.play?.();
      playResult?.catch?.((error) => {
        if (error?.name !== 'AbortError') failPreview();
      });
    };
    startPlayback(item.resourceUrl);
  });
}

function scheduleMediaHoverPreview(item, card) {
  if (isSafariPopupRuntime() || isFlvMedia(item)) return;
  clearMediaHoverPreviewTimers();
  mediaHoverPreviewState.timer = setTimeout(() => {
    mediaHoverPreviewState.timer = null;
    openMediaHoverPreview(item, card);
  }, MEDIA_HOVER_PREVIEW_DELAY_MS);
}

function positionSaveLocationMenu(trigger, menu) {
  const triggerRect = trigger?.getBoundingClientRect?.();
  if (!triggerRect || !menu?.style?.setProperty) return;
  menu.style.setProperty('--pending-save-location-menu-left', `${Math.round(triggerRect.left)}px`);
  menu.style.setProperty('--pending-save-location-menu-top', `${Math.round(triggerRect.bottom + 4)}px`);
  menu.style.setProperty('--pending-save-location-menu-width', `${Math.round(triggerRect.width)}px`);
}

function getAria2SingleThreadOptions() {
  return {
    split: '1',
    'max-connection-per-server': '1',
    'min-split-size': '1024M',
  };
}

function getGopeedSingleThreadOptions() {
  return {
    gopeedSingleThread: true,
  };
}

function getSingleThreadOptions(cfg = currentConfig) {
  if (cfg.downloaderType === 'gopeed') return getGopeedSingleThreadOptions();
  return getAria2SingleThreadOptions();
}

function getPendingFilenameValue(item) {
  if (pendingFilenameDrafts.has(item.key)) return pendingFilenameDrafts.get(item.key);
  if (item.autoDetectFilename) return '';
  return decodeDisplayFilename(item.filename || item.url.split('?')[0].split('/').pop() || '');
}

function getMediaFilenameValue(item) {
  return mediaFilenameDrafts.has(item.id)
    ? mediaFilenameDrafts.get(item.id)
    : (item.filename || popupAppT('untitledMedia', undefined, '未命名媒体'));
}

function getMediaPageFilename(item) {
  if (item.trackBasename) return item.trackBasename + (item.kind === 'audio' ? ' - audio' : ' - video');
  const logic = globalThis.FilenameLogic;
  const title = logic?.sanitizeFilenamePart(bilibiliTrackTitle(item) || item.pageTitle || '');
  if (!title || logic.isLowQualityFilename(title)) return '';
  return title;
}

function getMediaDisplayFilename(item) {
  if (mediaFilenameDrafts.has(item.id)) return getMediaFilenameValue(item);
  return getMediaPageFilename(item) || getMediaFilenameValue(item);
}

function getMediaDownloadFilename(item) {
  if (mediaFilenameDrafts.has(item.id)) return getMediaFilenameValue(item);
  const title = getMediaPageFilename(item);
  if (!title) return getMediaFilenameValue(item);
  const logic = globalThis.FilenameLogic;
  if (item.trackBasename && item.kind === 'audio' && /^(audio|video)\/mp4$/i.test(item.mime)) return title + '.m4a';
  const ext = logic.extOf(item.filename || '') || logic.guessMediaExtension(item.resourceUrl, item.mime);
  return ext && !title.toLowerCase().endsWith(`.${ext}`) ? `${title}.${ext}` : title;
}

function createTextElement(tagName, className, text = '') {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function createSvgElement(viewBox, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (className) svg.setAttribute('class', className);
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  return svg;
}

function appendSvgPath(svg, d, attrs = {}) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  Object.entries(attrs).forEach(([key, value]) => path.setAttribute(key, value));
  svg.appendChild(path);
  return path;
}

function createTaskButton(label, action, { gid = '', danger = false } = {}) {
  const button = createTextElement('button', `task-btn${danger ? ' danger' : ''}`, label);
  button.dataset.action = action;
  if (gid) button.dataset.gid = gid;
  return button;
}

function createIconImage(src, className = '') {
  const img = document.createElement('img');
  img.src = src || '';
  img.alt = '';
  img.loading = 'lazy';
  if (className) img.className = className;
  return img;
}

function mediaEditIcon() {
  const svg = createSvgElement('0 0 16 16');
  appendSvgPath(svg, 'M10.9 2.4a1.6 1.6 0 0 1 2.3 2.3l-7.1 7.1-3 .7.7-3 7.1-7.1Z', {
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.4',
    'stroke-linejoin': 'round',
  });
  appendSvgPath(svg, 'M9.8 3.5l2.7 2.7', {
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
  });
  return svg;
}

function mediaFactIcon(name) {
  const svg = createSvgElement('0 0 16 16', 'media-fact-icon');
  if (name === 'size') {
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '2.5');
    rect.setAttribute('y', '3.5');
    rect.setAttribute('width', '11');
    rect.setAttribute('height', '9');
    rect.setAttribute('rx', '1.6');
    rect.setAttribute('fill', 'none');
    rect.setAttribute('stroke', 'currentColor');
    rect.setAttribute('stroke-width', '1.4');
    svg.appendChild(rect);
    appendSvgPath(svg, 'M4.75 10.25h6.5', { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round' });
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '5');
    circle.setAttribute('cy', '6.25');
    circle.setAttribute('r', '.75');
    circle.setAttribute('fill', 'currentColor');
    svg.appendChild(circle);
    return svg;
  }
  if (name === 'resolution') {
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '2.5');
    rect.setAttribute('y', '4');
    rect.setAttribute('width', '11');
    rect.setAttribute('height', '7.5');
    rect.setAttribute('rx', '1.5');
    rect.setAttribute('fill', 'none');
    rect.setAttribute('stroke', 'currentColor');
    rect.setAttribute('stroke-width', '1.4');
    svg.appendChild(rect);
    appendSvgPath(svg, 'M6.25 13.25h3.5', { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round' });
    return svg;
  }
  if (name === 'duration') {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '5.25');
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.4');
    svg.appendChild(circle);
    appendSvgPath(svg, 'M8 5.25V8l2 1.25', { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    return svg;
  }
  return document.createDocumentFragment();
}

function buildPendingConfirmRenderKey(pendingVals) {
  const saveLocations = currentConfig.aria2CustomSaveEnabled ? (currentConfig.aria2SaveLocations || []) : [];
  return pendingVals.map((item) => [
    item.key,
    item.url,
  ].join('\u0001')).join('\u0002')
    + `|${popupAppT('pendingDownload', undefined, '待确认下载')}`
    + `|${popupAppT('fileName', undefined, '文件名')}`
    + `|${popupAppT('aria2SingleThreadShort', undefined, '单线程下载')}`
    + `|${popupAppT('ignore', undefined, '忽略')}`
    + `|${getSendLabel(currentConfig)}`
    + `|${currentConfig.downloaderType || ''}`
    + `|${currentConfig.aria2CustomSaveEnabled ? '1' : '0'}`
    + `|${JSON.stringify(saveLocations)}`;
}

function createPendingCard(item, { filename, canForceSingleThread }) {
  const card = document.createElement('div');
  card.className = 'pending-card';

  const header = document.createElement('div');
  header.className = 'pending-head';
  const iconWrap = document.createElement('div');
  iconWrap.className = 'pending-icon';
  iconWrap.appendChild(createIconImage(getFileIcon({ name: filename, mime: item.mime, kind: item.kind })));
  const headerText = document.createElement('div');
  headerText.className = 'pending-heading';
  headerText.appendChild(createTextElement('div', 'pending-label', popupAppT('pendingDownload', undefined, '待确认下载')));
  const urlRow = document.createElement('div');
  urlRow.className = 'pending-url-row';
  const urlText = createTextElement('div', 'pending-url', item.url || '');
  urlText.title = item.url || '';
  urlRow.appendChild(urlText);
  headerText.appendChild(urlRow);
  header.appendChild(iconWrap);
  header.appendChild(headerText);
  card.appendChild(header);

  const filenameRow = document.createElement('div');
  filenameRow.className = 'pending-filename-row';
  const filenameLabel = createTextElement('label', '', popupAppT('fileName', undefined, '文件名'));
  const filenameInput = document.createElement('input');
  filenameInput.type = 'text';
  filenameInput.className = 'pending-fname';
  filenameInput.value = filename || '';
  filenameInput.autocomplete = 'off';
  filenameInput.spellcheck = false;
  filenameRow.appendChild(filenameLabel);
  filenameRow.appendChild(filenameInput);
  card.appendChild(filenameRow);

  const saveLocations = currentConfig.downloaderType === 'aria2' && currentConfig.aria2CustomSaveEnabled
    ? (currentConfig.aria2SaveLocations || []).filter((location) => location?.name && location?.path)
    : [];

  if (saveLocations.length || canForceSingleThread) {
    const optionsRow = document.createElement('div');
    optionsRow.className = 'pending-options-row';

    if (saveLocations.length) {
      const locationGroup = document.createElement('div');
      locationGroup.className = 'pending-options-group';
      const locationLabel = createTextElement('span', 'pending-save-location-label', popupAppT('saveLocation', undefined, '保存位置'));
      locationGroup.appendChild(locationLabel);

      const locationWrapper = document.createElement('div');
      locationWrapper.className = 'pending-save-location';

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'pending-save-location-trigger';
      const triggerDot = document.createElement('span');
      triggerDot.className = 'pending-save-location-dot';
      triggerDot.style.background = saveLocations[0]?.color || '#ff9500';
      const triggerText = createTextElement('span', 'pending-save-location-text', saveLocations[0]?.name || '');
      trigger.appendChild(triggerDot);
      trigger.appendChild(triggerText);
      const arrow = createTextElement('span', 'pending-save-location-arrow', '');
      trigger.appendChild(arrow);

      const menu = document.createElement('div');
      menu.className = 'pending-save-location-menu';
      menu.dataset.value = saveLocations[0]?.path || '';
      saveLocations.forEach((location, index) => {
        const menuItem = document.createElement('div');
        menuItem.className = 'pending-save-location-item' + (index === 0 ? ' active' : '');
        menuItem.dataset.path = location.path;
        menuItem.dataset.color = location.color || '';
        const itemDot = document.createElement('span');
        itemDot.className = 'pending-save-location-dot';
        itemDot.style.background = location.color || '#ff9500';
        menuItem.appendChild(itemDot);
        menuItem.appendChild(createTextElement('span', 'pending-save-location-name', location.name));
        menu.appendChild(menuItem);
      });

      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = menu.classList.contains('open');
        closeAllSaveLocationMenus();
        if (!isOpen) {
          menuOriginalParents.set(menu, menu.parentNode);
          document.body.appendChild(menu);
          positionSaveLocationMenu(trigger, menu);
          menu.classList.add('open');
        }
      });

      menu.addEventListener('click', (e) => {
        const item = e.target.closest('.pending-save-location-item');
        if (!item) return;
        menu.querySelectorAll('.pending-save-location-item').forEach((el) => el.classList.remove('active'));
        item.classList.add('active');
        menu.dataset.value = item.dataset.path;
        triggerDot.style.background = item.dataset.color || '#ff9500';
        triggerText.textContent = item.querySelector('.pending-save-location-name')?.textContent || '';
        menu.classList.remove('open');
        const originalParent = menuOriginalParents.get(menu);
        if (originalParent && menu.parentNode !== originalParent) {
          originalParent.appendChild(menu);
        }
        menuOriginalParents.delete(menu);
      });

      locationWrapper.appendChild(trigger);
      locationWrapper.appendChild(menu);
      locationGroup.appendChild(locationWrapper);
      optionsRow.appendChild(locationGroup);
    }

    if (canForceSingleThread) {
      const threadGroup = document.createElement('div');
      threadGroup.className = 'pending-options-group';
      const optionLabel = document.createElement('label');
      optionLabel.className = 'pending-option';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'force-single-thread aria2-single-thread';
      optionLabel.appendChild(checkbox);
      optionLabel.appendChild(createTextElement('span', '', popupAppT('aria2SingleThreadShort', undefined, '单线程下载')));
      threadGroup.appendChild(optionLabel);
      optionsRow.appendChild(threadGroup);
    }

    card.appendChild(optionsRow);
  }

  const actions = document.createElement('div');
  actions.className = 'pending-actions';
  const confirmBtn = createTextElement('button', 'btn btn-primary confirm-btn', getSendLabel(currentConfig));
  confirmBtn.dataset.key = item.key || '';
  const rejectBtn = createTextElement('button', 'btn btn-ghost reject-btn', popupAppT('ignore', undefined, '忽略'));
  rejectBtn.dataset.key = item.key || '';
  actions.appendChild(rejectBtn);
  actions.appendChild(confirmBtn);
  card.appendChild(actions);

  return card;
}

function createTaskCard(task, { name, stateKey, pct, showProgress, eta, canViewInGopeed }) {
  const card = document.createElement('div');
  card.className = 'task-card';
  const hasMotrixActions = task.provider === 'motrix' && !isSafariPopupRuntime();
  if (hasMotrixActions) card.classList.add('task-card--motrix');

  const top = document.createElement('div');
  top.className = 'task-top';
  const iconWrap = document.createElement('div');
  iconWrap.className = 'task-icon';
  iconWrap.appendChild(createIconImage(getFileIcon({ name, mime: task.mime, kind: task.kind })));

  const taskName = createTextElement('div', 'task-name', name);
  taskName.title = name;
  top.appendChild(iconWrap);
  top.appendChild(taskName);
  top.appendChild(createTextElement('span', `task-state state-${stateKey}`, getStateLabel(stateKey)));
  card.appendChild(top);

  if (showProgress) {
    const track = document.createElement('div');
    track.className = 'progress-track';
    track.title = `${pct}%`;
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', name);
    track.setAttribute('aria-valuenow', String(pct));
    const fill = document.createElement('div');
    fill.className = `progress-fill ${stateKey}`;
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    card.appendChild(track);
  }

  const isActive = stateKey === 'active';
  const size = task.totalLength
    ? `${fmt(task.completedLength)} / ${fmt(task.totalLength)}`
    : showProgress ? `${fmt(task.completedLength)}${isActive ? ' / —' : ''}` : '';
  const details = [];
  if (isActive) {
    details.push(fmtSpeed(task.downloadSpeed));
    details.push(`${popupAppT('etaLabel', undefined, '剩余')} ${eta || '—'}`);
  }
  if (task.connections) details.push(popupAppT('connectionsCount', [task.connections], `${task.connections}线`));
  if (task.targetName) details.push(`${popupAppT('targetLabel', undefined, '目标')} ${task.targetName}`);

  if (size || details.length) {
    const meta = document.createElement('div');
    meta.className = 'task-meta';
    meta.appendChild(createTextElement('span', 'task-size', size));
    if (details.length) {
      const description = details.join(' · ');
      const detail = createTextElement('span', 'task-details', description);
      if (hasMotrixActions) detail.title = description;
      meta.appendChild(detail);
    }
    card.appendChild(meta);
  }

  const actions = document.createElement('div');
  actions.className = 'task-actions';
  if (task.provider === 'motrix') {
    if (!hasMotrixActions) return card;
    if (stateKey === 'complete') {
      actions.appendChild(createTaskButton(popupAppT('revealTaskFile', undefined, '在文件管理器中显示'), 'motrix-reveal', { gid: task.gid }));
    } else if (stateKey === 'paused' || task.canPause === true) {
      const paused = stateKey === 'paused';
      const button = createTaskButton(
        paused ? popupAppT('resumeTask', undefined, '继续') : popupAppT('pauseTask', undefined, '暂停'),
        paused ? 'resume' : 'pause', { gid: task.gid }
      );
      button.disabled = motrixTaskActionsInFlight.has(task.gid);
      actions.appendChild(button);
    }
    if (showProgress) card.appendChild(actions);
    return card;
  }
  if (canViewInGopeed) actions.appendChild(createTaskButton(popupAppT('gopeedView', undefined, '在 Gopeed 中显示'), 'gopeed-view'));
  if (['active', 'paused', 'waiting'].includes(stateKey)) actions.appendChild(createTaskButton(popupAppT('cancelTask', undefined, '取消'), 'remove', { gid: task.gid, danger: true }));
  // 只有 Aria2 任务支持扩展侧暂停/继续，Gopeed 等其他下载器不显示这两个按钮。
  const canPause = !task.provider || task.provider === 'aria2';
  if (stateKey === 'active' && canPause) actions.appendChild(createTaskButton(popupAppT('pauseTask', undefined, '暂停'), 'pause', { gid: task.gid }));
  if (stateKey === 'paused' && canPause) actions.appendChild(createTaskButton(popupAppT('resumeTask', undefined, '继续'), 'resume', { gid: task.gid }));
  if (stateKey === 'complete') actions.appendChild(createTaskButton(popupAppT('clearTask', undefined, '清除'), 'remove', { gid: task.gid }));
  if (stateKey === 'sent') actions.appendChild(createTaskButton(popupAppT('clearTask', undefined, '清除'), 'remove', { gid: task.gid }));
  if (stateKey === 'error') actions.appendChild(createTaskButton(popupAppT('clearTask', undefined, '清除'), 'remove', { gid: task.gid, danger: true }));
  card.appendChild(actions);

  return card;
}

function createMediaFact(iconName, text, className = '') {
  const fact = document.createElement('span');
  fact.className = `media-fact${className ? ` ${className}` : ''}`;
  fact.appendChild(mediaFactIcon(iconName));
  fact.appendChild(createTextElement('span', '', text));
  return fact;
}

function supportsMediaMerge(provider = currentConfig.downloaderType) {
  return provider === 'fluxdown' || provider === 'motrixnext' || (provider === 'motrix' && !isSafariPopupRuntime());
}

function rayburstMergeTrackType(item = {}) {
  if (item.streamProtocol || item.isLive === true) return '';
  if (item.kind === 'audio' || item.kind === 'video') return item.kind;
  const category = getFileCategory({ name: item.filename || item.resourceUrl, mime: item.mime, kind: item.kind });
  return category === 'audio' || category === 'video' ? category : '';
}

function bilibiliTrackUrl(item) {
  const url = rayburstPageUrl(item?.resourceUrl);
  return url && /(?:^|\.)bilivideo\.(?:com|cn)$/.test(url.hostname) ? url : null;
}

function bilibiliTrackCid(item) {
  const url = bilibiliTrackUrl(item);
  if (!url) return '';
  // The CDN directory and track basename repeat the CID, even with variant suffixes.
  const cdnTrack = url.pathname.match(/^\/upgcxcode\/\d+\/\d+\/(\d+)\/\1(?:_[a-z0-9]+)*-\d+-\d+\.m4s$/i);
  if (cdnTrack) return cdnTrack[1];
  if (/^\/upgcxcode\//i.test(url.pathname)) return '';
  const match = url.pathname.match(/\/(\d+)(?:_(?:da|qe)\d+)?-\d+-\d+\.m4s$/i);
  return match?.[1] || '';
}

const bilibiliTitlesByCid = new Map();
const bilibiliPlayerTracks = new Map();

function bilibiliPlayerTrack(item) {
  return bilibiliPlayerTracks.get(item?.resourceUrl);
}

function bilibiliPlayerGroupsConflict(first, second) {
  const firstGroup = bilibiliPlayerTrack(first)?.group;
  const secondGroup = bilibiliPlayerTrack(second)?.group;
  return firstGroup && secondGroup && firstGroup !== secondGroup;
}

function bilibiliTrackTitle(item) {
  return bilibiliTitlesByCid.get(bilibiliTrackCid(item)) || '';
}

function rayburstDurationTolerance(duration) {
  return Math.min(1, Math.max(0.25, duration * 0.01));
}

function rayburstDurationsConflict(anchor, companion) {
  const duration = anchor.duration;
  const other = companion.duration;
  return Number.isFinite(duration) && duration > 0 && Number.isFinite(other) && other > 0
    && Math.abs(duration - other) > rayburstDurationTolerance(Math.min(duration, other));
}

function rayburstDurationConflictMessage() {
  return popupAppT('rayburstMergeDurationMismatch', undefined, '音频和视频时长不一致，请选择时长匹配的轨道。');
}

function findRayburstCompanion(anchor, media) {
  const anchorKind = rayburstMergeTrackType(anchor);
  if (!anchorKind) return null;
  const oppositeKind = anchorKind === 'video' ? 'audio' : 'video';
  const cid = bilibiliTrackCid(anchor);
  const playerGroup = bilibiliPlayerTrack(anchor)?.group;
  const inPlayerGroup = item => bilibiliPlayerTrack(item)?.group === playerGroup;
  const usePlayerGroup = Boolean(playerGroup && media.some(item =>
    inPlayerGroup(item) && rayburstMergeTrackType(item) === oppositeKind));
  const sameEpisode = item => usePlayerGroup ? inPlayerGroup(item) : Boolean(cid && bilibiliTrackCid(item) === cid);
  media = media.filter(item => !bilibiliPlayerGroupsConflict(anchor, item));
  // A shared page title and duration cannot identify an opaque Bilibili track.
  if (!usePlayerGroup && !cid && (playerGroup || bilibiliTrackUrl(anchor))) return null;

  const duration = anchor.duration;
  if (usePlayerGroup || cid) {
    const episodeTracks = media.filter((item) => rayburstMergeTrackType(item) === oppositeKind
      && sameEpisode(item)
      && !rayburstDurationsConflict(anchor, item));
    if (episodeTracks.length) {
      const anchorHost = rayburstPageUrl(anchor.resourceUrl)?.hostname;
      const tracks = new Map();
      for (const item of episodeTracks) {
        const url = rayburstPageUrl(item.resourceUrl);
        // Bilibili uses the same CID and representation filename on alternate CDNs.
        const key = usePlayerGroup
          ? bilibiliPlayerTrack(item).representation
          : url.pathname.split('/').pop().toLowerCase();
        const existing = tracks.get(key);
        if (!existing || (url.hostname === anchorHost && rayburstPageUrl(existing.resourceUrl)?.hostname !== anchorHost)) {
          tracks.set(key, item);
        }
      }
      media = [...tracks.values()];
      if (media.length === 1) return media[0];
    }
  }
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const anchorPage = rayburstPageUrl(anchor.pageUrl)?.href;
  const candidates = media.filter((item) => {
    const page = rayburstPageUrl(item.pageUrl)?.href;
    const matchingEpisode = sameEpisode(item);
    if (usePlayerGroup || cid ? !matchingEpisode : bilibiliTrackUrl(item) || bilibiliPlayerTrack(item)) return false;
    return rayburstMergeTrackType(item) === oppositeKind
      && Number.isFinite(item.duration) && item.duration > 0
      && !rayburstDurationsConflict(anchor, item)
      && (matchingEpisode || ((!anchorPage || !page || page === anchorPage)
        && (!anchor.pageTitle || !item.pageTitle || anchor.pageTitle === item.pageTitle)));
  }).map((item) => ({
    item,
    difference: Math.abs(item.duration - duration),
    samePage: Boolean(anchorPage && rayburstPageUrl(item.pageUrl)?.href === anchorPage),
  })).sort((a, b) => Number(b.samePage) - Number(a.samePage) || a.difference - b.difference);

  const best = candidates[0];
  if (!best) return null;
  // Treat small duration differences as a tie, since audio and video containers can round differently.
  const tied = candidates.filter((candidate) => candidate.samePage === best.samePage
    && candidate.difference - best.difference <= 0.15);
  if (tied.length === 1) return best.item;
  const sameVideo = tied.every(({ item, samePage }) => sameEpisode(item)
    || (anchorPage && anchor.pageTitle && samePage && item.pageTitle === anchor.pageTitle));
  if (oppositeKind === 'audio' && (usePlayerGroup || cid) && tied.every(({ item }) => (
    sameEpisode(item) && Number.isFinite(item.size) && item.size > 0
  ))) {
    // For the same episode and near-identical durations, size favors higher-bitrate audio.
    const ranked = tied.map(({ item }) => item).sort((a, b) => b.size - a.size);
    return ranked[0].size > ranked[1].size ? ranked[0] : null;
  }
  if (oppositeKind !== 'video' || !sameVideo) return null;

  // Same-page video variants can share a duration. Prefer a unique highest resolution.
  const ranked = tied.map(({ item }) => ({
    item,
    pixels: (Number(item.width) || 0) * (Number(item.height) || 0),
  })).sort((a, b) => b.pixels - a.pixels);
  return ranked[0].pixels > ranked[1].pixels ? ranked[0].item : null;
}

function rayburstOutputBasename(filename = '') {
  return String(filename || '').trim().replace(/\.(?:mp4|mkv|webm|mov|m4v|m4s|avi|flv|ts)$/i, '');
}

function rayburstPageUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url;
  } catch {
    return '';
  }
}

function rayburstDefaultMergeBasename(items = [], media = currentState.media?.[currentTabId] || []) {
  const video = items.find((item) => rayburstMergeTrackType(item) === 'video');
  if (!video) return '';
  if (video.trackBasename) return video.trackBasename;
  if (bilibiliTrackUrl(video)) return rayburstOutputBasename(getMediaDisplayFilename(video));
  const audio = items.find((item) => rayburstMergeTrackType(item) === 'audio');
  const referrer = rayburstPageUrl(video.referrer || video.headers?.referer);
  const capturedUrl = rayburstPageUrl(video.pageUrl);
  const tabUrl = rayburstPageUrl(currentTabUrl);
  const hasPageReferrer = referrer && (referrer.pathname !== '/' || referrer.search);
  const newestPair = audio && ['video', 'audio'].every((kind) => {
    const newest = media.find((item) => rayburstMergeTrackType(item) === kind);
    return newest?.id === (kind === 'video' ? video.id : audio.id);
  });
  const pairOnCurrentPage = newestPair && tabUrl && capturedUrl?.href === tabUrl.href
    && rayburstPageUrl(audio.pageUrl)?.href === tabUrl.href;
  const refersToCurrentPage = hasPageReferrer && referrer.href === tabUrl?.href
    && referrer.href !== capturedUrl?.href;
  const pageTitle = ((pairOnCurrentPage || refersToCurrentPage) && currentTabTitle.trim())
    || video.pageTitle?.trim() || '';
  const cleanTitle = globalThis.FilenameLogic?.sanitizeFilenamePart?.(pageTitle) ?? pageTitle;
  return rayburstOutputBasename(cleanTitle) || rayburstOutputBasename(getMediaFilenameValue(video));
}

function refreshRayburstPageTitle() {
  const tabId = currentTabId;
  const tabUrl = currentTabUrl;
  if (tabId == null) return Promise.resolve();
  const capturedMedia = currentState.media?.[tabId] || [];
  const cids = [...new Set(capturedMedia.map(bilibiliTrackCid).filter(Boolean))];
  const isBilibili = rayburstPageUrl(tabUrl)?.hostname === 'www.bilibili.com';
  const trackUrls = new Set(isBilibili && supportsMediaMerge()
    ? capturedMedia.filter(item => rayburstMergeTrackType(item)).map(item => item.resourceUrl)
    : []);
  if (!supportsMediaMerge() && !cids.length) return Promise.resolve();
  const request = ++rayburstTitleRequest;
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      if (request === rayburstTitleRequest) rayburstTitleRequest++;
      resolve();
    }, 600);
    const message = { type: 'GET_MEDIA_PAGE_TITLE', cids };
    if (trackUrls.size) message.trackUrls = [...trackUrls];
    chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (response) => {
      clearTimeout(timeout);
      const liveUrl = rayburstPageUrl(response?.url);
      const snapshot = rayburstPageUrl(tabUrl);
      if (!chrome.runtime.lastError && response && request === rayburstTitleRequest
        && tabId === currentTabId && tabUrl === currentTabUrl
        && liveUrl && liveUrl.origin === snapshot?.origin) {
        for (const entry of Array.isArray(response.titlesByCid) ? response.titlesByCid : []) {
          if (!Array.isArray(entry)) continue;
          const [cid, title] = entry;
          if (cids.includes(cid) && typeof title === 'string' && title.trim()) bilibiliTitlesByCid.set(cid, title);
        }
        if (Array.isArray(response.playerTracks)) {
          for (const url of trackUrls) bilibiliPlayerTracks.delete(url);
          const tracksByUrl = new Map(capturedMedia.map(item => [item.resourceUrl, item]));
          for (const entry of response.playerTracks) {
            if (!Array.isArray(entry)) continue;
            const [url, group, kind, representation] = entry;
            if (trackUrls.has(url) && rayburstMergeTrackType(tracksByUrl.get(url)) === kind
              && typeof group === 'string' && Number.isSafeInteger(representation)) {
              bilibiliPlayerTracks.set(url, { group, representation });
            }
          }
        }
        if (response.title && liveUrl.pathname === snapshot.pathname) {
          currentTabUrl = liveUrl.href;
          currentTabTitle = response.title;
        }
        const media = currentState.media?.[tabId] || [];
        refreshMediaCardTitles(media);
        updateRayburstMergeControls(media);
      }
      resolve();
    });
  });
}

function setRayburstMergeFormat(value = 'mp4') {
  const format = value === 'mkv' ? 'mkv' : 'mp4';
  const native = document.getElementById('rayburstMergeFormat');
  const label = document.getElementById('rayburstMergeFormatLabel');
  if (native) native.value = format;
  if (label) label.textContent = format.toUpperCase();
  document.querySelectorAll('.rayburst-format-option').forEach((option) => {
    option.setAttribute('aria-selected', String(option.dataset.value === format));
  });
}

function closeRayburstFormatPicker() {
  const picker = document.getElementById('rayburstMergeFormatPicker');
  const button = document.getElementById('rayburstMergeFormatButton');
  picker?.classList.remove('open');
  button?.setAttribute('aria-expanded', 'false');
}

function updateRayburstMergeControls(media = []) {
  const button = document.getElementById('mergeRayburstMediaBtn');
  const bar = document.getElementById('rayburstMergeBar');
  const status = document.getElementById('rayburstMergeStatus');
  const filenameInput = document.getElementById('rayburstMergeFilename');
  const formatSelect = document.getElementById('rayburstMergeFormat');
  if (!button) return;
  const enabled = supportsMediaMerge();
  const existingIds = new Set(media.map((item) => item.id));
  for (const id of selectedRayburstMediaIds) {
    if (!existingIds.has(id)) selectedRayburstMediaIds.delete(id);
  }
  if (!selectedRayburstMediaIds.has(rayburstAutoCompanionId)) rayburstAutoCompanionId = null;
  if (rayburstAutoCompanionId !== null) {
    const companion = media.find((item) => item.id === rayburstAutoCompanionId);
    const anchor = media.find((item) => item.id !== rayburstAutoCompanionId && selectedRayburstMediaIds.has(item.id));
    if (!anchor || rayburstDurationsConflict(anchor, companion) || bilibiliPlayerGroupsConflict(anchor, companion)) {
      selectedRayburstMediaIds.delete(rayburstAutoCompanionId);
      rayburstAutoCompanionId = null;
      rayburstMatchAnchorId = anchor?.id ?? null;
    }
  }
  if (enabled && rayburstMatchAnchorId !== null && selectedRayburstMediaIds.size === 1
      && selectedRayburstMediaIds.has(rayburstMatchAnchorId)) {
    const anchor = media.find((item) => item.id === rayburstMatchAnchorId);
    const companion = findRayburstCompanion(anchor, media);
    if (companion) {
      selectedRayburstMediaIds.add(companion.id);
      rayburstAutoCompanionId = companion.id;
      rayburstMatchAnchorId = null;
    }
  } else {
    rayburstMatchAnchorId = null;
  }
  const selected = media.filter((item) => selectedRayburstMediaIds.has(item.id));
  if (bar) bar.hidden = !enabled || selected.length === 0;
  const usesFluxdownFormat = currentConfig.downloaderType === 'fluxdown';
  const formatPicker = document.getElementById('rayburstMergeFormatPicker');
  const formatHint = document.getElementById('fluxdownMergeFormatHint');
  if (formatPicker) formatPicker.hidden = usesFluxdownFormat;
  if (formatHint) formatHint.hidden = !usesFluxdownFormat;
  const types = selected.map(rayburstMergeTrackType).sort();
  const selectedVideo = selected.find((item) => rayburstMergeTrackType(item) === 'video');
  const selectedAudio = selected.find((item) => rayburstMergeTrackType(item) === 'audio');
  const durationConflict = selectedVideo && selectedAudio && rayburstDurationsConflict(selectedVideo, selectedAudio);
  const validPair = !durationConflict && selected.length === 2 && types[0] === 'audio' && types[1] === 'video';
  button.disabled = !validPair || rayburstMergeSubmitting;
  button.textContent = rayburstMergeSubmitting
    ? popupAppT('rayburstMergeSending', undefined, '正在合并发送…')
    : popupAppT('mergeWithRayburst', undefined, '合并下载');
  button.title = durationConflict ? rayburstDurationConflictMessage() : validPair ? '' : popupAppT('rayburstMergeSelectionHint', undefined, '请选择一条视频和一条音频');
  if (status) {
    status.textContent = durationConflict ? rayburstDurationConflictMessage() : validPair
      ? popupAppT('rayburstMergeReady', undefined, '已选中视频与音频') +
        (selectedVideo.trackBasename && selectedVideo.size && selectedAudio.size
          ? ' · ' + fmt(selectedVideo.size + selectedAudio.size) : '')
      : types[0] === 'video'
        ? popupAppT('rayburstMergeNeedAudio', undefined, '已选择视频，还需选择音频')
        : types[0] === 'audio'
          ? popupAppT('rayburstMergeNeedVideo', undefined, '已选择音频，还需选择视频')
          : popupAppT('rayburstMergeSelectionHint', undefined, '请选择一条视频和一条音频');
  }
  if (filenameInput) {
    const videoId = selectedVideo?.id || '';
    const videoChanged = filenameInput.dataset.videoId !== videoId;
    const defaultBasename = selectedVideo ? rayburstDefaultMergeBasename(selected, media) : '';
    if (videoChanged || filenameInput.value === filenameInput.dataset.defaultBasename) {
      filenameInput.value = defaultBasename;
    }
    filenameInput.dataset.videoId = videoId;
    filenameInput.dataset.defaultBasename = defaultBasename;
    if (videoChanged && formatSelect) setRayburstMergeFormat('mp4');
    filenameInput.disabled = !selectedVideo;
  }
  document.getElementById('mediaList')?.querySelectorAll('[data-select-media-id]').forEach((checkbox) => {
    checkbox.checked = selectedRayburstMediaIds.has(checkbox.dataset.selectMediaId);
    checkbox.closest?.('.media-card')?.classList.toggle('media-card-selected', checkbox.checked);
  });
}

function createMediaCard(item, { iconSrc, durationText, resolutionText, displayFilename }) {
  const displayKind = mediaDisplayKind(item);
  const card = document.createElement('div');
  card.className = `media-card media-card-${displayKind}`;
  card.dataset.mediaId = item.id;

  const top = document.createElement('div');
  top.className = 'media-top';
  const iconWrap = document.createElement('div');
  iconWrap.className = 'media-icon';
  iconWrap.appendChild(createIconImage(iconSrc));

  const info = document.createElement('div');
  info.className = 'media-info';
  const titleRow = document.createElement('div');
  titleRow.className = 'media-title-row';
  const nameEl = createTextElement('div', 'media-name', displayFilename);
  if (item.trackBasename) nameEl.classList.add('track-name');
  nameEl.title = displayFilename;
  const nameInput = document.createElement('input');
  nameInput.className = 'media-name-input';
  nameInput.type = 'text';
  nameInput.value = displayFilename;
  nameInput.autocomplete = 'off';
  nameInput.spellcheck = false;
  nameInput.hidden = true;
  const editBtn = document.createElement('button');
  editBtn.className = 'media-name-edit';
  editBtn.type = 'button';
  editBtn.title = popupAppT('editFileName', undefined, '编辑文件名');
  editBtn.setAttribute('aria-label', popupAppT('editFileName', undefined, '编辑文件名'));
  editBtn.appendChild(mediaEditIcon());
  titleRow.appendChild(nameEl);
  titleRow.appendChild(nameInput);
  titleRow.appendChild(editBtn);
  if (supportsMediaMerge() && rayburstMergeTrackType(item)) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'media-select-checkbox';
    checkbox.checked = selectedRayburstMediaIds.has(item.id);
    checkbox.dataset.selectMediaId = item.id;
    checkbox.title = popupAppT('mergeWithRayburst', undefined, '合并下载');
    checkbox.setAttribute('aria-label', `${popupAppT('mergeWithRayburst', undefined, '合并下载')}：${displayFilename}`);
    titleRow.appendChild(checkbox);
  }
  titleRow.appendChild(createTextElement('span', `media-chip media-kind kind-${displayKind}`, mediaKindLabel(displayKind)));

  const urlEl = createTextElement('div', 'media-url', item.resourceUrl || '');
  const meta = document.createElement('div');
  meta.className = 'media-meta';
  // Manifest Content-Length is only the playlist text size, not the media
  // payload size, so do not present it as a downloadable file size.
  if (!item.streamProtocol && displayKind !== 'live') {
    meta.appendChild(createMediaFact('size', item.size ? fmt(item.size) : popupAppT('unknownSize', undefined, '大小未知')));
  }
  if (resolutionText) meta.appendChild(createMediaFact('resolution', resolutionText, 'media-resolution'));
  if (durationText && displayKind !== 'live') meta.appendChild(createMediaFact('duration', durationText));

  info.appendChild(titleRow);
  info.appendChild(urlEl);
  info.appendChild(meta);
  if (item.mime) info.appendChild(createTextElement('div', 'media-mime', item.mime));
  top.appendChild(iconWrap);
  top.appendChild(info);
  card.appendChild(top);

  const actions = document.createElement('div');
  actions.className = 'media-actions';
  const flv = isFlvMedia(item);
  const previewBtn = createTextElement('button', 'task-btn media-preview-toggle', flv
    ? popupAppT('flvPreviewUnsupported', undefined, 'FLV 不支持预览')
    : popupAppT('previewMedia', undefined, '预览'));
  previewBtn.dataset.id = item.id;
  if (flv) {
    previewBtn.disabled = true;
    previewBtn.title = popupAppT('flvPreviewUnsupportedDetail', undefined, 'FLV 暂不支持预览，可发送到下载器。');
    previewBtn.setAttribute('aria-label', previewBtn.title);
  }
  const copyBtn = createTextElement('button', 'task-btn', popupAppT('copyLink', undefined, '复制链接'));
  copyBtn.dataset.copyUrl = item.resourceUrl || '';
  const sendBtn = createTextElement('button', 'task-btn media-send-btn', getSendLabel(currentConfig));
  sendBtn.dataset.sendId = item.id;
  actions.appendChild(previewBtn);
  actions.appendChild(copyBtn);
  actions.appendChild(sendBtn);
  card.appendChild(actions);

  return card;
}

function syncPopupGlobals() {
  globalThis.currentConfig = currentConfig;
  globalThis.isLoadingSettings = isLoadingSettings;
  globalThis.autoSaveTimer = autoSaveTimer;
  globalThis.saveFeedbackTimer = saveFeedbackTimer;
  globalThis.toastTimer = toastTimer;
  globalThis.currentState = currentState;
  globalThis.currentTabId = currentTabId;
  globalThis.lastRenderedMediaKey = lastRenderedMediaKey;
  globalThis.previousMediaCount = previousMediaCount;
  globalThis.lastAutoSwitchedMediaCount = lastAutoSwitchedMediaCount;
  globalThis.hiddenTaskGids = hiddenTaskGids;
  globalThis.autoConnectionCheckTimer = autoConnectionCheckTimer;
  globalThis.autoConnectionCheckInFlight = autoConnectionCheckInFlight;
  globalThis.autoConnectionCheckSettled = autoConnectionCheckSettled;
  globalThis.headerStatusState = headerStatusState;
  globalThis.headerStatusMinUntil = headerStatusMinUntil;
  globalThis.headerStatusTransitionTimer = headerStatusTransitionTimer;
  globalThis.mediaHoverPreviewState = mediaHoverPreviewState;
}

function applyLocaleFromConfig(cfg = currentConfig) {
  popupAppI18n.setLocalePreference?.(cfg?.language || 'auto');
  popupAppI18n.applyTranslations?.(document);
  renderExtensionVersion();
  renderHeaderStatus({ ...headerStatusState, cfg });
}

function getExtensionVersion() {
  try {
    return chrome.runtime.getManifest?.()?.version || '—';
  } catch {
    return '—';
  }
}

function renderExtensionVersion() {
  const value = document.getElementById('extensionVersionValue');
  if (!value) return;
  value.textContent = getExtensionVersion();
  const build = document.getElementById('extensionBuildValue');
  if (!build) return;
  const match = /^([0-9a-f]{40,64})(\*)?$/.exec(POPUP_BUILD_COMMIT);
  build.hidden = !match;
  if (match) {
    build.textContent = `${match[1].slice(0, 8)}${match[2] || ''}`;
    build.title = `Git: ${match[1]}${match[2] ? ' (uncommitted changes)' : ''}`;
  }
}

function updateHeaderLogo(cfg = currentConfig) {
  const logo = document.getElementById('headerLogo');
  if (!logo) return;
  const nextSrc = getHeaderLogoSrc(cfg);
  logo.alt = `${getDownloaderName(cfg)} logo`;
  if (logo.dataset.currentSrc === nextSrc) return;
  logo.dataset.currentSrc = nextSrc;
  logo.src = nextSrc;
}

function updateDynamicLabels(cfg = currentConfig) {
  const title = document.querySelector('.header-title-text');
  if (title) title.textContent = popupAppT('appTitle', undefined, 'Downlink');
  updateHeaderLogo(cfg);
  document.querySelectorAll('.confirm-btn, .media-send-btn').forEach((btn) => {
    if (!btn.disabled) btn.textContent = getSendLabel(cfg);
  });
}

function getSniffingToggleIcon(isPaused) {
  const path = isPaused
    ? 'M5.4 3.5c0-.7.76-1.13 1.36-.76l5.6 3.5c.56.35.56 1.17 0 1.52l-5.6 3.5c-.6.37-1.36-.06-1.36-.76v-7Z'
    : 'M5.25 3.25h1.5c.55 0 1 .45 1 1v7.5c0 .55-.45 1-1 1h-1.5c-.55 0-1-.45-1-1v-7.5c0-.55.45-1 1-1Zm5 0h1.5c.55 0 1 .45 1 1v7.5c0 .55-.45 1-1 1h-1.5c-.55 0-1-.45-1-1v-7.5c0-.55.45-1 1-1Z';
  const svg = createSvgElement('0 0 16 16', 'control-icon');
  appendSvgPath(svg, path, { fill: 'currentColor' });
  return svg;
}

function renderHeaderStatus({ cfg = currentConfig, state = 'checking', stat = null, message = '' } = {}) {
  const dot = document.getElementById('statusDot');
  const txt = document.getElementById('statusText');
  if (!dot || !txt) return;

  dot.className = `status-dot${state === 'online' ? ' online' : state === 'offline' ? ' offline' : ''}`;

  if (state === 'online') {
    const downloadSpeed = parseInt(stat?.downloadSpeed, 10) || 0;
    txt.textContent = cfg?.downloaderType === 'aria2' && downloadSpeed > 0
      ? popupAppT('connectedWithSpeed', [fmtSpeed(downloadSpeed)], `已连接 · ${fmtSpeed(downloadSpeed)}`)
      : popupAppT('downloaderReady', [getDownloaderName(cfg)], `${getDownloaderName(cfg)} 已就绪`);
    return;
  }

  if (state === 'checking') {
    txt.textContent = popupAppT('statusCheckingConnection', undefined, '检测连接状态中…');
    return;
  }

  txt.textContent = state === 'offline'
    ? popupAppT('downloaderOffline', [getDownloaderName(cfg)], `${getDownloaderName(cfg)} 未连接`)
    : popupAppT('downloaderConnecting', [getDownloaderName(cfg)], `${getDownloaderName(cfg)} 连接中…`);
}

function updateHeaderStatusDisplay({ cfg = currentConfig, state = 'checking', stat = null, message = '' } = {}) {
  headerStatusState = { cfg, state, stat, message };

  if (state === 'checking') {
    headerStatusMinUntil = Date.now() + HEADER_STATUS_MIN_CHECKING_MS;
    clearTimeout(headerStatusTransitionTimer);
    headerStatusTransitionTimer = null;
    syncPopupGlobals();
    renderHeaderStatus(headerStatusState);
    return;
  }

  const delay = Math.max(0, headerStatusMinUntil - Date.now());
  if (delay > 0) {
    clearTimeout(headerStatusTransitionTimer);
    headerStatusTransitionTimer = setTimeout(() => {
      headerStatusTransitionTimer = null;
      headerStatusMinUntil = 0;
      syncPopupGlobals();
      renderHeaderStatus(headerStatusState);
    }, delay);
    syncPopupGlobals();
    return;
  }

  headerStatusMinUntil = 0;
  syncPopupGlobals();
  renderHeaderStatus(headerStatusState);
}

function getConnectionCheckSignature(cfg = currentConfig) {
  if (!cfg?.downloaderType) return '';
  if (cfg.downloaderType === 'aria2') {
    return ['aria2', cfg.aria2Rpc || '', cfg.aria2Secret || ''].join('|');
  }
  if (cfg.downloaderType === 'abdownload') {
    return [
      'abdownload',
      cfg.externalLauncherHost || 'localhost',
      cfg.externalLauncherPort || '15151',
    ].join('|');
  }
  if (cfg.downloaderType === 'motrixnext') {
    return [
      'motrixnext',
      cfg.motrixNextPort || '29110',
      cfg.motrixNextSecret || '',
    ].join('|');
  }
  if (cfg.downloaderType === 'gopeed') {
    return [
      'gopeed',
      cfg.gopeedApi || 'http://127.0.0.1:9999',
      cfg.gopeedToken || '',
    ].join('|');
  }
  if (cfg.downloaderType === 'fluxdown') {
    return ['fluxdown', cfg.fluxdownUrl || 'http://127.0.0.1:17800', cfg.fluxdownToken || ''].join('|');
  }
  if (cfg.downloaderType === 'motrix') return 'motrix';
  if (cfg.downloaderType === 'neatdm') return 'neatdm';
  return '';
}

function requestAutoConnectionCheck(cfg = currentConfig) {
  const signature = getConnectionCheckSignature(cfg);
  if (!signature) return;
  if (signature === autoConnectionCheckSettled || signature === autoConnectionCheckInFlight) return;

  clearTimeout(autoConnectionCheckTimer);
  autoConnectionCheckTimer = setTimeout(() => {
    autoConnectionCheckTimer = null;
    if (getConnectionCheckSignature(currentConfig) !== signature) return;
    autoConnectionCheckInFlight = signature;
    syncPopupGlobals();
    updateHeaderStatusDisplay({ cfg, state: 'checking' });
    chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: cfg }, (res) => {
      if (autoConnectionCheckInFlight !== signature) return;
      autoConnectionCheckInFlight = null;
      syncPopupGlobals();
      if (getConnectionCheckSignature(currentConfig) !== signature) return;
      if (res?.ok) {
        updateHeaderStatusDisplay({ cfg: currentConfig, state: 'online', stat: res.stat, message: res.message });
      } else {
        updateHeaderStatusDisplay({ cfg: currentConfig, state: 'offline' });
      }
      autoConnectionCheckSettled = signature;
      syncPopupGlobals();
    });
  }, 0);
  syncPopupGlobals();
}

function updateSettingsVisibility(type = currentConfig.downloaderType) {
  const isAria2 = type === 'aria2';
  const isAbDownload = type === 'abdownload';
  const isMotrixNext = type === 'motrixnext';
  const isGopeed = type === 'gopeed';
  const isFluxdown = type === 'fluxdown';
  const isNeatdm = type === 'neatdm';
  const showAria2SaveLocations = isAria2 && !!currentConfig.aria2CustomSaveEnabled;
  document.querySelectorAll('.tasks-toolbar').forEach((el) => el.classList.toggle('settings-hidden', !isAria2));
  document.querySelectorAll('.aria2-only').forEach((el) => el.classList.toggle('settings-hidden', !isAria2));
  document.querySelectorAll('.aria2-custom-save-control').forEach((el) => {
    const toggle = el.querySelector('#cfgAria2CustomSaveEnabled');
    if (toggle) toggle.disabled = !isAria2;
    el.classList.toggle('settings-disabled', false);
  });
  document.querySelectorAll('.aria2-save-locations-config').forEach((el) => el.classList.toggle('settings-hidden', !showAria2SaveLocations));
  document.querySelectorAll('.launcher-only').forEach((el) => el.classList.toggle('settings-hidden', !isAbDownload));
  const isSafari = isSafariPopupRuntime();
  document.querySelectorAll('.motrix-only').forEach((el) => el.classList.toggle('settings-hidden', type !== 'motrix' || isSafari));
  document.getElementById('safariMotrixNotice')?.classList.toggle('settings-hidden', !isSafari || type !== 'motrix');
  document.querySelectorAll('.motrixnext-only').forEach((el) => el.classList.toggle('settings-hidden', !isMotrixNext));
  document.querySelectorAll('.gopeed-only').forEach((el) => el.classList.toggle('settings-hidden', !isGopeed));
  document.querySelectorAll('.fluxdown-only').forEach((el) => el.classList.toggle('settings-hidden', !isFluxdown));
  document.querySelectorAll('.neatdm-only').forEach((el) => el.classList.toggle('settings-hidden', !isNeatdm));
  // Safari exposes no shortcut-management page or WebExtension API equivalent.
  // Do not offer a control that would otherwise fall back to Chromium's internal URL.
  document.querySelectorAll('.shortcut-settings-row').forEach((el) => {
    el.classList.toggle('settings-hidden', isSafariPopupRuntime());
  });
  document.querySelectorAll('.downloader-config-group').forEach((el) => {
    el.classList.toggle('settings-hidden', !(isAria2 || isAbDownload || isGopeed || (type === 'motrix' && !isSafari)));
  });
}

function getConnectionFailureMessage(downloaderLabel) {
  return popupAppT(
    'connectionFailedWithLabel',
    [downloaderLabel],
    `与 ${downloaderLabel} 连接失败，检查 ${downloaderLabel} 是否正在运行`
  );
}

function getUiAlertMessage(alert = currentState.uiAlert) {
  if (!alert) return '';
  if (alert.type === 'connection-failure' && alert.downloaderLabel) {
    return getConnectionFailureMessage(alert.downloaderLabel);
  }
  return alert.message || '';
}

function renderInlineAlert(elementId, message = getUiAlertMessage(), { shake = false } = {}) {
  const alertEl = document.getElementById(elementId);
  if (!alertEl) return;
  alertEl.textContent = message;
  alertEl.classList.toggle('show', !!message);
  alertEl.classList.remove('shake');
  if (!message || !shake) return;
  void alertEl.offsetWidth;
  alertEl.classList.add('shake');
}

function renderTasks(tasks, pending) {
  renderInlineAlert('taskAlert');

  const taskVals = Object.values(tasks || {}).filter((task) => !hiddenTaskGids.has(task?.gid));
  const pendingVals = Object.values(pending || {});

  const badge = document.getElementById('pendingBadge');
  if (pendingVals.length > 0) {
    badge.textContent = pendingVals.length;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }

  const allEmpty = taskVals.length === 0 && pendingVals.length === 0;
  document.getElementById('tasksEmpty').style.display = allEmpty ? 'flex' : 'none';
  document.getElementById('footerBar').style.display = allEmpty ? 'none' : 'flex';

  const visiblePendingKeys = new Set(pendingVals.map((item) => item.key));
  Array.from(pendingFilenameDrafts.keys()).forEach((key) => {
    if (!visiblePendingKeys.has(key)) pendingFilenameDrafts.delete(key);
  });

  const pendingRenderKey = buildPendingConfirmRenderKey(pendingVals);
  const pendingList = document.getElementById('pendingList');
  if (pendingRenderKey !== lastRenderedPendingKey) {
    closeAllSaveLocationMenus();
    pendingList.replaceChildren();
    pendingVals.forEach((item) => {
      const filename = getPendingFilenameValue(item);
      const canForceSingleThread = ['aria2', 'gopeed'].includes(currentConfig.downloaderType);
      const card = createPendingCard(item, { filename, canForceSingleThread });
      pendingList.appendChild(card);
      card.querySelector('.pending-fname').addEventListener('input', (event) => {
        pendingFilenameDrafts.set(item.key, event.currentTarget.value);
      });
      card.querySelector('.confirm-btn').addEventListener('click', () => {
        if (card.querySelector('.confirm-btn').disabled) return;
        const fname = card.querySelector('.pending-fname').value.trim();
        const opts = canForceSingleThread && card.querySelector('.aria2-single-thread')?.checked
          ? getSingleThreadOptions(currentConfig)
          : {};
        const saveLocationPath = card.querySelector('.pending-save-location-menu')?.dataset.value || '';
        if (currentConfig.downloaderType === 'aria2' && saveLocationPath) opts.dir = saveLocationPath;
        const sendType = currentConfig.downloaderType;
        chrome.runtime.sendMessage({ type: 'CONFIRM_DOWNLOAD', downloaderType: sendType, key: item.key, filename: fname, opts }, (res) => {
          if (res?.filenameResolving || sendType !== currentConfig.downloaderType) return;
          if (res?.ok) {
            pendingFilenameDrafts.delete(item.key);
            lastRenderedPendingKey = '';
          }
          if (!res?.ok) {
            const downloaderLabel = getDownloaderName(currentConfig);
            currentState.uiAlert = {
              type: res?.actionable ? 'downloader-error' : 'connection-failure',
              downloaderLabel,
              message: res?.error || '',
            };
            renderInlineAlert('taskAlert', getUiAlertMessage(), { shake: true });
          }
        });
      });
      card.querySelector('.reject-btn').addEventListener('click', () => {
        pendingFilenameDrafts.delete(item.key);
        lastRenderedPendingKey = '';
        chrome.runtime.sendMessage({ type: 'REJECT_DOWNLOAD', key: item.key });
      });
    });
    lastRenderedPendingKey = pendingRenderKey;
  }
  pendingVals.forEach((item, index) => {
    const card = pendingList.children[index];
    const input = card.querySelector('.pending-fname');
    const filename = getPendingFilenameValue(item);
    if (input.value !== filename) {
      input.value = filename;
      card.querySelector('.pending-head img').src = getFileIcon({ name: filename, mime: item.mime, kind: item.kind });
    }
    input.placeholder = item.filenameResolving
      ? popupAppT('detectingFilename', undefined, '正在识别文件名…')
      : popupAppT('autoDetect', undefined, '自动识别');
    card.querySelector('.confirm-btn').disabled = !!item.filenameResolving;
  });

  const taskList = document.getElementById('taskList');
  taskList.replaceChildren();
  let activeCount = 0;
  let doneCount = 0;
  let totalSpeed = 0;

  taskVals
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    .forEach((task) => {
      const name = task.filename || task.url?.split('?')[0].split('/').pop() || popupAppT('unknownFile', undefined, '未知文件');
      const pct = task.totalLength > 0
        ? Math.min(100, Math.round((task.completedLength / task.totalLength) * 100))
        : (task.status === 'complete' ? 100 : 0);
      const stateKey = task.status || 'waiting';

      if (stateKey === 'active') {
        activeCount++;
        totalSpeed += task.downloadSpeed || 0;
      }
      if (['complete', 'sent'].includes(stateKey)) doneCount++;

      const canViewInGopeed = task.provider === 'gopeed';

      const showProgress = ['active', 'paused', 'waiting', 'complete'].includes(stateKey);
      const eta = (() => {
        if (!task.downloadSpeed || !task.totalLength) return '';
        const rem = task.totalLength - task.completedLength;
        const sec = rem / task.downloadSpeed;
        if (sec < 60) return `${Math.ceil(sec)}s`;
        if (sec < 3600) return `${Math.ceil(sec / 60)}m`;
        return `${(sec / 3600).toFixed(1)}h`;
      })();

      const card = createTaskCard(task, { name, stateKey, pct, showProgress, eta, canViewInGopeed });
      taskList.appendChild(card);
      const icon = card.querySelector('.task-icon img');
      if (icon) icon.addEventListener('error', handleTaskIconError);
      card.querySelectorAll('[data-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const reveal = btn.dataset.action === 'motrix-reveal';
          if (reveal || btn.dataset.action === 'gopeed-view') {
            const fallback = reveal
              ? popupAppT('motrixRevealFailed', undefined, '无法定位下载文件')
              : popupAppT('cannotLaunchGopeed', undefined, '无法唤起 Gopeed');
            btn.disabled = true;
            const originalText = btn.textContent;
            btn.textContent = popupAppT('opening', undefined, '打开中…');
            const message = reveal ? { type: 'REVEAL_MOTRIX_TASK', gid: btn.dataset.gid } : { type: 'OPEN_GOPEED_VIEW' };
            chrome.runtime.sendMessage(message, (res) => {
              const runtimeError = chrome.runtime.lastError?.message;
              if (runtimeError || !res?.ok) {
                const noResponse = reveal && !res && (!runtimeError || /went out of scope|message port closed|receiving end does not exist/i.test(runtimeError));
                const detail = noResponse
                  ? popupAppT('motrixRevealNoResponse', undefined, '扩展后台未响应，请重新加载 Downlink 后再试。')
                  : runtimeError || res?.error || fallback;
                showToast(popupAppT(
                  'openFailed',
                  [detail],
                  `打开失败：${detail}`
                ));
              }
              setTimeout(() => {
                btn.disabled = false;
                btn.textContent = originalText;
              }, 500);
            });
            return;
          }
          const msgMap = { pause: 'PAUSE_TASK', resume: 'RESUME_TASK', remove: 'REMOVE_TASK' };
          const message = { type: msgMap[btn.dataset.action], gid: btn.dataset.gid };
          if (task.provider !== 'motrix') {
            chrome.runtime.sendMessage(message);
            return;
          }
          if (motrixTaskActionsInFlight.has(task.gid)) return;
          motrixTaskActionsInFlight.add(task.gid);
          btn.disabled = true;
          chrome.runtime.sendMessage(message, (res) => {
            const error = chrome.runtime.lastError?.message || res?.error;
            motrixTaskActionsInFlight.delete(task.gid);
            if (error || !res?.ok) {
              showToast(error || popupAppT('taskControlFailed', undefined, '无法更改下载任务状态'));
            }
            if (currentState.tasks[task.gid]) renderTasks(currentState.tasks, currentState.pending);
            else btn.disabled = false;
          });
        });
      });
    });

  document.getElementById('fSpeed').textContent = fmtSpeed(totalSpeed);
  const footerStats = document.getElementById('footerStatsLabel');
  if (footerStats) footerStats.textContent = popupAppT('footerStats', [activeCount, doneCount], `活跃 ${activeCount} · 完成 ${doneCount}`);
}

function sendRuntimeMessageWithTimeout(message, timeoutMs = MEDIA_MESSAGE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result || null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      chrome.runtime.sendMessage(message, (result) => {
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

async function flushMediaMetadataBatch() {
  mediaMetadataBatchTimer = null;
  const entries = Array.from(mediaMetadataBatchQueue.values());
  mediaMetadataBatchQueue.clear();
  if (!entries.length) return;

  const startEntries = () => entries.forEach((entry) => entry.start());
  const result = await sendRuntimeMessageWithTimeout({
    type: 'PREPARE_MEDIA_METADATA_BATCH',
    ids: entries.map((entry) => entry.item.id),
  });
  if (result?.ok) {
    startEntries();
    return;
  }
  await Promise.all(entries.map(async (entry) => {
    await sendRuntimeMessageWithTimeout({ type: 'PREPARE_MEDIA_METADATA', id: entry.item.id });
    entry.start();
  }));
}

function queueMediaMetadataProbe(entry) {
  mediaMetadataBatchQueue.set(entry.item.id, entry);
  if (mediaMetadataBatchTimer) return;
  mediaMetadataBatchTimer = setTimeout(flushMediaMetadataBatch, 16);
}

function isSafariPopupRuntime() {
  try {
    return String(chrome.runtime?.getURL?.('') || '').startsWith('safari-web-extension://');
  } catch {
    return false;
  }
}

function probeMediaMetadataInMainWorld(resourceUrl) {
  return new Promise((resolve) => {
    let settled = false;
    let hlsFallback = null;
    async function probeHlsInitDimensions(lines, playlistUrl, parseMp4) {
      const limit = 256 * 1024;
      const map = [...lines].reverse().find((line) => /^#EXT-X-MAP:/i.test(line));
      if (!map) return {};
      const attributes = map.slice(map.indexOf(':') + 1);
      const uri = attributes.match(/(?:^|,)\s*URI="([^"]+)"/i)?.[1];
      if (!uri) return {};
      // An explicit BYTERANGE can point to an init section inside a larger file.
      // Never guess an implicit offset or read the complete media object.
      const hasRange = /(?:^|,)\s*BYTERANGE\s*=/i.test(attributes);
      const range = attributes.match(/(?:^|,)\s*BYTERANGE="(\d+)@(\d+)"/i);
      const length = range ? Number(range[1]) : 0;
      const start = range ? Number(range[2]) : 0;
      const end = range ? start + length - 1 : limit - 1;
      if (hasRange && (!range || length < 1 || length > limit || !Number.isSafeInteger(end))) return {};

      let controller;
      let timer;
      let reader;
      try {
        const playlist = new URL(playlistUrl);
        const init = new URL(uri, playlist);
        if (!/^https?:$/.test(init.protocol) || init.origin !== playlist.origin ||
            init.username || init.password) return {};
        controller = new AbortController();
        timer = setTimeout(() => controller.abort(), 2200);
        const response = await fetch(init.href, {
          headers: { Range: 'bytes=' + start + '-' + end },
          credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok || !response.body?.getReader || (range && response.status !== 206)) return {};
        reader = response.body.getReader();
        const bytes = new Uint8Array(range ? length : limit);
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (size + value.byteLength > bytes.byteLength) return {};
          bytes.set(value, size);
          size += value.byteLength;
        }
        if (range && size !== length) return {};
        const { width, height } = parseMp4(bytes.buffer.slice(0, size));
        return width > 0 && height > 0 ? { width, height } : {};
      } catch {
        return {};
      } finally {
        clearTimeout(timer);
        controller?.abort();
        if (reader) { try { void reader.cancel().catch(() => {}); } catch {} }
      }
    }
    async function probeBilibiliLiveVariant(variantUrls, playlistUrl, parseMp4) {
      // Some Bilibili live masters contain a single CDN handoff without a
      // RESOLUTION attribute. Do not guess a rendition or follow arbitrary hosts.
      if (globalThis.location?.hostname !== 'live.bilibili.com' || variantUrls.length !== 1) return {};
      const isBilibiliCDN = (host) => /(?:^|\.)bilivideo\.(?:com|cn)$/i.test(host);
      const readLimit = 64 * 1024;
      let controller;
      let timer;
      let reader;
      try {
        const playlist = new URL(playlistUrl);
        const variant = new URL(variantUrls[0], playlist);
        if (playlist.protocol !== 'https:' || playlist.port || !isBilibiliCDN(playlist.hostname) ||
            variant.protocol !== 'https:' || variant.username || variant.password || variant.port ||
            !(isBilibiliCDN(variant.hostname) || /\.v\.smtcdns\.net$/i.test(variant.hostname)) ||
            variant.href === playlist.href) return {};
        controller = new AbortController();
        timer = setTimeout(() => controller.abort(), 2200);
        const response = await fetch(variant.href, {
          headers: { Range: 'bytes=0-' + (readLimit - 1) },
          credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok || !response.body?.getReader) return {};
        reader = response.body.getReader();
        const bytes = new Uint8Array(readLimit);
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (size + value.byteLength > readLimit) return {};
          bytes.set(value, size);
          size += value.byteLength;
        }
        const manifest = new TextDecoder().decode(bytes.subarray(0, size));
        if (!/^\s*#EXTM3U\b/i.test(manifest) || !/^#EXTINF:/mi.test(manifest) ||
            /^#EXT-X-(?:STREAM-INF:|ENDLIST\s*$|PLAYLIST-TYPE\s*:\s*VOD\s*$)/mi.test(manifest)) return {};
        clearTimeout(timer);
        const dimensions = await probeHlsInitDimensions(
          manifest.split(/\r?\n/).map((line) => line.trim()), variant.href, parseMp4);
        return { isLive: true, duration: 0, ...dimensions };
      } catch {
        return {};
      } finally {
        clearTimeout(timer);
        controller?.abort();
        if (reader) { try { void reader.cancel().catch(() => {}); } catch {} }
      }
    }
    function parseMp4Metadata(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let width = 0;
    let height = 0;
    let duration = 0;
    let movieTimescale = 0;
    let movieFragmentDuration = 0;
    const readUint64 = (offset) => {
      if (offset + 8 > view.byteLength) return 0;
      return view.getUint32(offset) * 4294967296 + view.getUint32(offset + 4);
    };
    const readBoxDuration = (index) => {
      const version = bytes[index + 4];
      const timescaleOffset = index + (version === 1 ? 28 : 16);
      const durationOffset = index + (version === 1 ? 32 : 20);
      if (durationOffset + (version === 1 ? 8 : 4) > bytes.length) return null;
      const timescale = view.getUint32(timescaleOffset);
      const value = version === 1 ? readUint64(durationOffset) : view.getUint32(durationOffset);
      if (!timescale || !value || value === 0xffffffff) return null;
      return { seconds: value / timescale, timescale };
    };
    for (let index = 0; index + 100 < bytes.length; index += 1) {
      const isMvhd = bytes[index] === 0x6d && bytes[index + 1] === 0x76 &&
        bytes[index + 2] === 0x68 && bytes[index + 3] === 0x64;
      const isMdhd = bytes[index] === 0x6d && bytes[index + 1] === 0x64 &&
        bytes[index + 2] === 0x68 && bytes[index + 3] === 0x64;
      if (isMvhd || isMdhd) {
        if (isMvhd) {
          const timescaleOffset = index + (bytes[index + 4] === 1 ? 28 : 16);
          if (timescaleOffset + 4 <= bytes.length) movieTimescale = view.getUint32(timescaleOffset);
        }
        const parsed = readBoxDuration(index);
        if (parsed) {
          duration = Math.max(duration, parsed.seconds);
        }
      }
      const isMehd = bytes[index] === 0x6d && bytes[index + 1] === 0x65 &&
        bytes[index + 2] === 0x68 && bytes[index + 3] === 0x64;
      if (isMehd && index + 16 <= bytes.length) {
        movieFragmentDuration = bytes[index + 4] === 1
          ? readUint64(index + 8)
          : view.getUint32(index + 8);
      }
      const isSidx = bytes[index] === 0x73 && bytes[index + 1] === 0x69 &&
        bytes[index + 2] === 0x64 && bytes[index + 3] === 0x78;
      if (isSidx && index + 32 <= bytes.length) {
        const version = bytes[index + 4];
        const timescale = view.getUint32(index + 12);
        const referenceCountOffset = index + (version === 1 ? 34 : 26);
        const entriesOffset = referenceCountOffset + 2;
        if (timescale && entriesOffset <= bytes.length) {
          const referenceCount = view.getUint16(referenceCountOffset);
          let totalDuration = 0;
          for (let entry = 0; entry < referenceCount; entry += 1) {
            const entryOffset = entriesOffset + entry * 12;
            if (entryOffset + 12 > bytes.length) break;
            totalDuration += view.getUint32(entryOffset + 4);
          }
          if (totalDuration) duration = Math.max(duration, totalDuration / timescale);
        }
      }
      if (bytes[index] !== 0x74 || bytes[index + 1] !== 0x6b ||
          bytes[index + 2] !== 0x68 || bytes[index + 3] !== 0x64) continue;
      const dimensionOffset = bytes[index + 4] === 1 ? 92 : 80;
      if (index + dimensionOffset + 8 > bytes.length) continue;
      const trackWidth = Math.round(view.getUint32(index + dimensionOffset) / 65536);
      const trackHeight = Math.round(view.getUint32(index + dimensionOffset + 4) / 65536);
      // Audio tracks have zero dimensions; preserve the video track's size.
      if (trackWidth > 0 && trackHeight > 0 && trackWidth * trackHeight > width * height) {
        width = trackWidth;
        height = trackHeight;
      }
    }
    if (!duration && movieTimescale && movieFragmentDuration) {
      duration = movieFragmentDuration / movieTimescale;
    }
      return { width, height, duration };
    }
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { xhr.abort(); } catch {}
      resolve(result);
    };
    const timeout = setTimeout(() => finish(hlsFallback || { ok: false, error: 'metadata-timeout' }), 12000);
    const xhr = new XMLHttpRequest();
    try {
      xhr.open('GET', resourceUrl, true);
      xhr.responseType = 'arraybuffer';
      xhr.setRequestHeader('Range', 'bytes=0-2097151');
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300 || !(xhr.response instanceof ArrayBuffer)) {
          finish({ ok: false, error: `metadata-http-${xhr.status}` });
          return;
        }
        if (xhr.response.byteLength > 2097152) {
          finish({ ok: false, error: 'metadata-range-oversized' });
          return;
        }
        let manifest = '';
        try {
          manifest = new TextDecoder('utf-8').decode(new Uint8Array(xhr.response));
        } catch {}
        if (/^\s*#EXTM3U\b/i.test(manifest)) {
          const lines = manifest.split(/\r?\n/).map((line) => line.trim());
          const variantUrls = [];
          for (let index = 0; index < lines.length; index += 1) {
            if (!/^#EXT-X-STREAM-INF:/i.test(lines[index])) continue;
            const relativeUrl = lines.slice(index + 1).find((line) => line && !line.startsWith('#'));
            if (!relativeUrl) continue;
            try { variantUrls.push(new URL(relativeUrl, xhr.responseURL || resourceUrl).href); } catch {}
          }
          const resolutions = Array.from(manifest.matchAll(/\bRESOLUTION\s*=\s*(\d+)x(\d+)/gi))
            .map((match) => ({ width: Number(match[1]) || 0, height: Number(match[2]) || 0 }))
            .filter(({ width, height }) => width > 0 && height > 0)
            .sort((a, b) => (b.width * b.height) - (a.width * a.height));
          const bestResolution = resolutions[0] || { width: 0, height: 0 };
          const durations = Array.from(manifest.matchAll(/^#EXTINF:([0-9]+(?:\.[0-9]+)?)/gmi));
          if (durations.length || bestResolution.width || variantUrls.length) {
            const liveState = durations.length
              ? { isLive: !/^#EXT-X-ENDLIST\s*$/mi.test(manifest) && !/^#EXT-X-PLAYLIST-TYPE\s*:\s*VOD\s*$/mi.test(manifest) }
              : {};
            // A live media playlist lists only its rolling segment window.
            const duration = liveState.isLive === true ? 0 : durations.reduce((total, match) => total + Number(match[1] || 0), 0);
            hlsFallback = { ok: true, ...bestResolution, duration, ...liveState, variantUrls, kind: 'video' };
            if (durations.length && !bestResolution.width) {
              void probeHlsInitDimensions(lines, xhr.responseURL || resourceUrl, parseMp4Metadata)
                .then((dimensions) => finish({ ...hlsFallback, ...dimensions }));
            } else if (!bestResolution.width && variantUrls.length === 1) {
              void probeBilibiliLiveVariant(variantUrls, xhr.responseURL || resourceUrl, parseMp4Metadata)
                .then((metadata) => finish({ ...hlsFallback, ...metadata }));
            } else {
              finish(hlsFallback);
            }
            return;
          }
        }
        const { width, height, duration } = parseMp4Metadata(xhr.response);
        if (!width && !height && !duration) {
          finish({ ok: false, error: 'metadata-not-found' });
          return;
        }
        finish({ ok: true, width, height, duration, kind: width && height ? 'video' : 'audio' });
      };
      xhr.onerror = () => finish({ ok: false, error: 'metadata-load-failed' });
      xhr.send();
    } catch (error) {
      finish({ ok: false, error: error?.message || 'metadata-load-failed' });
    }
  });
}

function isFlvMedia(item) {
  return globalThis.PopupUI?.isFlvMedia(item) === true;
}

function probeMediaMetadataInSourceTab(item, timeoutMs = 12500, probeFlv = false) {
  const tabId = Number.isInteger(item?.tabId) ? item.tabId : currentTabId;
  if (!Number.isInteger(tabId)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result?.ok ? result : null);
    };
    const timeout = setTimeout(() => finish(null), timeoutMs);
    if (!probeFlv && chrome.scripting?.executeScript) {
      try {
        chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: probeMediaMetadataInMainWorld,
          args: [item.resourceUrl],
        }, (results) => {
          if (chrome.runtime.lastError) {
            finish(null);
            return;
          }
          finish(results?.[0]?.result || null);
        });
        return;
      } catch {}
    }
    if (!chrome.tabs?.sendMessage) {
      finish(null);
      return;
    }
    try {
      chrome.tabs.sendMessage(tabId, {
        type: 'PROBE_MEDIA_METADATA_IN_PAGE',
        resourceUrl: item.resourceUrl,
        kind: item.kind,
        streamProtocol: item.streamProtocol,
        ...(probeFlv ? { probeFlv: true } : {}),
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

function loadMediaMetadata(item, card) {
  if (!item?.id || mediaMetadataLoads.has(item.id)) return;
  mediaMetadataLoads.add(item.id);
  const tagName = item.kind === 'audio' ? 'audio' : 'video';
  const mediaEl = document.createElement(tagName);
  let batchEntry = null;
  let cleanupTimer = null;
  let cleanedUp = false;
  const clearMetadataRule = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (cleanupTimer) clearTimeout(cleanupTimer);
    chrome.runtime.sendMessage({ type: 'CLEAR_MEDIA_METADATA', id: item.id }, () => {});
  };
  const removeMediaEl = () => {
    mediaMetadataLoads.delete(item.id);
    if (mediaMetadataBatchQueue.get(item.id) === batchEntry) {
      mediaMetadataBatchQueue.delete(item.id);
    }
    clearMetadataRule();
    mediaEl.remove();
  };
  const markMetadataFailed = () => {
    const resolutionEl = card.querySelector('.media-resolution');
    if (resolutionEl) resolutionEl.textContent = popupAppT('mediaResolutionUnavailable', undefined, '无法识别分辨率');
    chrome.runtime.sendMessage({
      type: 'UPDATE_MEDIA_METADATA',
      id: item.id,
      metadataFailed: true,
    }, () => {});
    removeMediaEl();
  };
  mediaEl.preload = 'metadata';
  mediaEl.style.position = 'absolute';
  mediaEl.style.width = '1px';
  mediaEl.style.height = '1px';
  mediaEl.style.opacity = '0';
  mediaEl.muted = true;
  mediaEl.addEventListener('loadedmetadata', () => {
    if (rayburstMergeTrackType(item) === 'audio' || item.kind === 'video' || item.kind === 'media') {
      const width = mediaEl.videoWidth || 0;
      const height = mediaEl.videoHeight || 0;
      const inferredKind = inferMediaKindFromMetadata(item, { loaded: true, width, height });
      const duration = mediaEl.duration;
      const liveState = duration === Infinity
        ? { isLive: true }
        : Number.isFinite(duration) && duration > 0 ? { isLive: false } : {};
      const resolutionEl = card.querySelector('.media-resolution');
      if (resolutionEl && width && height) resolutionEl.textContent = `${width}×${height}`;
      chrome.runtime.sendMessage({
        type: 'UPDATE_MEDIA_METADATA',
        id: item.id,
        width,
        height,
        kind: inferredKind,
        duration: Number.isFinite(duration) ? duration : 0,
        ...liveState,
        metadataFailed: false,
      });
    }
    removeMediaEl();
  }, { once: true });
  mediaEl.addEventListener('error', markMetadataFailed, { once: true });
  card.appendChild(mediaEl);
  cleanupTimer = setTimeout(markMetadataFailed, 15000);
  batchEntry = {
    item,
    start() {
      if (!cleanedUp) mediaEl.src = item.resourceUrl;
    },
  };
  if (isFlvMedia(item)) {
    probeMediaMetadataInSourceTab(item, 4000, true).then((result) => {
      if (cleanedUp) return;
      if (!result?.width || !result?.height) {
        markMetadataFailed();
        return;
      }
      const resolutionEl = card.querySelector('.media-resolution');
      if (resolutionEl) resolutionEl.textContent = `${result.width}×${result.height}`;
      chrome.runtime.sendMessage({
        type: 'UPDATE_MEDIA_METADATA',
        id: item.id,
        width: result.width,
        height: result.height,
        kind: 'video',
        metadataFailed: false,
        metadataProbed: true,
      }, () => {});
      removeMediaEl();
    });
    return;
  }
  const sourcePageProbePreferred = isSafariPopupRuntime() ||
    item.streamProtocol === 'hls' ||
    /\.m3u8(?:[?#\s]|$)/i.test(`${item.resourceUrl || ''} ${item.filename || ''}`);
  if (sourcePageProbePreferred) {
    probeMediaMetadataInSourceTab(item).then((result) => {
      if (cleanedUp) return;
      if (!result) {
        queueMediaMetadataProbe(batchEntry);
        return;
      }
      const width = Number(result.width) || 0;
      const height = Number(result.height) || 0;
      const inferredKind = item.streamProtocol
        ? inferMediaKindFromMetadata(item, { loaded: true, width, height })
        : result.kind || inferMediaKindFromMetadata(item, { loaded: true, width, height });
      const duration = Number(result.duration) || 0;
      const liveState = typeof result.isLive === 'boolean'
        ? { isLive: result.isLive }
        : result.duration === Infinity
          ? { isLive: true }
          : Number.isFinite(result.duration) && result.duration > 0 ? { isLive: false } : {};
      const resolutionEl = card.querySelector('.media-resolution');
      if (resolutionEl && width && height) resolutionEl.textContent = `${width}×${height}`;
      chrome.runtime.sendMessage({
        type: 'UPDATE_MEDIA_METADATA',
        id: item.id,
        width,
        height,
        kind: inferredKind,
        duration,
        ...liveState,
        variantUrls: Array.isArray(result.variantUrls) ? result.variantUrls : undefined,
        metadataFailed: false,
      }, () => {});
      removeMediaEl();
    });
    return;
  }
  queueMediaMetadataProbe(batchEntry);
}

function refreshMediaCardTitles(media) {
  const byId = new Map(media.map((item) => [item.id, item]));
  const list = document.getElementById('mediaList');
  for (const card of list?.children || []) {
    const item = byId.get(card.dataset.mediaId);
    if (!item) continue;
    const filename = getMediaDisplayFilename(item);
    const name = card.querySelector('.media-name');
    if (name) {
      name.textContent = filename;
      name.title = filename;
    }
    const checkbox = card.querySelector('[data-select-media-id]');
    checkbox?.setAttribute('aria-label', `${popupAppT('mergeWithRayburst', undefined, '合并下载')}：${filename}`);
  }
  const hoverItem = byId.get(mediaHoverPreviewState.itemId);
  const hoverTitle = mediaHoverPreviewState.popover?.querySelector?.('.media-hover-preview-title');
  if (hoverItem && hoverTitle) hoverTitle.textContent = getMediaDisplayFilename(hoverItem);
}

function getSniffingOffLabel() {
  return !currentConfig.autoCapture
    ? popupAppT('sniffingResumeBlockedByCaptureOff', undefined, '请在顶部启用扩展后使用媒体嗅探')
    : popupAppT('mediaSniffingOff', undefined, '媒体嗅探已关闭，点击恢复按钮即可开启');
}

function getYouTubePageTitle() {
  return (currentTabTitle || '').replace(/\s+-\s+YouTube$/, '').trim();
}

function renderYouTubePage(page) {
  const card = document.getElementById('youtubePageMedia');
  if (!card) return;
  card.hidden = !page || !globalThis.BackgroundShared.supportsYouTubePageDownload(currentConfig.downloaderType);
  if (card.hidden) return;
  const title = document.getElementById('youtubePageTitle');
  title.textContent = getYouTubePageTitle() || page.url;
  title.title = title.textContent;
  const typeLabels = {
    video: popupAppT('youTubeVideo', undefined, 'YouTube 视频'),
    shorts: 'YouTube Shorts',
    playlist: popupAppT('youTubePlaylist', undefined, 'YouTube 播放列表'),
  };
  document.getElementById('youtubePageType').textContent = typeLabels[page.type];
  document.getElementById('youtubePageUrl').textContent = page.url;
  const button = document.getElementById('sendYouTubePageBtn');
  button.disabled = button.dataset.sending === 'true';
  if (!button.disabled) {
    button.textContent = popupAppT('sendYouTubePage', [getDownloaderName(currentConfig)], '发送到 $1');
  }
}

document.getElementById('copyYouTubePageBtn')?.addEventListener('click', async () => {
  const page = globalThis.BackgroundShared?.getYouTubePage(currentTabUrl);
  if (!page) return;
  const copied = await copyText(page.url);
  showToast(copied ? popupAppT('copySuccess', undefined, '已复制媒体链接') : popupAppT('copyFailed', undefined, '复制失败'));
});

document.getElementById('sendYouTubePageBtn')?.addEventListener('click', (event) => {
  const page = globalThis.BackgroundShared?.getYouTubePage(currentTabUrl);
  const downloaderType = currentConfig.downloaderType;
  if (!page || !globalThis.BackgroundShared.supportsYouTubePageDownload(downloaderType)) return;
  const downloaderLabel = getDownloaderName(currentConfig);
  const button = event.currentTarget;
  if (button.dataset.sending === 'true') return;
  button.dataset.sending = 'true';
  button.disabled = true;
  button.textContent = popupAppT('sending', undefined, '发送中…');
  chrome.runtime.sendMessage({
    type: 'ADD_URL',
    url: page.url,
    youTubePage: true,
    sourceTabId: currentTabId,
    downloaderType,
    ...(downloaderType === 'fluxdown' && page.type !== 'playlist' ? { filename: getYouTubePageTitle() } : {}),
  }, (res) => {
    const error = chrome.runtime.lastError?.message || res?.error;
    delete button.dataset.sending;
    renderYouTubePage(globalThis.BackgroundShared?.getYouTubePage(currentTabUrl));
    if (res?.ok) {
      currentState.uiAlert = null;
      renderInlineAlert('mediaAlert');
      showToast(popupAppT('sent', undefined, '已发送'));
    } else {
      currentState.uiAlert = { type: 'downloader-error', downloaderLabel, message: error || '' };
      renderInlineAlert('mediaAlert', getUiAlertMessage(), { shake: true });
    }
  });
});

function renderMedia(mediaByTab, pausedTabs = [], mediaBlacklistBlockedTabs = []) {
  const listEl = document.getElementById('mediaList');
  const emptyEl = document.getElementById('mediaEmpty');
  const emptyImageEl = document.getElementById('mediaEmptyImage');
  const summaryEl = document.getElementById('mediaSummary');
  const mediaBadge = document.getElementById('mediaBadge');
  const mediaTab = document.getElementById('mediaTab');
  const toggleSniffingBtn = document.getElementById('toggleSniffingBtn');
  const clearMediaBtn = document.getElementById('clearMediaBtn');
  const addSiteToMediaBlacklistBtn = document.getElementById('addSiteToMediaBlacklistBtn');
  renderInlineAlert('mediaAlert');
  const youtubePage = globalThis.BackgroundShared?.getYouTubePage(currentTabUrl);
  renderYouTubePage(youtubePage);
  const showYouTubePage = Boolean(youtubePage && globalThis.BackgroundShared.supportsYouTubePageDownload(currentConfig.downloaderType));
  const captured = youtubePage || currentTabId == null ? [] : (mediaByTab?.[currentTabId] || []);
  const playerKey = globalThis.MediaAdapters.forPage(currentTabUrl)?.playerKey?.(currentTabUrl);
  const media = playerKey ? captured.filter(item => item.playerKey === playerKey) : captured;
  const mediaKey = `${currentConfig.downloaderType}:${buildMediaRenderKey(media)}:${JSON.stringify(media.map((item) => item.trackBasename || item.pageTitle))}`;
  const mediaCount = media.length + Number(showYouTubePage);
  const isBlacklistBlocked = currentTabId != null && mediaBlacklistBlockedTabs.includes(currentTabId);
  const blacklistBlockedLabel = popupAppT('mediaSniffingBlocked', undefined, '当前网站已在媒体嗅探黑名单中');
  const isPaused = currentTabId != null && pausedTabs.includes(currentTabId);
  const isSniffingOff = currentConfig.mediaSniffingEnabled !== true || !currentConfig.autoCapture;
  const sniffingOffLabel = getSniffingOffLabel();
  const isEffectivelyPaused = isSniffingOff || isPaused || isBlacklistBlocked;

  emptyEl.style.display = mediaCount ? 'none' : 'flex';
  if (emptyImageEl) {
    emptyImageEl.src = isBlacklistBlocked || isSniffingOff
      ? 'assets/empty-media-sniffing-disabled.png'
      : 'assets/empty-media.png';
  }
  if (showYouTubePage) {
    summaryEl.textContent = popupAppT('youTubePageLink', [getDownloaderName(currentConfig)], '页面链接 · 由 $1 解析');
  } else if (isBlacklistBlocked) {
    summaryEl.textContent = blacklistBlockedLabel;
  } else if (isSniffingOff) {
    summaryEl.textContent = sniffingOffLabel;
  } else if (isPaused) {
    summaryEl.textContent = popupAppT('sniffingPaused', undefined, '已暂停嗅探，直播资源不再刷新');
  } else {
    summaryEl.textContent = media.length
      ? popupAppT('currentTabMediaFound', [media.length], `当前标签页已发现 ${media.length} 个直链媒体资源`)
      : popupAppT('waitingMediaRequests', undefined, '等待页面发起音视频请求…');
  }
  mediaBadge.textContent = String(mediaCount);
  mediaBadge.style.display = mediaCount ? 'inline-block' : 'none';

  if (toggleSniffingBtn) {
    const pauseLabel = isEffectivelyPaused
      ? popupAppT('resumeSniffing', undefined, '恢复嗅探')
      : popupAppT('pauseSniffing', undefined, '暂停嗅探');
    toggleSniffingBtn.replaceChildren(getSniffingToggleIcon(isEffectivelyPaused));
    const label = isBlacklistBlocked ? blacklistBlockedLabel : (!currentConfig.autoCapture ? sniffingOffLabel : pauseLabel);
    toggleSniffingBtn.title = label;
    toggleSniffingBtn.disabled = Boolean(youtubePage) || isBlacklistBlocked || !currentConfig.autoCapture || currentTabId == null;
    if (typeof toggleSniffingBtn.setAttribute === 'function') {
      toggleSniffingBtn.setAttribute('aria-label', label);
    } else {
      toggleSniffingBtn.ariaLabel = label;
    }
    toggleSniffingBtn.classList.toggle('btn-primary', isEffectivelyPaused);
    toggleSniffingBtn.classList.toggle('btn-ghost', !isEffectivelyPaused);
  }
  if (clearMediaBtn) clearMediaBtn.disabled = Boolean(youtubePage) || isBlacklistBlocked;
  if (addSiteToMediaBlacklistBtn) {
    addSiteToMediaBlacklistBtn.disabled = Boolean(youtubePage) || currentTabId == null;
    addSiteToMediaBlacklistBtn.textContent = isBlacklistBlocked
      ? popupAppT('removeSiteFromMediaBlacklist', undefined, '从黑名单中删除')
      : popupAppT('addSiteToMediaBlacklist', undefined, '将本站加入黑名单');
  }
  if (mediaTab) {
    mediaTab.classList.toggle('disabled', isBlacklistBlocked && !showYouTubePage);
    mediaTab.title = isBlacklistBlocked && !showYouTubePage ? blacklistBlockedLabel : '';
  }

  const pendingCount = Object.values(currentState.pending || {}).length;
  const currentTab = document.querySelector('.tab.active')?.dataset.tab;
  if (shouldAutoSwitchToMediaPanel({
    mediaCount,
    previousMediaCount,
    pendingCount,
    currentTab,
    lastAutoSwitchedMediaCount,
  })) {
    lastAutoSwitchedMediaCount = mediaCount;
    switchTab('media');
  }
  previousMediaCount = mediaCount;
  updateRayburstMergeControls(media);
  syncPopupGlobals();

  if (mediaKey === lastRenderedMediaKey) return;
  lastRenderedMediaKey = mediaKey;
  syncPopupGlobals();

  const activeHoverItem = mediaHoverPreviewState.itemId
    ? media.find((item) => item.id === mediaHoverPreviewState.itemId)
    : null;
  if (!activeHoverItem || isFlvMedia(activeHoverItem)) {
    closeMediaHoverPreview();
  } else {
    const title = mediaHoverPreviewState.popover?.querySelector?.('.media-hover-preview-title');
    if (title) title.textContent = getMediaDisplayFilename(activeHoverItem);
  }
  listEl.replaceChildren();
  media.forEach((item) => {
    const iconSrc = getFileIcon({ name: item.filename, mime: item.mime, kind: item.kind });
    const durationText = mediaDurationLabel(item.duration);
    const resolutionText = item.kind === 'video' || item.kind === 'media' ? mediaResolutionLabel(item) : '';
    const displayFilename = getMediaDisplayFilename(item);
    const card = createMediaCard(item, { iconSrc, durationText, resolutionText, displayFilename });
    listEl.appendChild(card);
    if (mediaHoverPreviewState.itemId === item.id && mediaHoverPreviewState.popover) {
      positionMediaHoverPreview(card, mediaHoverPreviewState.popover);
    }
    const iconWrap = card.querySelector('.media-icon');
    if (!isSafariPopupRuntime() && !isFlvMedia(item)) {
      if (iconWrap) iconWrap.addEventListener('mouseenter', () => scheduleMediaHoverPreview(item, card));
      if (iconWrap) iconWrap.addEventListener('mouseleave', scheduleCloseMediaHoverPreview);
      card.addEventListener('mouseleave', scheduleCloseMediaHoverPreview);
    }
    const icon = card.querySelector('.media-icon img');
    if (icon) icon.addEventListener('error', handleTaskIconError);
    const selectCheckbox = card.querySelector('[data-select-media-id]');
    if (selectCheckbox) {
      selectCheckbox.addEventListener('change', () => {
        const currentMedia = currentState.media?.[currentTabId] || [];
        if (selectCheckbox.checked) {
          const selectedType = rayburstMergeTrackType(item);
          const currentItem = currentMedia.find((candidate) => candidate.id === item.id) || item;
          const opposite = currentMedia.find((candidate) => selectedRayburstMediaIds.has(candidate.id)
            && rayburstMergeTrackType(candidate) !== selectedType);
          const video = selectedType === 'video' ? currentItem : opposite;
          const audio = selectedType === 'audio' ? currentItem : opposite;
          if (video && audio && rayburstDurationsConflict(video, audio)) {
            selectCheckbox.checked = false;
            showToast(rayburstDurationConflictMessage());
            return;
          }
          rayburstMatchAnchorId = null;
          rayburstAutoCompanionId = null;
          for (const selectedId of selectedRayburstMediaIds) {
            const selectedItem = currentMedia.find((candidate) => candidate.id === selectedId);
            if (rayburstMergeTrackType(selectedItem) === selectedType) selectedRayburstMediaIds.delete(selectedId);
          }
          selectedRayburstMediaIds.add(item.id);
          if (selectedRayburstMediaIds.size === 1) rayburstMatchAnchorId = item.id;
        } else {
          rayburstMatchAnchorId = null;
          selectedRayburstMediaIds.delete(item.id);
          if (rayburstAutoCompanionId && rayburstAutoCompanionId !== item.id) {
            selectedRayburstMediaIds.delete(rayburstAutoCompanionId);
          }
          rayburstAutoCompanionId = null;
        }
        updateRayburstMergeControls(currentMedia);
        refreshRayburstPageTitle();
      });
    }

    const shouldProbeResolution = (item.kind === 'video' || item.kind === 'media') && (!item.width || !item.height);
    const shouldProbeDuration = supportsMediaMerge()
      && rayburstMergeTrackType(item) && !item.duration;
    if ((shouldProbeResolution || shouldProbeDuration) && !item.metadataFailed && !item.metadataProbed) {
      // Defer metadata loading slightly to allow initial UI paint and avoid
      // triggering many network requests during popup open.
      setTimeout(() => loadMediaMetadata(item, card), MEDIA_METADATA_LOAD_DELAY_MS);
    }

    const nameEl = card.querySelector('.media-name');
    const nameInput = card.querySelector('.media-name-input');
    const editNameBtn = card.querySelector('.media-name-edit');
    let editingOriginalName = displayFilename;
    const commitMediaName = ({ cancel = false } = {}) => {
      if (!nameEl || !nameInput) return getMediaDownloadFilename(item);
      const fallbackName = getMediaDownloadFilename(item);
      const nextName = cancel ? editingOriginalName : (nameInput.value.trim() || fallbackName);
      if (!cancel) mediaFilenameDrafts.set(item.id, nextName);
      nameEl.textContent = getMediaDisplayFilename(item);
      nameEl.title = nameEl.textContent;
      nameInput.value = nextName;
      nameInput.hidden = true;
      nameEl.hidden = false;
      return nextName;
    };
    const openMediaNameEditor = () => {
      if (!nameEl || !nameInput) return;
      editingOriginalName = getMediaDownloadFilename(item);
      nameInput.value = editingOriginalName;
      nameEl.hidden = true;
      nameInput.hidden = false;
      nameInput.focus();
      nameInput.select();
    };
    if (editNameBtn) {
      editNameBtn.addEventListener('click', () => {
        if (nameInput?.hidden === false) commitMediaName();
        else openMediaNameEditor();
      });
    }
    if (nameInput) {
      nameInput.addEventListener('blur', () => commitMediaName());
      nameInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          nameInput.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          commitMediaName({ cancel: true });
        }
      });
    }

    card.querySelector('[data-copy-url]').addEventListener('click', async (event) => {
      const copied = await copyText(event.currentTarget.dataset.copyUrl);
      showToast(copied ? popupAppT('copySuccess', undefined, '已复制媒体链接') : popupAppT('copyFailed', undefined, '复制失败'));
    });

    card.querySelector('[data-send-id]').addEventListener('click', (event) => {
      const btn = event.currentTarget;
      const filename = nameInput?.hidden === false ? commitMediaName() : getMediaDownloadFilename(item);
      const sendConfig = getTestConnectionConfig();
      const connectionConfig = sendConfig.downloaderType === 'motrixnext'
        ? { motrixNextPort: sendConfig.motrixNextPort, motrixNextSecret: sendConfig.motrixNextSecret }
        : undefined;
      btn.disabled = true;
      btn.textContent = popupAppT('sending', undefined, '发送中…');
      chrome.runtime.sendMessage({ type: 'ADD_MEDIA_TASK', downloaderType: sendConfig.downloaderType, id: btn.dataset.sendId, filename, connectionConfig }, (res) => {
        if (sendConfig.downloaderType !== currentConfig.downloaderType) return;
        if (res?.ok) {
          btn.textContent = popupAppT('sent', undefined, '已发送');
          showToast(popupAppT('mediaSentToDownloader', undefined, '媒体已发送到下载器'));
          setTimeout(() => {
            btn.disabled = false;
            btn.textContent = getSendLabel(currentConfig);
          }, 1200);
          if (currentConfig.downloaderType !== 'motrixnext') {
            setTimeout(() => { document.querySelector('[data-tab="tasks"]').click(); }, 300);
          }
        } else {
          btn.disabled = false;
          btn.textContent = getSendLabel(currentConfig);
          const downloaderLabel = getDownloaderName(currentConfig);
          currentState.uiAlert = {
            type: res?.unsupported ? 'unsupported' : res?.actionable ? 'downloader-error' : 'connection-failure',
            downloaderLabel,
            message: res?.error || '',
          };
          renderInlineAlert('mediaAlert', getUiAlertMessage(), { shake: true });
          syncPopupGlobals();
        }
      });
    });

    card.querySelector('.media-preview-toggle').addEventListener('click', (event) => {
      const btn = event.currentTarget;
      if (btn.disabled || isFlvMedia(item)) return;
      btn.disabled = true;
      const originalText = btn.textContent;
      btn.textContent = popupAppT('opening', undefined, '打开中…');
      openPreviewTab(item);
      setTimeout(() => {
        btn.disabled = false;
        btn.textContent = originalText;
      }, 400);
    });
  });
}

let hasLoadedBackgroundConfig = false;

function renderState(state) {
  if (state.config && !settingsController.isSaving()) {
    const nextConfig = normalizePopupConfig(state.config);
    if (!hasLoadedBackgroundConfig || JSON.stringify(nextConfig) !== JSON.stringify(savedConfig)) {
      applyLocaleFromConfig(nextConfig);
      loadSettings(nextConfig);
      hasLoadedBackgroundConfig = true;
    }
  }
  hiddenTaskGids = new Set(state.hiddenTaskGids || []);
  const media = state.mediaPatch
    ? { ...currentState.media, ...(state.media || {}) }
    : (state.media !== undefined ? state.media : currentState.media);
  currentState = {
    tasks: state.tasks || {},
    pending: state.pending || {},
    media,
    pausedTabs: state.pausedTabs || [],
    mediaBlacklistBlockedTabs: state.mediaBlacklistBlockedTabs || [],
    uiAlert: state.uiAlert || null,
  };
  syncPopupGlobals();
  renderTasks(currentState.tasks, currentState.pending);
  renderMedia(currentState.media, currentState.pausedTabs, currentState.mediaBlacklistBlockedTabs);
}

async function refreshAll() {
  const tab = await getCurrentTab();
  currentTabId = tab?.id ?? null;
  currentTabTitle = tab?.title || '';
  currentTabUrl = tab?.url || '';
  if (currentTabId != null && globalThis.MediaAdapters.forPage(currentTabUrl)?.createSession) {
    chrome.tabs.sendMessage(currentTabId, { type: 'SYNC_MEDIA_PLAYER' }, { frameId: 0 }, () => {
      void chrome.runtime.lastError;
    });
  }
  lastRenderedMediaKey = '';
  previousMediaCount = 0;
  lastAutoSwitchedMediaCount = 0;
  syncPopupGlobals();
  chrome.runtime.sendMessage({ type: 'GET_STATE', tabId: currentTabId }, (res) => {
    if (!res) return;
    const config = normalizePopupConfig(res.config);
    renderState({ ...res, config });
    refreshRayburstPageTitle();
  });
}

const settingsController = popupSettings.createSettingsController({
  defaultCaptureExtensions: POPUP_DEFAULT_CAPTURE_EXTENSIONS,
  defaultMediaSniffingBlacklist: POPUP_DEFAULT_MEDIA_SNIFFING_BLACKLIST,
  defaultDownloadInterceptionBlacklist: POPUP_DEFAULT_DOWNLOAD_INTERCEPTION_BLACKLIST,
  hideSmallDownloadSettings: isSafariPopupRuntime(),
  getCurrentConfig: () => currentConfig,
  setCurrentConfig: (next) => { currentConfig = next; },
  getSavedConfig: () => savedConfig,
  setSavedConfig: (next) => { savedConfig = next; },
  getCurrentState: () => currentState,
  getLoading: () => isLoadingSettings,
  setLoading: (next) => { isLoadingSettings = next; },
  getAutoSaveTimer: () => autoSaveTimer,
  setAutoSaveTimer: (next) => { autoSaveTimer = next; },
  getSaveFeedbackTimer: () => saveFeedbackTimer,
  setSaveFeedbackTimer: (next) => { saveFeedbackTimer = next; },
  syncGlobals: syncPopupGlobals,
  updateSettingsVisibility,
  updateDynamicLabels,
  renderTasks,
  requestAutoConnectionCheck,
  onDownloaderChange,
  showToast,
});

const {
  collectSettingsFromForm,
  loadSettings,
  persistSettings,
  scheduleAutoSave,
} = settingsController;

document.getElementById('headerLogo').addEventListener('error', (event) => {
  const logo = event.currentTarget;
  if (!logo || logo.src.endsWith(DEFAULT_HEADER_LOGO)) return;
  logo.dataset.currentSrc = DEFAULT_HEADER_LOGO;
  logo.src = DEFAULT_HEADER_LOGO;
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((item) => item.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((panel) => panel.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`panel-${tab.dataset.tab}`).classList.add('active');
    updateDynamicLabels(currentConfig);
  });
});

settingsController.bindSettingsEvents();

document.getElementById('cfgLanguage').addEventListener('change', () => {
  const nextCfg = normalizePopupConfig(collectSettingsFromForm());
  currentConfig = { ...currentConfig, ...nextCfg };
  applyLocaleFromConfig(currentConfig);
  globalThis.syncLanguagePicker?.();
  updateDynamicLabels(currentConfig);
  renderTasks(currentState.tasks, currentState.pending);
  renderMedia(currentState.media, currentState.pausedTabs, currentState.mediaBlacklistBlockedTabs);
  syncPopupGlobals();
});

function onDownloaderChange(nextCfg) {
  currentState.uiAlert = null;
  renderInlineAlert('taskAlert', '');
  renderInlineAlert('mediaAlert', '');
  lastRenderedMediaKey = '';
  renderMedia(currentState.media, currentState.pausedTabs, currentState.mediaBlacklistBlockedTabs);
  syncPopupGlobals();
  autoConnectionCheckSettled = null;
  updateHeaderStatusDisplay({ cfg: nextCfg, state: 'checking', stat: null, message: '' });
  requestAutoConnectionCheck(nextCfg);
}

async function openShortcutSettings() {
  if (isSafariPopupRuntime()) return;

  try {
    const commandsApi = globalThis.browser?.commands || chrome.commands;
    if (typeof commandsApi?.openShortcutSettings === 'function') {
      await commandsApi.openShortcutSettings();
      showToast(popupAppT('shortcutSettingsOpened', undefined, '已打开浏览器扩展快捷键设置'));
      return;
    }
  } catch {}

  let url = 'chrome://extensions/shortcuts';
  try {
    const info = typeof chrome.runtime.getBrowserInfo === 'function'
      ? await chrome.runtime.getBrowserInfo()
      : null;
    if (/firefox/i.test(info?.name || '')) url = 'about:addons';
  } catch {}

  chrome.tabs.create({ url }, () => {
    if (chrome.runtime.lastError) {
      showToast(chrome.runtime.lastError.message || popupAppT('openFailed', [popupAppT('customizeShortcut', undefined, '自定义')], '打开失败：自定义'));
      return;
    }
    showToast(url === 'about:addons'
      ? popupAppT('shortcutSettingsOpenedFirefoxFallback', undefined, '已打开 Firefox 扩展管理页，可在齿轮菜单中管理扩展快捷键')
      : popupAppT('shortcutSettingsOpened', undefined, '已打开浏览器扩展快捷键设置'));
  });
}

document.getElementById('customizeShortcutBtn').addEventListener('click', async () => {
  await openShortcutSettings();
});

function getTestConnectionConfig() {
  return normalizePopupConfig(collectSettingsFromForm());
}

document.getElementById('testConnBtn').addEventListener('click', () => {
  const resultEl = document.getElementById('connResult');
  const testConfig = getTestConnectionConfig();
  updateHeaderStatusDisplay({ cfg: testConfig, state: 'checking' });
  resultEl.className = 'conn-result';
  resultEl.textContent = popupAppT('downloaderConnecting', ['Aria2'], 'Aria2 连接中…');
  resultEl.style.display = 'block';
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: testConfig }, (res) => {
    if (testConfig.downloaderType !== currentConfig.downloaderType) return;
    updateHeaderStatusDisplay({
      cfg: testConfig,
      state: res?.ok ? 'online' : 'offline',
      stat: res?.stat,
      message: res?.message || '',
    });
    if (res?.ok) {
      const stat = res.stat;
      resultEl.className = 'conn-result ok';
      resultEl.textContent = popupAppT('connectionSuccessStats', [stat?.numActive || 0, stat?.numWaiting || 0, stat?.numStopped || 0], `连接成功 — 活跃 ${stat?.numActive || 0} · 等待 ${stat?.numWaiting || 0} · 完成 ${stat?.numStopped || 0}`);
      return;
    }
    resultEl.className = 'conn-result fail';
    resultEl.textContent = getConnectionFailureMessage('Aria2');
  });
});

document.getElementById('testLauncherBtn').addEventListener('click', () => {
  const resultEl = document.getElementById('connResultLauncher');
  const testConfig = getTestConnectionConfig();
  updateHeaderStatusDisplay({ cfg: testConfig, state: 'checking' });
  resultEl.className = 'conn-result';
  resultEl.textContent = popupAppT('readInProgress', undefined, '读取中…');
  resultEl.style.display = 'block';
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: testConfig }, (res) => {
    if (testConfig.downloaderType !== currentConfig.downloaderType) return;
    updateHeaderStatusDisplay({
      cfg: testConfig,
      state: res?.ok ? 'online' : 'offline',
      stat: res?.stat,
      message: res?.message || '',
    });
    if (res?.ok) {
      resultEl.className = 'conn-result ok';
      resultEl.textContent = popupAppT('connectedEndpoint', [res.message || popupAppT('interfaceConfigured', undefined, '接口已配置')], `${res.message || '接口已配置'}`);
      return;
    }
    resultEl.className = 'conn-result fail';
    resultEl.textContent = getConnectionFailureMessage('AB DM');
  });
});

document.getElementById('testMotrixNextBtn').addEventListener('click', () => {
  const resultEl = document.getElementById('connResultMotrixNext');
  const testConfig = getTestConnectionConfig();
  updateHeaderStatusDisplay({ cfg: testConfig, state: 'checking' });
  resultEl.className = 'conn-result';
  resultEl.textContent = popupAppT('downloaderConnecting', ['Rayburst'], 'Rayburst 连接中…');
  resultEl.style.display = 'block';
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: testConfig }, (res) => {
    if (testConfig.downloaderType !== currentConfig.downloaderType) return;
    updateHeaderStatusDisplay({
      cfg: testConfig,
      state: res?.ok ? 'online' : 'offline',
      stat: res?.stat,
      message: res?.message || '',
    });
    if (res?.ok) {
      resultEl.className = 'conn-result ok';
      resultEl.textContent = popupAppT('connectedEndpoint', [res.message || popupAppT('motrixNextReady', undefined, 'Rayburst 已就绪')], `${res.message || 'Rayburst 已就绪'}`);
      return;
    }
    resultEl.className = 'conn-result fail';
    resultEl.textContent = getConnectionFailureMessage('Rayburst');
  });
});

document.getElementById('testGopeedBtn').addEventListener('click', () => {
  const resultEl = document.getElementById('connResultGopeed');
  const testConfig = getTestConnectionConfig();
  updateHeaderStatusDisplay({ cfg: testConfig, state: 'checking' });
  resultEl.className = 'conn-result';
  resultEl.textContent = popupAppT('downloaderConnecting', ['Gopeed'], 'Gopeed 连接中…');
  resultEl.style.display = 'block';
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: testConfig }, (res) => {
    if (testConfig.downloaderType !== currentConfig.downloaderType) return;
    updateHeaderStatusDisplay({
      cfg: testConfig,
      state: res?.ok ? 'online' : 'offline',
      stat: res?.stat,
      message: res?.message || '',
    });
    if (res?.ok) {
      resultEl.className = 'conn-result ok';
      resultEl.textContent = popupAppT('connectedEndpoint', [res.message || popupAppT('gopeedReady', undefined, 'Gopeed 已就绪')], `${res.message || 'Gopeed 已就绪'}`);
      return;
    }
    resultEl.className = 'conn-result fail';
    resultEl.textContent = getConnectionFailureMessage('Gopeed');
  });
});

document.getElementById('testFluxdownBtn')?.addEventListener('click', () => {
  const resultEl = document.getElementById('connResultFluxdown');
  const testConfig = getTestConnectionConfig();
  const signature = getConnectionCheckSignature(testConfig);
  updateHeaderStatusDisplay({ cfg: testConfig, state: 'checking' });
  resultEl.className = 'conn-result';
  resultEl.textContent = popupAppT('downloaderConnecting', ['FluxDown'], 'FluxDown 连接中…');
  resultEl.style.display = 'block';
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: testConfig }, (res) => {
    const failed = chrome.runtime.lastError || !res?.ok;
    if (getConnectionCheckSignature(getTestConnectionConfig()) !== signature) return;
    updateHeaderStatusDisplay({ cfg: testConfig, state: failed ? 'offline' : 'online', message: res?.message });
    resultEl.className = failed ? 'conn-result fail' : 'conn-result ok';
    resultEl.textContent = failed
      ? res?.error || getConnectionFailureMessage('FluxDown')
      : popupAppT('connectedEndpoint', [res.message], res.message);
  });
});

document.getElementById('testNeatdmBtn').addEventListener('click', () => {
  const resultEl = document.getElementById('connResultNeatdm');
  const testConfig = getTestConnectionConfig();
  updateHeaderStatusDisplay({ cfg: testConfig, state: 'checking' });
  resultEl.className = 'conn-result';
  resultEl.textContent = popupAppT('downloaderConnecting', ['NeatDM'], 'NeatDM 连接中…');
  resultEl.style.display = 'block';
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config: testConfig }, (res) => {
    if (testConfig.downloaderType !== currentConfig.downloaderType) return;
    updateHeaderStatusDisplay({
      cfg: testConfig,
      state: res?.ok ? 'online' : 'offline',
      stat: res?.stat,
      message: res?.message || '',
    });
    if (res?.ok) {
      resultEl.className = 'conn-result ok';
      resultEl.textContent = popupAppT('connectedEndpoint', [res.message || popupAppT('neatdmReady', undefined, 'NeatDM 已就绪')], `${res.message || 'NeatDM 已就绪'}`);
      return;
    }
    resultEl.className = 'conn-result fail';
    resultEl.textContent = getConnectionFailureMessage('NeatDM');
  });
});

document.getElementById('clearMediaBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'CLEAR_MEDIA', tabId: currentTabId }, () => {
    previousMediaCount = 0;
    lastAutoSwitchedMediaCount = 0;
    syncPopupGlobals();
    showToast(popupAppT('clearedCurrentPageMedia', undefined, '已清空当前页面媒体列表'));
  });
});

document.getElementById('rayburstMergeFormatButton')?.addEventListener('click', (event) => {
  event.stopPropagation();
  const picker = document.getElementById('rayburstMergeFormatPicker');
  const button = event.currentTarget;
  const open = !picker?.classList.contains('open');
  picker?.classList.toggle('open', open);
  button.setAttribute('aria-expanded', String(open));
});

document.getElementById('rayburstMergeFormatMenu')?.addEventListener('click', (event) => {
  const option = event.target.closest('.rayburst-format-option');
  if (!option) return;
  setRayburstMergeFormat(option.dataset.value);
  closeRayburstFormatPicker();
  document.getElementById('rayburstMergeFormatButton')?.focus();
});

document.addEventListener?.('click', closeRayburstFormatPicker);
document.getElementById('rayburstMergeFormatPicker')?.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeRayburstFormatPicker();
    document.getElementById('rayburstMergeFormatButton')?.focus();
  }
});

document.getElementById('mergeRayburstMediaBtn').addEventListener('click', async () => {
  const provider = currentConfig.downloaderType;
  if (rayburstMergeSubmitting || !supportsMediaMerge(provider)) return;
  const tabId = currentTabId;
  const media = currentTabId == null ? [] : (currentState.media?.[currentTabId] || []);
  const selected = media.filter((item) => selectedRayburstMediaIds.has(item.id));
  const video = selected.find((item) => rayburstMergeTrackType(item) === 'video');
  const audio = selected.find((item) => rayburstMergeTrackType(item) === 'audio');
  if (selected.length !== 2 || !video || !audio) {
    showToast(popupAppT('rayburstMergeSelectionHint', undefined, '请选择一条视频和一条音频'));
    return;
  }
  if (rayburstDurationsConflict(video, audio)) {
    showToast(rayburstDurationConflictMessage());
    return;
  }
  const filenameInput = document.getElementById('rayburstMergeFilename');
  const formatSelect = document.getElementById('rayburstMergeFormat');
  rayburstMergeSubmitting = true;
  updateRayburstMergeControls(media);
  if (filenameInput?.value === filenameInput?.dataset.defaultBasename) {
    await refreshRayburstPageTitle();
  }
  if (provider !== currentConfig.downloaderType || tabId !== currentTabId || !selected.every((item) => selectedRayburstMediaIds.has(item.id))) {
    rayburstMergeSubmitting = false;
    updateRayburstMergeControls(currentState.media?.[currentTabId] || []);
    return;
  }
  const latestMedia = currentState.media?.[tabId] || [];
  const latestVideo = latestMedia.find((item) => item.id === video.id);
  const latestAudio = latestMedia.find((item) => item.id === audio.id);
  if (latestVideo && latestAudio && rayburstDurationsConflict(latestVideo, latestAudio)) {
    rayburstMergeSubmitting = false;
    updateRayburstMergeControls(latestMedia);
    showToast(rayburstDurationConflictMessage());
    return;
  }
  const merge = {
    ids: selected.map((item) => item.id),
    filename: rayburstOutputBasename(filenameInput?.value) || rayburstDefaultMergeBasename(selected),
    format: formatSelect?.value === 'mkv' ? 'mkv' : 'mp4',
  };
  let message = { type: 'ADD_MOTRIX_MEDIA_MERGE', ...merge };
  if (provider === 'fluxdown') {
    const typedFilename = filenameInput?.value.trim() || '';
    const filename = /\.(mp4|mkv)$/i.test(typedFilename) ? typedFilename : merge.filename;
    message = { type: 'ADD_FLUXDOWN_MEDIA_MERGE', ids: merge.ids, filename };
  } else if (provider === 'motrixnext') {
    message = {
      type: 'ADD_RAYBURST_MEDIA_COLLECTION',
      ...merge,
      connectionConfig: {
        motrixNextPort: currentConfig.motrixNextPort,
        motrixNextSecret: currentConfig.motrixNextSecret,
      },
    };
  }
  chrome.runtime.sendMessage(message, (res) => {
    if (res?.ok) {
      selectedRayburstMediaIds.clear();
      if (filenameInput) filenameInput.dataset.videoId = '';
      document.querySelectorAll('[data-select-media-id]').forEach((checkbox) => { checkbox.checked = false; });
      const messages = {
        motrix: ['motrixMergeSent', '已发送到 Motrix 合并下载'],
        motrixnext: ['rayburstMergeSent', '已发送到 Rayburst 合并下载'],
        fluxdown: ['fluxdownMergeSent', '已发送到 FluxDown 合并下载'],
      };
      const [key, fallback] = messages[provider];
      showToast(popupAppT(key, undefined, fallback));
    } else {
      showToast(res?.error || popupAppT('sendToDownloaderFailed', undefined, '发送到下载器失败。'));
    }
    rayburstMergeSubmitting = false;
    updateRayburstMergeControls(currentState.media?.[currentTabId] || []);
  });
});

function openDownloaderTaskPage(page) {
  const url = chrome.runtime.getURL(page);
  chrome.tabs.create({ url }, () => {
    if (chrome.runtime.lastError) {
      showToast(chrome.runtime.lastError.message || popupAppT('openFailed', [popupAppT('openAria2Tasks', undefined, '任务管理')], `打开失败：${popupAppT('openAria2Tasks', undefined, '任务管理')}`));
    }
  });
}

document.getElementById('openAria2TasksBtn').addEventListener('click', () => {
  openDownloaderTaskPage('aria2-tasks.html');
});

document.getElementById('addSiteToMediaBlacklistBtn').addEventListener('click', (event) => {
  const button = event.currentTarget;
  const isBlacklistBlocked = currentState.mediaBlacklistBlockedTabs?.includes(currentTabId);
  button.disabled = true;
  chrome.runtime.sendMessage({
    type: isBlacklistBlocked ? 'REMOVE_SITE_FROM_MEDIA_BLACKLIST' : 'ADD_SITE_TO_MEDIA_BLACKLIST',
    tabId: currentTabId,
  }, (res) => {
    if (!res?.ok) {
      button.disabled = false;
      showToast(res?.error || popupAppT('mediaBlacklistSiteUnavailable', undefined, '当前页面无法加入媒体嗅探黑名单'));
      return;
    }
    showToast(isBlacklistBlocked
      ? popupAppT('siteRemovedFromMediaBlacklist', [res.hostname], `已将 ${res.hostname} 从媒体嗅探黑名单中删除`)
      : popupAppT('siteAddedToMediaBlacklist', [res.hostname], `已将 ${res.hostname} 加入媒体嗅探黑名单`));
  });
});

document.getElementById('toggleSniffingBtn').addEventListener('click', () => {
  if (currentState.mediaBlacklistBlockedTabs?.includes(currentTabId)) {
    showToast(popupAppT('sniffingResumeBlockedByBlacklist', undefined, '当前网站已在媒体嗅探黑名单中'));
    return;
  }
  const shouldResume = currentConfig.mediaSniffingEnabled !== true || currentState.pausedTabs?.includes(currentTabId);
  const msgType = shouldResume ? 'RESUME_MEDIA_SNIFFING' : 'PAUSE_MEDIA_SNIFFING';
  chrome.runtime.sendMessage({ type: msgType, tabId: currentTabId }, (res) => {
    if (res?.disabled) {
      showToast(res?.blacklisted
        ? popupAppT('sniffingResumeBlockedByBlacklist', undefined, '当前网站已在媒体嗅探黑名单中')
        : popupAppT('sniffingResumeBlockedByCaptureOff', undefined, '请在顶部启用扩展后使用媒体嗅探'));
      return;
    }
    if (!res?.ok) {
      showToast(popupAppT('sniffingToggleFailed', undefined, '无法更改媒体嗅探状态'));
      return;
    }
    showToast(shouldResume
      ? popupAppT('sniffingResumed', undefined, '已恢复嗅探')
      : popupAppT('sniffingPausedToast', undefined, '已暂停嗅探'));
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tabId !== currentTabId) return;
  if (changeInfo.status === 'loading') {
    bilibiliPlayerTracks.clear();
    rayburstTitleRequest++;
  }
  const nextUrl = changeInfo.url ?? tab?.url ?? currentTabUrl;
  const urlChanged = nextUrl !== currentTabUrl;
  const titleChanged = typeof changeInfo.title === 'string';
  if (!urlChanged && !titleChanged) return;
  const wasYouTubePage = globalThis.BackgroundShared?.getYouTubePage(currentTabUrl);
  currentTabUrl = nextUrl;
  currentTabTitle = changeInfo.title ?? tab?.title ?? '';
  if (wasYouTubePage || globalThis.BackgroundShared?.getYouTubePage(currentTabUrl) ||
      (urlChanged && globalThis.MediaAdapters.forPage(currentTabUrl)?.createSession)) {
    renderMedia(currentState.media, currentState.pausedTabs, currentState.mediaBlacklistBlockedTabs);
  } else {
    updateRayburstMergeControls(currentState.media?.[tabId] || []);
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'TASKS_UPDATE') return;
  const previousMedia = currentState.media?.[currentTabId];
  renderState(msg);
  const media = currentState.media?.[currentTabId];
  if (media === previousMedia) return;
  const hasUntitledCid = media?.some(item => bilibiliTrackCid(item) && !bilibiliTrackTitle(item));
  const canReadPlayerTracks = supportsMediaMerge() && rayburstPageUrl(currentTabUrl)?.hostname === 'www.bilibili.com';
  const previousUrls = new Set(canReadPlayerTracks ? previousMedia?.map(item => item.resourceUrl) : []);
  const hasNewTrack = canReadPlayerTracks && media?.some(item =>
    rayburstMergeTrackType(item) && !previousUrls.has(item.resourceUrl));
  if (hasUntitledCid || hasNewTrack) {
    refreshRayburstPageTitle();
  }
});

// Apply runtime-specific visibility before the deferred state refresh so Safari
// never briefly renders controls it cannot support.
updateSettingsVisibility(currentConfig.downloaderType);
applyLocaleFromConfig(currentConfig);
globalThis.syncLanguagePicker?.();
syncPopupGlobals();
// Defer heavy initialization to next animation frame so popup can paint quickly.
// In test (Node) environments `requestAnimationFrame` may be undefined —
// fall back to `setTimeout` to keep behavior consistent.
const _defer = (typeof requestAnimationFrame === 'function')
  ? (cb) => requestAnimationFrame(cb)
  : (cb) => setTimeout(cb, 0);
_defer(() => { setTimeout(() => refreshAll(), 0); });

// The native health check is read-only; it never launches a stopped host.
function initializeHostServiceStatus() {
  if (!isSafariPopupRuntime()) return;
  document.getElementById('safariSettingsGroup')?.classList.remove('settings-hidden');
  const banner = document.getElementById('hostServiceBanner');
  if (!banner) return;
  const label = document.getElementById('hostServiceLabel');
  const help = document.getElementById('hostServiceHelp');
  const retry = document.getElementById('hostServiceRetry');
  const notice = document.getElementById('hostServiceNotice');
  const english = !String(chrome.i18n?.getUILanguage?.() || navigator.language).startsWith('zh');
  retry.title = english ? 'Check again' : '重新检测';
  retry.setAttribute?.('aria-label', retry.title);
  let pending = false;
  async function check() {
    if (pending) return;
    pending = true;
    retry.disabled = true;
    banner.hidden = false;
    if (!banner.dataset.state) label.textContent = english ? 'Checking Downlink background service…' : '正在检测 Downlink 后台服务…';
    let timer;
    try {
      const status = await Promise.race([
        new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({ type: 'GET_HOST_SERVICE_STATUS' }, response => {
            const error = chrome.runtime.lastError;
            if (error) reject(new Error(error.message)); else resolve(response);
          });
        }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 3000); }),
      ]);
      render(status?.connected === true);
    } catch (_) { render(false); }
    finally { clearTimeout(timer); pending = false; retry.disabled = false; }
  }
  function render(connected) {
    banner.dataset.state = connected ? 'online' : 'offline';
    label.textContent = connected
      ? (english ? 'Downlink background service connected' : 'Downlink 后台服务已连接')
      : (english ? 'Cannot connect to Downlink background service' : '无法连接 Downlink 后台服务');
    if (notice) {
      notice.hidden = connected;
      notice.textContent = english ? 'Downlink service not running' : 'Downlink 后台服务未启动';
    }
    help.hidden = connected;
    help.textContent = english
      ? 'Open Downlink from Applications and start its background service to restore download capture.'
      : '请从「应用程序」打开 Downlink，启动后台服务以恢复下载接管。';
  }
  notice?.addEventListener('click', () => switchTab('settings'));
  retry.addEventListener('click', check);
  void check();
  const interval = setInterval(() => { if (!document.hidden) void check(); }, 5000);
  window.addEventListener('pagehide', () => clearInterval(interval), { once: true });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initializeHostServiceStatus, { once: true });
else initializeHostServiceStatus();

function initializeMotrixPairSettings() {
  const get = id => document.getElementById(id);
  if (!get('motrixPairSettings')) return;
  const send = (type, params = {}) => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...params }, result => {
      const error = chrome.runtime.lastError?.message || result?.error;
      if (!result?.ok) reject(new Error(error || 'Motrix request failed'));
      else resolve(result);
    });
  });
  get('motrixExtensionId').textContent = chrome.runtime.id || '';
  let busy = false;
  let refreshing = false;
  let submittedCode = false;
  let pairFeedbackTimer;
  function showPairFeedback(state = '') {
    const feedback = get('motrixPairFeedback');
    if (feedback.dataset.state === state) return;
    clearTimeout(pairFeedbackTimer);
    if (state === 'success') {
      pairFeedbackTimer = setTimeout(() => {
        submittedCode = false;
        showPairFeedback();
      }, 2250);
    }
    feedback.dataset.state = state;
    feedback.hidden = !state;
    get('motrixPairFeedbackText').textContent = state === 'success'
      ? popupAppT('motrixPairSucceeded', undefined, '配对成功')
      : state === 'verifying' ? popupAppT('motrixPairVerifying', undefined, '正在验证配对码…') : '';
  }
  function render(result) {
    get('motrixExtensionId').textContent = result.extensionId || chrome.runtime.id || '';
    const instances = get('motrixInstances');
    const selected = instances.value;
    const candidates = result.candidates || [];
    get('motrixInstancePicker').hidden = !candidates.length;
    const candidateKey = JSON.stringify(candidates);
    if (instances.dataset.candidates !== candidateKey) {
      instances.dataset.candidates = candidateKey;
      instances.replaceChildren(...candidates.map(({ port, appVersion }) => {
        const option = document.createElement('option');
        option.value = String(port);
        option.textContent = `Motrix ${appVersion} · ${port}`;
        return option;
      }));
      if (candidates.some(({ port }) => String(port) === selected)) instances.value = selected;
      globalThis.syncMotrixInstancePicker?.();
    }
    const pairing = !['connected', 'disconnected'].includes(result.state);
    get('motrixPair').disabled = pairing || result.state === 'connected' || !candidates.length;
    get('motrixDiscover').disabled = pairing;
    get('testMotrixBtn').disabled = pairing;
    get('motrixCodeForm').hidden = !result.needsCode;
    if (result.needsCode || result.state === 'disconnected') submittedCode = false;
    showPairFeedback(submittedCode ? (result.state === 'connected' ? 'success' : 'verifying') : '');
    if (!result.needsCode) get('motrixPairCode').value = '';
    if (result.error) get('motrixPairError').textContent = result.error;
  }
  const report = error => { get('motrixPairError').textContent = error.message; };
  async function refresh() {
    if (busy || refreshing || document.hidden || currentConfig.downloaderType !== 'motrix') return;
    refreshing = true;
    try {
      const result = await send('MOTRIX_STATUS');
      if (!busy) render(result);
    } catch (error) { report(error); }
    finally { refreshing = false; }
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    get('motrixPairError').textContent = '';
    try { await action(); } catch (error) { report(error); }
    finally { busy = false; }
    void refresh();
  }
  get('copyMotrixExtensionId').addEventListener('click', async () => {
    const id = get('motrixExtensionId').textContent;
    const copied = id && await copyText(id);
    showToast(copied
      ? popupAppT('motrixExtensionIdCopied', undefined, '已复制扩展 ID')
      : popupAppT('copyFailed', undefined, '复制失败'));
  });
  get('testMotrixBtn').addEventListener('click', () => run(async () => {
    const cfg = { ...getTestConnectionConfig(), downloaderType: 'motrix' };
    const result = get('connResultMotrix');
    result.className = 'conn-result';
    result.style.display = 'block';
    result.textContent = popupAppT('downloaderConnecting', ['Motrix'], 'Motrix 连接中…');
    updateHeaderStatusDisplay({ cfg, state: 'checking' });
    try {
      const { stat } = await send('TEST_CONNECTION', { config: cfg });
      result.className = 'conn-result ok';
      result.textContent = popupAppT('motrixConnected', undefined, '已连接');
      updateHeaderStatusDisplay({ cfg, state: 'online', stat });
    } catch (error) {
      result.className = 'conn-result fail';
      result.textContent = error.message || getConnectionFailureMessage('Motrix');
      updateHeaderStatusDisplay({ cfg, state: 'offline' });
    }
  }));
  get('motrixDiscover').addEventListener('click', () => run(async () => {
    const result = await send('MOTRIX_DISCOVER');
    render(result);
    if (!result.candidates.length) {
      get('motrixPairError').textContent = popupAppT('motrixNotFound', undefined, '未发现本机 Motrix，请启动 Motrix 并开启浏览器扩展集成。');
    }
  }));
  get('motrixPair').addEventListener('click', () => run(async () => {
    render(await send('MOTRIX_PAIR', { port: Number(get('motrixInstances').value) }));
  }));
  const codeInput = get('motrixPairCode');
  function submitPairingCode() {
    const code = codeInput.value.replace(/[\s\u2010-\u2015-]/g, '').toUpperCase();
    if (!/^[0-9A-TV-Z]{8}$/.test(code) || busy) return;
    void run(async () => {
      await send('MOTRIX_CODE', { code });
      submittedCode = true;
      codeInput.value = '';
      get('motrixCodeForm').hidden = true;
      showPairFeedback('verifying');
    });
  }
  codeInput.addEventListener('input', event => {
    if (!event.isComposing) submitPairingCode();
  });
  codeInput.addEventListener('compositionend', submitPairingCode);
  get('motrixCodeForm').addEventListener('submit', event => {
    event.preventDefault();
    submitPairingCode();
  });
  get('motrixCancel').addEventListener('click', () => run(async () => {
    await send('MOTRIX_DISCONNECT');
    codeInput.value = '';
  }));
  void refresh();
  const interval = setInterval(refresh, 1000);
  window.addEventListener?.('pagehide', () => clearInterval(interval), { once: true });
}
if (isSafariPopupRuntime()) {
  document.getElementById('safariMotrixSwitch')?.addEventListener('click', () => {
    const picker = document.getElementById('cfgDownloaderType');
    picker.value = 'aria2';
    globalThis.syncDownloaderPicker?.('aria2');
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
} else {
  initializeMotrixPairSettings();
}
