(function (global) {
  const METHODS = new Set(['task/list', 'task/pause', 'task/resume', 'stats/get']);
  function normalizeTask(task) {
    const status = { queued: 'waiting', fetching_metadata: 'active', downloading: 'active', finalizing: 'active', seeding: 'complete', completed: 'complete', paused: 'paused', error: 'error' }[task.status] || 'waiting';
    return { gid: task.id, provider: 'motrix', filename: task.name, status,
      canPause: ['queued', 'fetching_metadata', 'downloading'].includes(task.status),
      totalLength: task.bytesTotal || 0, completedLength: task.status === 'completed' ? (task.bytesTotal ?? task.bytesDone) : task.bytesDone,
      downloadSpeed: task.speedBps || 0, filePath: task.finalPath || '', dirPath: task.saveDir || '',
      addedAt: task.createdAt, errorMessage: task.error || '', progress: task.status === 'completed' ? 1 : task.progress };
  }
  function createBridge({ onUpdate = () => {} } = {}) {
    let client;
    let refreshFlight = null;
    let nextAttemptAt = 0;
    let suspended = false;
    const getClient = () => {
      if (!client) {
        if (!global.MotrixProtocol) throw new Error('Motrix 协议模块未加载');
        client = new global.MotrixProtocol.MotrixClient();
        client.onEvent = (method, params) => {
          if (method === '$/task/completed' || method === '$/task/error') void refresh().catch(() => {});
        };
      }
      return client;
    };
    async function rpc(method, params = {}) {
      if (!METHODS.has(method)) throw new Error('不支持的 Motrix 操作');
      const c = getClient(); await c.connect(); return c.request(method, params);
    }
    async function refresh() {
      if (suspended) return;
      if (refreshFlight) return refreshFlight;
      if (Date.now() < nextAttemptAt) return;
      refreshFlight = (async () => {
        const result = await rpc('task/list');
        if (!Array.isArray(result?.tasks)) throw new Error('无效的 Motrix 任务列表');
        onUpdate(result.tasks.map(normalizeTask));
      })().catch(error => { nextAttemptAt = Date.now() + 10000; throw error; }).finally(() => { refreshFlight = null; });
      return refreshFlight;
    }
    const bridge = {
      async send(task) {
        suspended = false;
        nextAttemptAt = 0;
        try {
          const result = await getClient().submit(task);
          if (!result?.taskId) throw new Error('Motrix 未确认任务，提交结果未知，请先检查 Motrix。');
          void refresh().catch(() => {});
          return { ok: true, gid: result.taskId };
        } catch (error) { return { ok: false, error: error.message, ...(error.actionable && { actionable: true }) }; }
      },
      async test() {
        try { await getClient().connect(); return { ok: true, mode: 'motrix', stat: await rpc('stats/get') }; }
        catch (error) { return { ok: false, mode: 'motrix', error: error.message }; }
      },
      async setPaused(taskId, paused) {
        try {
          const result = await rpc(paused ? 'task/pause' : 'task/resume', { taskId });
          if (result?.ok !== true) return { ok: false };
          if (refreshFlight) await refreshFlight.catch(() => {});
          nextAttemptAt = 0;
          await refresh().catch(() => {});
          return { ok: true };
        } catch (error) { return { ok: false, error: error.message }; }
      },
      async reveal(taskId) {
        try {
          const c = getClient();
          await c.connect();
          if (c.capabilities?.taskReveal !== true) {
            const fallback = '当前 Motrix 版本不支持在文件管理器中显示。';
            return { ok: false, error: global.Localization?.t('motrixRevealUnsupported', undefined, fallback) || fallback };
          }
          const result = await c.request('task/reveal', { taskId });
          return { ok: result?.ok === true };
        } catch (error) { return { ok: false, error: error.message }; }
      },
      rpc, refresh,
      async handle(message, sender) {
        if (!sender?.url?.startsWith(chrome.runtime.getURL(''))) throw new Error('仅扩展页面可管理 Motrix');
        const c = getClient();
        switch (message.type) {
          case 'MOTRIX_STATUS': return { ok: true, ...c.snapshot() };
          case 'MOTRIX_DISCOVER': await c.principal(); await c.discover(); return { ok: true, ...c.snapshot() };
          case 'MOTRIX_PAIR':
            suspended = false; nextAttemptAt = 0;
            if (c.state === 'connected') throw new Error('当前已连接，请先断开再重新配对。');
            void c.connect(true, Number(message.port) || undefined).catch(() => {});
            return { ok: true, ...c.snapshot() };
          case 'MOTRIX_CODE': c.code(String(message.code || '')); return { ok: true };
          case 'MOTRIX_DISCONNECT': suspended = true; c.disconnect(); return { ok: true };
          default: throw new Error('不支持的 Motrix 消息');
        }
      },
    };
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (!String(message.type || '').startsWith('MOTRIX_')) return;
      bridge.handle(message, sender).then(respond, error => respond({ ok: false, error: error.message }));
      return true;
    });
    setInterval(() => {
      if (client?.state === 'connected') void client.request('system/ping').catch(() => client.disconnect('Motrix 连接已断开'));
    }, 20000);
    return bridge;
  }
  global.BackgroundMotrix = { createBridge, normalizeTask };
})(globalThis);
