(function initPopupSettings(global) {
    const t = global.Localization?.t || ((key, substitutions, fallback = key) => {
      if (fallback && substitutions !== undefined) {
        const values = Array.isArray(substitutions) ? substitutions : [substitutions];
        return String(fallback).replace(/\$(\d+)/g, (_, index) => String(values[Number(index) - 1] ?? ''));
      }
      return fallback || key;
    });

    function createSettingsController({
      defaultCaptureExtensions = '',
      defaultMediaSniffingBlacklist = 'youtube.com',
      defaultDownloadInterceptionBlacklist = 'web.telegram.org',
      hideSmallDownloadSettings = false,
      getCurrentConfig,
      setCurrentConfig,
      getSavedConfig = getCurrentConfig,
      setSavedConfig = () => {},
      getCurrentState,
      getLoading,
    setLoading,
    getAutoSaveTimer,
    setAutoSaveTimer,
    getSaveFeedbackTimer,
    setSaveFeedbackTimer,
      syncGlobals,
      updateSettingsVisibility,
      updateDynamicLabels,
      renderTasks,
      requestAutoConnectionCheck,
      onDownloaderChange,
      showToast,
    }) {
    const AB_DM_NAME = 'AB DM';
    if (hideSmallDownloadSettings) {
      document.querySelectorAll('[data-small-download-setting]').forEach((element) => element.remove());
    }
    const normalizeLocations = global.normalizeAria2SaveLocations || ((locations = []) => (Array.isArray(locations) ? locations : [])
      .map((item) => ({
        name: String(item?.name || '').trim(),
        path: String(item?.path || '').trim(),
        color: normalizeColor(item?.color),
      }))
      .filter((item) => item.name && item.path));
    const normalizeColor = global.normalizeLocationColor || ((color = '') => {
      const value = String(color || '').trim().toLowerCase();
      const colors = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#af52de', '#8e8e93'];
      return colors.includes(value) ? value : '#ff9500';
    });
    const SAVE_LOCATION_PALETTES = [
      { name: 'Red', label: '红色', color: '#ff3b30' },
      { name: 'Orange', label: '橙色', color: '#ff9500' },
      { name: 'Yellow', label: '黄色', color: '#ffcc00' },
      { name: 'Green', label: '绿色', color: '#34c759' },
      { name: 'Blue', label: '蓝色', color: '#007aff' },
      { name: 'Purple', label: '紫色', color: '#af52de' },
      { name: 'Gray', label: '灰色', color: '#8e8e93' },
    ];

    const captureTypes = document.getElementById('cfgExts');
    const captureSearch = document.getElementById('captureTypesSearch');
    const captureTrigger = document.getElementById('captureTypesTrigger');
    const capturePanel = document.getElementById('captureTypesPanel');
    const captureList = document.getElementById('captureTypesList');
    const captureAdd = document.getElementById('captureTypesAdd');
    const captureStatus = document.getElementById('captureTypesStatus');
    const captureNoteField = document.getElementById('captureTypeNoteField');
    const captureNote = document.getElementById('captureTypeNote');
    let captureExtensionNotes = new Map();
    let captureNoteCandidate = '';
    const noCaptureExtensions = global.ConfigDefaults?.NO_CAPTURE_EXTENSIONS || '!';
    function currentCaptureTypes() {
      const entries = captureTypes.value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
      if (!entries.length) return ['*'];
      return [...new Set(entries.filter((item) => item !== noCaptureExtensions))];
    }

    function captureTypeName(extension) {
      return extension === '*' ? t('settingsCaptureExtensionsAll') : '.' + extension;
    }

    function builtInCaptureDescription(extension) {
      const key = 'captureFileType_' + extension;
      const description = t(key, undefined, '');
      return description === key ? '' : description;
    }

    function captureTypeDescription(extension) {
      if (extension === '*') return '';
      return captureExtensionNotes.get(extension) ||
        builtInCaptureDescription(extension) || t('settingsCaptureExtensionsCustom');
    }

    function captureVolumeName({ first, last }) { return first + '–' + last; }

    function captureTypeToAdd(candidate, entries) {
      if (entries.includes(candidate)) return '';
      const volume = global.ArchiveVolumes?.familyForSuffix(candidate);
      if (volume) return entries.includes('*') || entries.includes(volume.id) ? '' : volume.id;
      return /^(?:[a-z0-9]+|\*)$/.test(candidate) ? candidate : '';
    }

    function renderCaptureTypes() {
      const entries = currentCaptureTypes();
      const query = captureSearch.value.trim().toLowerCase();
      const candidate = query.replace(/^\./, '');
      const families = global.ArchiveVolumes?.families || [];
      const all = entries.includes('*');
      const exactVolume = global.ArchiveVolumes?.familyForSuffix(candidate);
      const ordinaryEntries = entries.filter((entry) => !entry.startsWith('@volume-'));
      const visibleEntries = ordinaryEntries.filter((extension) => !query || extension === candidate ||
        captureTypeName(extension).toLowerCase().includes(query) ||
        captureTypeDescription(extension).toLowerCase().includes(query));
      const volumes = families.filter((family) => {
        if (!query) return entries.includes(family.id);
        return family === exactVolume ||
          [captureVolumeName(family), '.' + family.type].some((text) => text.includes(query)) ||
          t('settingsCaptureVolumeActive', family.type.toUpperCase()).toLowerCase().includes(query);
      });
      document.getElementById('captureTypesCount').textContent = all
        ? captureTypeName('*')
        : t('settingsCaptureExtensionsCount', entries.length);
      captureSearch.setAttribute('aria-label', t('settingsCaptureExtensionsPlaceholder'));
      captureList.replaceChildren();

      function appendRow(id, title, details, active, isVolume = false) {
        const row = document.createElement('li');
        if (isVolume) row.className = 'capture-type-volume';
        if (!active) row.setAttribute('aria-disabled', 'true');
        const name = document.createElement('strong');
        name.textContent = title;
        const description = document.createElement('span');
        description.className = 'capture-type-description';
        description.textContent = details;
        description.title = details;
        row.appendChild(name);
        row.appendChild(description);
        if (active) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'capture-type-remove';
          remove.textContent = '×';
          remove.title = t('settingsCaptureExtensionsRemove', title);
          remove.setAttribute('aria-label', remove.title);
          remove.addEventListener('click', () => {
            captureSearch.focus();
            saveCaptureTypes(currentCaptureTypes().filter((item) => item !== id));
          });
          row.appendChild(remove);
        }
        captureList.appendChild(row);
      }

      for (const extension of visibleEntries) {
        appendRow(extension, captureTypeName(extension), captureTypeDescription(extension), true);
      }
      for (const volume of volumes) {
        const active = entries.includes(volume.id);
        const details = all ? t('settingsCaptureVolumeAll') : t(
          active ? 'settingsCaptureVolumeActive' : 'settingsCaptureVolumeInactive', volume.type.toUpperCase()
        );
        appendRow(volume.id, captureVolumeName(volume), details, active, true);
      }

      const addType = captureTypeToAdd(candidate, entries);
      const addVolume = families.find(({ id }) => id === addType);
      captureAdd.hidden = !addType;
      const builtInDescription = addType && !addVolume ? builtInCaptureDescription(addType) : '';
      const noteCandidate = addType && addType !== '*' && !addVolume && !builtInDescription ? addType : '';
      if (noteCandidate !== captureNoteCandidate) captureNote.value = '';
      captureNoteCandidate = noteCandidate;
      captureNoteField.hidden = !noteCandidate;
      if (addType) {
        const description = builtInDescription ? ' · ' + builtInDescription : '';
        const name = addVolume ? captureVolumeName(addVolume) : captureTypeName(addType);
        captureAdd.textContent = t('settingsCaptureExtensionsAdd', name) + description;
      }
      captureStatus.hidden = Boolean(visibleEntries.length || volumes.length || addType);
      captureStatus.textContent = t(query ? 'settingsCaptureExtensionsInvalid' : 'settingsCaptureExtensionsEmpty');
    }

    function saveCaptureTypes(entries) {
      captureTypes.value = entries.join(',') || noCaptureExtensions;
      captureExtensionNotes = new Map(entries
        .filter((extension) => captureExtensionNotes.has(extension))
        .map((extension) => [extension, captureExtensionNotes.get(extension)]));
      renderCaptureTypes();
      scheduleAutoSave(0);
    }

    function createBlacklistEditor(key, defaultValue) {
      const id = 'cfg' + key;
      const field = document.getElementById(id);
      const trigger = document.getElementById(id + 'Trigger');
      const count = document.getElementById(id + 'Count');
      const panel = document.getElementById(id + 'Panel');
      const search = document.getElementById(id + 'Search');
      const list = document.getElementById(id + 'List');
      const add = document.getElementById(id + 'Add');
      const status = document.getElementById(id + 'Status');

      function entries() {
        return [...new Set(field.value.trim().toLowerCase().split(/[\s,;]+/).filter(Boolean))];
      }

      function domainFromInput(input) {
        if (input === '*') return input;
        if (!input || /\s/.test(input)) return '';
        try {
          const url = new URL(input.includes('://') ? input : 'https://' + input);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
          const domain = url.hostname.toLowerCase().replace(/^\.+|\.+$/g, '');
          if (domain.startsWith('[')) return domain;
          const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
          return domain.length <= 253 && domain.split('.').every((part) => label.test(part)) ? domain : '';
        } catch {
          return '';
        }
      }

      function save(value) {
        field.value = value;
        render();
        scheduleAutoSave(0);
      }

      function render() {
        const domains = entries();
        const query = search.value.trim().toLowerCase();
        const candidate = domainFromInput(query);
        const allSites = t('settingsBlacklistAll');
        const visibleDomains = domains.filter((domain) => {
          const name = domain === '*' ? allSites : domain;
          return domain.includes(query) || name.toLowerCase().includes(query) || domain === candidate;
        });
        const canAdd = Boolean(candidate && !domains.includes(candidate));
        count.textContent = domains.includes('*') ? allSites : t('settingsBlacklistCount', domains.length);
        search.setAttribute('aria-label', t('settingsBlacklistSearch'));
        list.replaceChildren();
        for (const domain of visibleDomains) {
          const row = document.createElement('li');
          const name = document.createElement('strong');
          name.textContent = domain === '*' ? allSites : domain;
          name.title = domain;
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'capture-type-remove';
          remove.textContent = '×';
          remove.title = t('settingsBlacklistRemove', name.textContent);
          remove.setAttribute('aria-label', remove.title);
          remove.addEventListener('click', () => {
            search.focus();
            save(entries().filter((item) => item !== domain).join(','));
          });
          row.appendChild(name);
          row.appendChild(remove);
          list.appendChild(row);
        }
        add.hidden = !canAdd;
        if (canAdd) add.textContent = t('settingsBlacklistAdd', candidate === '*' ? allSites : candidate);
        status.hidden = Boolean(visibleDomains.length || canAdd);
        const statusKey = query ? 'Invalid' : 'Empty';
        status.textContent = t('settingsBlacklist' + statusKey);
      }

      function bind() {
        function setExpanded(expanded) {
          panel.hidden = !expanded;
          trigger.setAttribute('aria-expanded', String(expanded));
          if (!expanded) search.value = '';
          render();
        }

        trigger.addEventListener('click', () => {
          setExpanded(panel.hidden);
          if (!panel.hidden) search.focus();
        });
        panel.addEventListener('keydown', (event) => {
          if (event.key !== 'Escape' || event.isComposing) return;
          event.preventDefault();
          setExpanded(false);
          trigger.focus();
        });
        search.addEventListener('input', render);
        search.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || event.isComposing || add.hidden) return;
          event.preventDefault();
          add.click();
        });
        add.addEventListener('click', () => {
          const candidate = domainFromInput(search.value.trim().toLowerCase());
          const domains = entries();
          if (!candidate || domains.includes(candidate)) return;
          search.value = '';
          search.focus();
          save([...domains, candidate].join(','));
        });
        document.getElementById('restoreDefault' + key + 'Btn')?.addEventListener('click', () => {
          search.value = '';
          save(defaultValue);
        });
      }

      return { bind, render };
    }

    const blacklistEditors = [
      createBlacklistEditor('MediaSniffingBlacklist', defaultMediaSniffingBlacklist),
      createBlacklistEditor('DownloadInterceptionBlacklist', defaultDownloadInterceptionBlacklist),
    ];

    function normalizeSettingsConfig(cfg = {}) {
      const normalized = {
        ...(cfg || {}),
        externalLauncherHost: 'localhost',
        externalLauncherName: AB_DM_NAME,
      };
      normalized.aria2Rpc = global.Aria2Rpc?.normalizeRpcEndpoint
        ? global.Aria2Rpc.normalizeRpcEndpoint(normalized.aria2Rpc)
        : String(normalized.aria2Rpc || 'http://localhost:6800/jsonrpc').trim() || 'http://localhost:6800/jsonrpc';
      if (hideSmallDownloadSettings) {
        delete normalized.skipSmallDownloads;
        delete normalized.smallDownloadThresholdBytes;
      }
      return normalized;
    }

    function colorToSoftBackground(color = '') {
      const value = normalizeColor(color).replace('#', '');
      const r = Number.parseInt(value.slice(0, 2), 16);
      const g = Number.parseInt(value.slice(2, 4), 16);
      const b = Number.parseInt(value.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, 0.18)`;
    }

    function applySaveLocationColor(row, color) {
      const selectedColor = normalizeColor(color);
      row.style.setProperty('--save-location-color', selectedColor);
      row.style.setProperty('--save-location-bg', colorToSoftBackground(selectedColor));
    }

    function collectSaveLocationsFromForm({ includeIncomplete = false } = {}) {
      const list = document.getElementById('cfgAria2SaveLocations');
      const rows = Array.from(list?.querySelectorAll?.('.save-location-row') || []);
      const locations = rows.map((row) => ({
        name: row.querySelector('.save-location-name')?.value || '',
        path: row.querySelector('.save-location-path')?.value || '',
        color: row.querySelector('.save-location-color')?.value || '#ff9500',
      }));
      if (includeIncomplete) {
        return locations.map((item) => ({
          name: String(item.name || ''),
          path: String(item.path || ''),
          color: normalizeColor(item.color),
        }));
      }
      return normalizeLocations(locations);
    }

    function renderSaveLocations(locations = []) {
      const list = document.getElementById('cfgAria2SaveLocations');
      if (!list?.replaceChildren) return;
      const editableLocations = collectSaveLocationsFromForm({ includeIncomplete: true });
      const nextLocations = Array.isArray(locations) ? locations : editableLocations;
      list.replaceChildren();
      nextLocations.forEach((location, index) => {
        const row = document.createElement('div');
        row.className = 'save-location-row';
        row.dataset.index = String(index);

        const color = document.createElement('input');
        color.className = 'save-location-color';
        color.type = 'hidden';
        color.value = normalizeColor(location.color);

        const fields = document.createElement('div');
        fields.className = 'save-location-fields';
        const nameRow = document.createElement('div');
        nameRow.className = 'save-location-name-row';
        const name = document.createElement('input');
        name.className = 'settings-input save-location-name';
        name.type = 'text';
        name.placeholder = t('settingsAria2SaveLocationNamePlaceholder', undefined, '名称');
        name.value = location.name || '';
        nameRow.appendChild(name);
        if (index === 0) {
          const defaultBadge = document.createElement('span');
          defaultBadge.className = 'save-location-default-badge';
          defaultBadge.textContent = t('defaultSaveLocation', undefined, '默认');
          nameRow.appendChild(defaultBadge);
        }
        const path = document.createElement('input');
        path.className = 'settings-input save-location-path';
        path.type = 'text';
        path.placeholder = t('settingsAria2SaveLocationPathPlaceholder', undefined, '/path/to/downloads');
        path.value = location.path || '';
        fields.appendChild(nameRow);
        fields.appendChild(path);

        const palette = document.createElement('div');
        palette.className = 'save-location-palette';
        palette.setAttribute('aria-label', t('settingsAria2SaveLocationColor', undefined, '颜色标签'));
        SAVE_LOCATION_PALETTES.forEach((item) => {
          const swatch = document.createElement('button');
          swatch.type = 'button';
          swatch.className = 'save-location-swatch';
          swatch.dataset.color = item.color;
          swatch.title = item.label || item.name;
          swatch.style.background = item.color;
          palette.appendChild(swatch);
        });
        fields.appendChild(palette);

        const controls = document.createElement('div');
        controls.className = 'save-location-controls';
        const up = document.createElement('button');
        up.type = 'button';
        up.className = 'save-location-btn save-location-up';
        up.textContent = '↑';
        up.disabled = index === 0;
        up.title = t('moveUp', undefined, '上移');
        const down = document.createElement('button');
        down.type = 'button';
        down.className = 'save-location-btn save-location-down';
        down.textContent = '↓';
        down.disabled = index === nextLocations.length - 1;
        down.title = t('moveDown', undefined, '下移');
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'save-location-btn save-location-remove';
        remove.textContent = '×';
        remove.title = t('remove', undefined, '删除');
        controls.appendChild(up);
        controls.appendChild(down);
        controls.appendChild(remove);

        row.appendChild(color);
        row.appendChild(fields);
        row.appendChild(controls);
        applySaveLocationColor(row, color.value);
        list.appendChild(row);
      });
    }

    function addSaveLocationRow() {
      const current = collectSaveLocationsFromForm({ includeIncomplete: true });
      current.push({ name: '', path: '', color: '#ff9500' });
      renderSaveLocations(current);
    }

    function moveSaveLocation(index, direction) {
      const current = collectSaveLocationsFromForm({ includeIncomplete: true });
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= current.length) return;
      const [item] = current.splice(index, 1);
      current.splice(nextIndex, 0, item);
      renderSaveLocations(current);
      scheduleAutoSave(0);
    }

    function removeSaveLocation(index) {
      const current = collectSaveLocationsFromForm({ includeIncomplete: true });
      current.splice(index, 1);
      renderSaveLocations(current);
      scheduleAutoSave(0);
    }

    let aria2Profiles = [];
    let aria2ActiveProfileId = '';

    function setControlValue(id, value) {
      const control = document.getElementById(id);
      const nextValue = String(value ?? '');
      // Do not replace an in-progress RPC draft with the last stored value.
      // A port separator briefly makes the URL invalid (for example,
      // http://localhost:/jsonrpc) while the user is still typing.
      if (id === 'cfgRpc' && document.activeElement === control) return;
      // Firefox moves the caret to the end when value is assigned, even when
      // the assigned text is unchanged. Config broadcasts can arrive while a
      // user is editing, so skip redundant writes to preserve the selection.
      if (control.value !== nextValue) control.value = nextValue;
    }

    function isValidRpcDraft(value) {
      if (global.Aria2Rpc?.parseRpcEndpoint) {
        return !!global.Aria2Rpc.parseRpcEndpoint(value);
      }
      try {
        const parsed = new global.URL(String(value || '').trim());
        return ['http:', 'https:'].includes(parsed.protocol) && !!parsed.hostname;
      } catch {
        return false;
      }
    }

    function captureAria2Profile() {
      const profile = aria2Profiles.find((item) => item.id === aria2ActiveProfileId);
      if (!profile) return;
      profile.name = document.getElementById('cfgAria2ProfileName').value.trim() || profile.name;
      profile.rpc = document.getElementById('cfgRpc').value.trim() || 'http://localhost:6800/jsonrpc';
      profile.secret = document.getElementById('cfgSecret').value.trim();
      for (const option of document.getElementById('cfgAria2Profile').children) {
        if (option.value === profile.id) option.textContent = profile.name;
      }
      global.syncAria2ProfilePicker?.(aria2ActiveProfileId);
    }

    function renderAria2Profiles() {
      const select = document.getElementById('cfgAria2Profile');
      select.replaceChildren();
      aria2Profiles.forEach((profile) => {
        const option = document.createElement('option');
        option.value = profile.id;
        option.textContent = profile.name;
        select.appendChild(option);
      });
      select.value = aria2ActiveProfileId;
      global.syncAria2ProfilePicker?.(aria2ActiveProfileId);
      const profile = aria2Profiles.find((item) => item.id === aria2ActiveProfileId);
      if (!profile) return;
      setControlValue('cfgAria2ProfileName', profile.name);
      setControlValue('cfgRpc', profile.rpc);
      setControlValue('cfgSecret', profile.secret);
      document.getElementById('deleteAria2ProfileBtn').disabled = aria2Profiles.length <= 1;
    }

    function collectSettingsFromForm() {
      captureAria2Profile();
      const aria2Silent = document.getElementById('cfgAria2Silent').checked;
      return {
        downloaderType: document.getElementById('cfgDownloaderType').value,
        language: document.getElementById('cfgLanguage').value || 'auto',
        aria2Rpc: document.getElementById('cfgRpc').value.trim() || 'http://localhost:6800/jsonrpc',
        aria2Secret: document.getElementById('cfgSecret').value.trim(),
        ...(aria2Profiles.length ? { aria2Profiles: aria2Profiles.map((item) => ({ ...item })), aria2ActiveProfileId } : {}),
        aria2Silent,
        aria2CustomSaveEnabled: document.getElementById('cfgAria2CustomSaveEnabled').checked,
        aria2SaveLocations: collectSaveLocationsFromForm(),
        motrixNextPort: document.getElementById('cfgMotrixNextPort').value.trim() || '29110',
        motrixNextSecret: document.getElementById('cfgMotrixNextSecret').value.trim(),
        gopeedApi: document.getElementById('cfgGopeedApi').value.trim() || 'http://127.0.0.1:9999',
        gopeedToken: document.getElementById('cfgGopeedToken').value.trim(),
        fluxdownUrl: document.getElementById('cfgFluxdownUrl')?.value.trim() || 'http://127.0.0.1:17800',
        fluxdownToken: document.getElementById('cfgFluxdownToken')?.value.trim() || '',
        motrixSilent: document.getElementById('cfgMotrixSilent').checked,
        gopeedSilent: document.getElementById('cfgGopeedSilent').checked,
        externalLauncherName: AB_DM_NAME,
        externalLauncherHost: 'localhost',
        externalLauncherPort: document.getElementById('cfgLauncherPort').value.trim() || '15151',
        abDownloadSilent: document.getElementById('cfgAbDownloadSilent').checked,
        autoCapture: document.getElementById('cfgAutoCapture').checked,
        mediaSniffingEnabled: document.getElementById('cfgMediaSniffingEnabled').checked,
        mediaSniffingBlacklist: document.getElementById('cfgMediaSniffingBlacklist').value.trim(),
        downloadInterceptionBlacklist: document.getElementById('cfgDownloadInterceptionBlacklist').value.trim(),
        captureExtensions: captureTypes.value.trim(),
        captureExtensionNotes: Object.fromEntries(captureExtensionNotes),
        ...(hideSmallDownloadSettings ? {} : {
          skipSmallDownloads: document.getElementById('cfgSkipSmallDownloads').checked,
          smallDownloadThresholdBytes: Math.max(0.1, Number.parseFloat(document.getElementById('cfgSmallDownloadThresholdMb').value) || 1) * 1024 * 1024,
        }),
      };
    }

    function setSaveButtonState(text, resetDelay = 1500) {
      const btn = document.getElementById('saveSettingsBtn');
      if (!btn) return;
      btn.textContent = text;
        clearTimeout(getSaveFeedbackTimer());
      if (resetDelay >= 0) {
        setSaveFeedbackTimer(setTimeout(() => {
          btn.textContent = t('saveSettings', undefined, '保存设置');
        }, resetDelay));
      }
      syncGlobals();
    }

    let saveVersion = 0;
    let saving = false;

    function persistSettings(cfg, { showSavedFeedback = true } = {}) {
      cfg = normalizeSettingsConfig(cfg);
      clearTimeout(getAutoSaveTimer());
      setSaveButtonState(t('savingSettings', undefined, '保存中…'), -1);
      const prevCfg = getSavedConfig();
      const shouldRetestConnection = (
        cfg.downloaderType !== prevCfg.downloaderType ||
        cfg.aria2Rpc !== prevCfg.aria2Rpc ||
        cfg.aria2Secret !== prevCfg.aria2Secret ||
        cfg.externalLauncherPort !== prevCfg.externalLauncherPort ||
        cfg.motrixNextPort !== prevCfg.motrixNextPort ||
        cfg.motrixNextSecret !== prevCfg.motrixNextSecret ||
        cfg.gopeedApi !== prevCfg.gopeedApi ||
        cfg.gopeedToken !== prevCfg.gopeedToken ||
        cfg.fluxdownUrl !== (prevCfg.fluxdownUrl || 'http://127.0.0.1:17800') ||
        cfg.fluxdownToken !== (prevCfg.fluxdownToken || '')
      );
      const version = ++saveVersion;
      saving = true;
      chrome.runtime.sendMessage({ type: 'SAVE_CONFIG', config: cfg }, (res) => {
        const error = chrome.runtime?.lastError;
        if (version !== saveVersion) return;
        saving = false;
        if (!res?.ok || error) {
          const downloaderType = res?.downloaderType || prevCfg.downloaderType;
          if (downloaderType && downloaderType !== getCurrentConfig().downloaderType) {
            const restored = { ...getCurrentConfig(), downloaderType };
            setCurrentConfig(restored);
            setSavedConfig({ ...prevCfg, downloaderType });
            setControlValue('cfgDownloaderType', downloaderType);
            global.syncDownloaderPicker?.(downloaderType);
            updateSettingsVisibility(downloaderType);
            updateDynamicLabels(restored);
            onDownloaderChange?.(restored);
            const state = getCurrentState();
            renderTasks(state.tasks, state.pending);
          }
          const message = t('settingsSaveFailed', undefined, '设置保存失败，请重试。');
          setSaveButtonState(message, 3000);
          showToast?.(message);
          return;
        }
        setCurrentConfig({ ...cfg });
        setSavedConfig({ ...cfg });
        updateSettingsVisibility(cfg.downloaderType);
        updateDynamicLabels(cfg);
        const state = getCurrentState();
        renderTasks(state.tasks, state.pending);
        syncGlobals();
        if (shouldRetestConnection) requestAutoConnectionCheck?.(cfg);
        setSaveButtonState(
          showSavedFeedback
            ? t('autoSavedSettings', undefined, '已自动保存')
            : t('savedSettings', undefined, '已保存')
        );
      });
    }

    function scheduleAutoSave(delay = 350) {
      if (getLoading()) return;
      clearTimeout(getAutoSaveTimer());
      const nextCfg = { ...getCurrentConfig(), ...collectSettingsFromForm() };
      setCurrentConfig({ ...getCurrentConfig(), ...nextCfg });
      updateSettingsVisibility(nextCfg.downloaderType);
      updateDynamicLabels(nextCfg);
      const state = getCurrentState();
      renderTasks(state.tasks, state.pending);
      setSaveButtonState(t('autoSavingSettings', undefined, '自动保存中…'), -1);
      setAutoSaveTimer(setTimeout(() => {
        persistSettings({ ...getCurrentConfig(), ...collectSettingsFromForm() });
      }, delay));
      syncGlobals();
    }

    function loadSettings(cfg) {
      if (!cfg) return;
      setLoading(true);
      const normalizedCfg = normalizeSettingsConfig({ ...getCurrentConfig(), ...cfg });
      normalizedCfg.aria2CustomSaveEnabled = !!normalizedCfg.aria2CustomSaveEnabled;
      setCurrentConfig({ ...normalizedCfg });
      setSavedConfig({ ...normalizedCfg });
      setControlValue('cfgDownloaderType', normalizedCfg.downloaderType || 'aria2');
      global.syncDownloaderPicker?.(normalizedCfg.downloaderType || 'aria2');
      setControlValue('cfgLanguage', normalizedCfg.language || 'auto');
      global.syncLanguagePicker?.(normalizedCfg.language || 'auto');
      setControlValue('cfgRpc', normalizedCfg.aria2Rpc || '');
      setControlValue('cfgSecret', normalizedCfg.aria2Secret || '');
      aria2Profiles = Array.isArray(normalizedCfg.aria2Profiles) && normalizedCfg.aria2Profiles.length
        ? normalizedCfg.aria2Profiles.map((item) => ({ ...item }))
        : [{ id: 'default', name: '默认配置', rpc: normalizedCfg.aria2Rpc, secret: normalizedCfg.aria2Secret || '' }];
      aria2ActiveProfileId = aria2Profiles.some((item) => item.id === normalizedCfg.aria2ActiveProfileId)
        ? normalizedCfg.aria2ActiveProfileId : aria2Profiles[0].id;
      const activeProfile = aria2Profiles.find((item) => item.id === aria2ActiveProfileId);
      activeProfile.rpc = normalizedCfg.aria2Rpc;
      activeProfile.secret = normalizedCfg.aria2Secret || '';
      renderAria2Profiles();
      document.getElementById('cfgAria2Silent').checked = !!normalizedCfg.aria2Silent;
      document.getElementById('cfgAria2CustomSaveEnabled').checked = !!normalizedCfg.aria2CustomSaveEnabled;
      renderSaveLocations(normalizedCfg.aria2SaveLocations || []);
      setControlValue('cfgMotrixNextPort', normalizedCfg.motrixNextPort || '29110');
      setControlValue('cfgMotrixNextSecret', normalizedCfg.motrixNextSecret || '');
      setControlValue('cfgGopeedApi', normalizedCfg.gopeedApi || 'http://127.0.0.1:9999');
      setControlValue('cfgGopeedToken', normalizedCfg.gopeedToken || '');
      document.getElementById('cfgMotrixSilent').checked = !!normalizedCfg.motrixSilent;
      setControlValue('cfgFluxdownUrl', normalizedCfg.fluxdownUrl || 'http://127.0.0.1:17800');
      setControlValue('cfgFluxdownToken', normalizedCfg.fluxdownToken || '');
      document.getElementById('cfgGopeedSilent').checked = !!normalizedCfg.gopeedSilent;
      setControlValue('cfgLauncherPort', normalizedCfg.externalLauncherPort || '15151');
      document.getElementById('cfgAbDownloadSilent').checked = !!normalizedCfg.abDownloadSilent;
      document.getElementById('cfgAutoCapture').checked = !!normalizedCfg.autoCapture;
      document.getElementById('cfgMediaSniffingEnabled').checked = normalizedCfg.mediaSniffingEnabled === true;
      setControlValue('cfgMediaSniffingBlacklist', normalizedCfg.mediaSniffingBlacklist || '');
      setControlValue('cfgDownloadInterceptionBlacklist', normalizedCfg.downloadInterceptionBlacklist || '');
      setControlValue('cfgExts', normalizedCfg.captureExtensions || '');
      captureExtensionNotes = new Map(Object.entries(normalizedCfg.captureExtensionNotes || {})
        .filter(([extension, note]) => /^[a-z0-9]+$/.test(extension) && typeof note === 'string' && note.trim())
        .map(([extension, note]) => [extension, note.trim().slice(0, 60)]));
      if (!hideSmallDownloadSettings) {
        document.getElementById('cfgSkipSmallDownloads').checked = !!normalizedCfg.skipSmallDownloads;
        setControlValue('cfgSmallDownloadThresholdMb', ((Number(normalizedCfg.smallDownloadThresholdBytes) || 1048576) / 1024 / 1024).toString());
      }
      updateSettingsVisibility(normalizedCfg.downloaderType || 'aria2');
      updateDynamicLabels(normalizedCfg);
      renderCaptureTypes();
      blacklistEditors.forEach((editor) => editor.render());
      setLoading(false);
      syncGlobals();
      requestAutoConnectionCheck?.(normalizedCfg);
    }

    function bindSettingsEvents() {
      document.getElementById('saveSettingsBtn').addEventListener('click', () => {
        persistSettings(collectSettingsFromForm(), { showSavedFeedback: false });
      });

      document.getElementById('cfgDownloaderType').addEventListener('change', (event) => {
        const cfg = normalizeSettingsConfig({
          ...getCurrentConfig(),
          ...collectSettingsFromForm(),
          downloaderType: event.target.value,
        });
        setCurrentConfig(cfg);
        updateSettingsVisibility(cfg.downloaderType);
        updateDynamicLabels(cfg);
        onDownloaderChange?.(cfg);
        const state = getCurrentState();
        renderTasks(state.tasks, state.pending);
        persistSettings(cfg);
      });

      [
        'cfgLanguage',
        'cfgAria2ProfileName',
        'cfgRpc',
        'cfgSecret',
        'cfgMotrixNextPort',
        'cfgMotrixNextSecret',
        'cfgGopeedApi',
        'cfgGopeedToken',
        'cfgFluxdownUrl',
        'cfgFluxdownToken',
        'cfgLauncherPort',
        ...(hideSmallDownloadSettings ? [] : ['cfgSmallDownloadThresholdMb']),
      ].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => {
          if (id === 'cfgRpc' && !isValidRpcDraft(el.value)) {
            // Cancel a save queued by the previous keystroke. Saving an
            // incomplete URL would normalize it back to the default endpoint
            // and Firefox would move the caret to the end during the reload.
            clearTimeout(getAutoSaveTimer());
            setAutoSaveTimer(null);
            return;
          }
          if (id === 'cfgLauncherPort') {
            const nextCfg = { ...getCurrentConfig(), externalLauncherName: AB_DM_NAME };
            setCurrentConfig(nextCfg);
            updateDynamicLabels(nextCfg);
            syncGlobals();
          }
          scheduleAutoSave();
        });
        el.addEventListener('change', () => {
          if (id === 'cfgLauncherPort') {
            const nextCfg = { ...getCurrentConfig(), externalLauncherName: AB_DM_NAME };
            setCurrentConfig(nextCfg);
            updateDynamicLabels(nextCfg);
            syncGlobals();
          }
          scheduleAutoSave(0);
        });
      });

      document.getElementById('cfgAria2Profile').addEventListener('change', (event) => {
        // Capturing edits synchronizes the picker back to the old profile.
        const nextProfileId = event.target.value;
        if (!aria2Profiles.some((item) => item.id === nextProfileId)) return;
        captureAria2Profile();
        aria2ActiveProfileId = nextProfileId;
        renderAria2Profiles();
        scheduleAutoSave(0);
      });
      document.getElementById('addAria2ProfileBtn').addEventListener('click', () => {
        captureAria2Profile();
        aria2ActiveProfileId = global.crypto?.randomUUID?.() || `rpc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        aria2Profiles.push({ id: aria2ActiveProfileId, name: `新配置 ${aria2Profiles.length + 1}`, rpc: 'http://localhost:6800/jsonrpc', secret: '' });
        renderAria2Profiles();
        document.getElementById('cfgAria2ProfileName').focus();
        scheduleAutoSave(0);
      });
      document.getElementById('deleteAria2ProfileBtn').addEventListener('click', () => {
        if (aria2Profiles.length <= 1) return;
        aria2Profiles = aria2Profiles.filter((item) => item.id !== aria2ActiveProfileId);
        aria2ActiveProfileId = aria2Profiles[0].id;
        renderAria2Profiles();
        scheduleAutoSave(0);
      });

      ['cfgAutoCapture', 'cfgMediaSniffingEnabled', 'cfgAria2Silent', 'cfgAria2CustomSaveEnabled', 'cfgAbDownloadSilent', 'cfgGopeedSilent', 'cfgMotrixSilent', ...(hideSmallDownloadSettings ? [] : ['cfgSkipSmallDownloads'])].forEach((id) => {
        document.getElementById(id).addEventListener('change', () => scheduleAutoSave(0));
      });

      document.getElementById('addAria2SaveLocationBtn')?.addEventListener('click', () => {
        addSaveLocationRow();
      });

      function closeCaptureTypes() {
        capturePanel.hidden = true;
        captureTrigger.setAttribute('aria-expanded', 'false');
        captureSearch.value = '';
        captureNote.value = '';
      }

      captureTrigger.addEventListener('click', () => {
        if (!capturePanel.hidden) {
          closeCaptureTypes();
          return;
        }
        capturePanel.hidden = false;
        captureTrigger.setAttribute('aria-expanded', 'true');
        renderCaptureTypes();
        captureSearch.focus();
      });
      capturePanel.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        closeCaptureTypes();
        captureTrigger.focus();
      });
      captureSearch.addEventListener('input', renderCaptureTypes);
      function addCaptureTypeOnEnter(event) {
        if (event.key !== 'Enter' || event.isComposing || captureAdd.hidden) return;
        event.preventDefault();
        if (event.target === captureSearch && !captureNoteField.hidden) {
          captureNote.focus();
          return;
        }
        captureAdd.click();
      }

      captureSearch.addEventListener('keydown', addCaptureTypeOnEnter);
      captureNote.addEventListener('keydown', addCaptureTypeOnEnter);
      captureAdd.addEventListener('click', () => {
        const candidate = captureSearch.value.trim().toLowerCase().replace(/^\./, '');
        const entries = currentCaptureTypes();
        const extension = captureTypeToAdd(candidate, entries);
        if (!extension) return;
        const note = captureNote.value.trim().slice(0, captureNote.maxLength);
        if (captureNoteCandidate === extension && note) captureExtensionNotes.set(extension, note);
        captureSearch.value = '';
        captureSearch.focus();
        saveCaptureTypes([...entries, extension]);
      });
      document.getElementById('cfgLanguage').addEventListener('change', () => {
        // The popup applies the new locale in its own change listener.
        Promise.resolve().then(() => {
          renderCaptureTypes();
          blacklistEditors.forEach((editor) => editor.render());
        });
      });
      document.getElementById('restoreDefaultCaptureExtensionsBtn')?.addEventListener('click', () => {
        captureSearch.value = '';
        captureExtensionNotes.clear();
        saveCaptureTypes(defaultCaptureExtensions.split(',').filter(Boolean));
      });


      blacklistEditors.forEach((editor) => editor.bind());

      document.getElementById('cfgAria2SaveLocations')?.addEventListener('input', () => scheduleAutoSave());
      document.getElementById('cfgAria2SaveLocations')?.addEventListener('change', () => scheduleAutoSave(0));
      document.getElementById('cfgAria2SaveLocations')?.addEventListener('click', (event) => {
        const row = event.target?.closest?.('.save-location-row');
        if (!row) return;
        const index = Number.parseInt(row.dataset.index, 10);
        if (event.target?.classList?.contains?.('save-location-swatch')) {
          const colorInput = row.querySelector('.save-location-color');
          const nextColor = normalizeColor(event.target.dataset.color);
          if (colorInput) colorInput.value = nextColor;
          applySaveLocationColor(row, nextColor);
          scheduleAutoSave(0);
          return;
        }
        if (event.target?.classList?.contains?.('save-location-up')) moveSaveLocation(index, -1);
        if (event.target?.classList?.contains?.('save-location-down')) moveSaveLocation(index, 1);
        if (event.target?.classList?.contains?.('save-location-remove')) removeSaveLocation(index);
      });
    }

    return {
      isSaving: () => saving,
      bindSettingsEvents,
      collectSettingsFromForm,
      loadSettings,
      persistSettings,
      renderSaveLocations,
      scheduleAutoSave,
      setSaveButtonState,
    };
  }

  global.PopupSettings = {
    createSettingsController,
  };
})(globalThis);
