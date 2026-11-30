import { PairingFlow } from '../vendor/motrix-extension/src/background/mbp1/pairing-flow';
import { ReconnectFlow } from '../vendor/motrix-extension/src/background/mbp1/reconnect-flow';
import { CredentialStore } from '../vendor/motrix-extension/src/background/mbp1/credential-store';
import { PinStore } from '../vendor/motrix-extension/src/background/mbp1/pin-store';
import { FirstPairBackoff } from '../vendor/motrix-extension/src/background/mbp1/first-pair-backoff';
import { WebSocketFrameChannel } from '../vendor/motrix-extension/src/background/WebSocketFrameChannel';
import { normalizePairingCode } from '../vendor/motrix-extension/src/background/mbp1/pairing-code';

const api = globalThis.browser ?? globalThis.chrome;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MUX_COMMON_HEADERS = new Set(['accept', 'accept-language', 'user-agent']);
const MUX_BROWSER_HEADERS = new Set([
  'cache-control', 'connection', 'content-length', 'dnt', 'host', 'keep-alive',
  'pragma', 'priority', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

export class MotrixClient {
  creds = new CredentialStore();
  pins = new PinStore();
  backoff = new FirstPairBackoff();
  socket: WebSocket | null = null;
  envelope: any = null;
  channel: WebSocketFrameChannel | null = null;
  flight: Promise<void> | null = null;
  pending = new Map<string, any>();
  outbound = Promise.resolve();
  inbound = Promise.resolve();
  sequence = 0;
  generation = 0;
  codeWaiter: any = null;
  state = 'disconnected';
  error = '';
  candidates: any[] = [];
  capabilities: any = {};
  onEvent: (method: string, params: any) => void = () => {};

  snapshot() { return { state: this.state, error: this.error, needsCode: !!this.codeWaiter,
    candidates: this.candidates.map(({ port, appVersion }) => ({ port, appVersion })), extensionId: api.runtime.id }; }

  async principal() {
    const root = new URL(api.runtime.getURL('/'));
    if (root.protocol === 'safari-web-extension:') throw new Error('Safari 的 Motrix 配对需要官方原生引导组件；当前请使用 Chrome、Edge 或 Firefox。');
    const browser = root.protocol === 'moz-extension:' ? 'firefox' : 'chromium';
    const stored = await api.storage.local.get('downlink.motrix.installation');
    const id = stored['downlink.motrix.installation'] || crypto.randomUUID();
    if (!stored['downlink.motrix.installation']) await api.storage.local.set({ 'downlink.motrix.installation': id });
    return { browser, verifiedOrigin: `${root.protocol}//${root.host}`, clientInstallationId: id };
  }

  async discover() {
    const found = await Promise.all([16802,16803,16804,16805,16806].map(async port => {
      const control = new AbortController(); const timer = setTimeout(() => control.abort(), 1200);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/discovery`, { signal: control.signal, cache: 'no-store', redirect: 'error' });
        if (!response.ok) return null;
        const doc = await response.json();
        return doc.app === 'motrix-bridge' && typeof doc.instanceId === 'string'
          ? { port, wsPort: port, transport: 'probe', nonce: null, instanceId: doc.instanceId, appVersion: doc.appVersion || '' } : null;
      } catch { return null; } finally { clearTimeout(timer); }
    }));
    this.candidates = found.filter(Boolean);
    return this.candidates;
  }

  connect(pair = false, port?: number) {
    if (this.state === 'connected' && this.socket?.readyState === 1) return Promise.resolve();
    if (this.flight) return this.flight;
    this.flight = this.open(pair, port).catch(error => {
      this.error = error?.message || 'Motrix 连接失败'; this.state = 'disconnected';
      this.channel?.close(); this.socket?.close(); throw error;
    }).finally(() => { this.flight = null; this.codeWaiter = null; });
    return this.flight;
  }

  async open(pair: boolean, port?: number) {
    this.error = ''; this.state = 'connecting';
    const generation = ++this.generation;
    const isCurrent = () => generation === this.generation;
    const principal = await this.principal();
    const credentials = await this.creds.recoverOrder(principal);
    const candidates = await this.discover();
    if (!candidates.length) throw new Error('未发现 Motrix。请启动 Motrix 2，并开启设置 → 集成 → 浏览器扩展。');
    let selected;
    let credential;
    if (!pair) {
      if (!credentials.length) throw new Error('请先在 Motrix 设置页完成配对。');
      for (const saved of credentials) {
        const pin = await this.pins.get(saved.credentialId);
        selected = candidates.find(c => c.instanceId === (saved.authenticatedInstanceId || pin?.instanceId));
        if (selected) { credential = saved; break; }
      }
      if (!credential) throw new Error('未找到已配对的 Motrix 实例，已保留配对凭据。');
    } else {
      selected = port ? candidates.find(c => c.port === port) : (candidates.length === 1 ? candidates[0] : null);
      if (!selected) throw new Error('发现多个 Motrix 实例，请选择要配对的端口。');
      const response = await fetch(`http://127.0.0.1:${selected.port}/nonce`, {
        method: 'POST', headers: { 'X-Motrix-Bridge': '1' }, redirect: 'error', signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error('Motrix 拒绝配对，请检查可信扩展列表或稍后重试。');
      const body = await response.json(); selected = { ...selected, nonce: body.nonce };
    }
    const channel = new WebSocketFrameChannel(); this.channel = channel;
    const deps = { channel, creds: this.creds, pins: this.pins, isCurrent };
    const result = pair ? await new PairingFlow({ ...deps, backoff: this.backoff }).run({
      principal, discovery: selected, claimedExtensionId: api.runtime.id,
      code: async () => {
        this.state = 'awaiting-code';
        return new Promise<string>((resolve, reject) => { this.codeWaiter = { resolve, reject }; });
      },
    }) : await new ReconnectFlow(deps).run({ principal, discovery: selected, credential,
      instanceId: credential.authenticatedInstanceId || (await this.pins.get(credential.credentialId))!.instanceId });
    if (!isCurrent()) throw new Error('连接已取消');
    const { socket, queuedFrames } = channel.release();
    this.socket = socket; this.envelope = result.envelope;
    this.outbound = Promise.resolve(); this.inbound = Promise.resolve();
    const receive = (data: unknown) => {
      this.inbound = this.inbound.then(async () => {
        if (this.socket !== socket) return;
        if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) throw new Error('无效的 Motrix 加密消息');
        const msg = JSON.parse(decoder.decode(await result.envelope.open(new Uint8Array(data as any))));
        if (msg.id !== undefined && this.pending.has(String(msg.id))) {
          const pending = this.pending.get(String(msg.id)); this.pending.delete(String(msg.id)); clearTimeout(pending.timer);
          if (msg.error) pending.reject(new Error(msg.error.message || 'Motrix RPC 错误')); else pending.resolve(msg.result);
        } else if (typeof msg.method === 'string') {
          if (msg.method === '$/pair/revoked') { this.disconnect(); this.error = 'Motrix 已撤销配对，请重新配对。'; }
          this.onEvent(msg.method, msg.params);
        }
      }).catch(() => { if (this.socket === socket) this.disconnect('Motrix 消息校验失败，请重新连接。'); });
    };
    for (const frame of queuedFrames) receive(frame);
    socket.addEventListener('message', event => receive(event.data));
    socket.addEventListener('close', () => { if (this.socket === socket) this.disconnect('Motrix 连接已断开'); });
    this.state = 'initializing';
    const initialized = await this.request('motrix/initialize', {
      protocolVersion: '1.0', client: { kind: 'extension', name: 'Downlink', version: api.runtime.getManifest().version,
        extensionId: api.runtime.id, browser: principal.browser, browserVersion: navigator.userAgent, locale: navigator.language || 'zh-CN' },
      capabilities: { submitDownload: true, progress: true, cancellation: true }, adapters: [],
    });
    if (initialized?.protocolVersion !== '1.0' || !initialized.capabilities || initialized.server?.runtime !== 'electron') throw new Error('Motrix MDXP 版本不兼容');
    this.capabilities = initialized.capabilities;
    await this.write({ jsonrpc: '2.0', method: 'motrix/initialized' });
    this.state = 'connected'; this.error = '';
  }

  code(value: string) {
    const normalized = normalizePairingCode(value);
    if (!normalized) throw new Error('请输入 Motrix 显示的 8 位配对码。');
    if (!this.codeWaiter) throw new Error('当前没有等待中的配对。');
    const waiter = this.codeWaiter; this.codeWaiter = null; this.state = 'connecting'; waiter.resolve(normalized);
  }

  write(message: any) {
    const socket = this.socket, envelope = this.envelope;
    const send = this.outbound.then(async () => {
      if (!socket || this.socket !== socket || socket.readyState !== 1) throw new Error('Motrix 未连接');
      socket.send(await envelope.seal(encoder.encode(JSON.stringify(message))));
    });
    this.outbound = send.catch(() => {}); return send;
  }

  request(method: string, params: any = {}) {
    const id = String(++this.sequence);
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Motrix 响应超时；提交结果可能已生效，请先检查任务，避免重复下载。')); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params }).catch(error => { clearTimeout(timer); this.pending.delete(id); reject(error); });
    });
  }

  makeResource(task: any) {
    const url = new URL(task.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Motrix 媒体地址必须使用 HTTP 或 HTTPS。');
    const headers = { ...(task.headers || {}) };
    const sniffed = task.taskOrigin === 'media-sniffing';
    const cookies = [];
    for (const key of Object.keys(headers)) {
      const name = key.toLowerCase();
      // Playback ranges and validators apply to the browser's original request.
      if (sniffed && (name === 'range' || name.startsWith('if-') || name === 'accept-encoding')) {
        delete headers[key];
        continue;
      }
      if (name !== 'cookie') continue;
      for (const part of String(headers[key]).split(';')) {
        const index = part.indexOf('=');
        if (index < 1) continue;
        cookies.push({ name: part.slice(0, index).trim(), value: part.slice(index + 1).trim(), domain: url.hostname,
          path: '/', secure: url.protocol === 'https:', httpOnly: false, sameSite: 'unspecified' });
      }
      delete headers[key];
    }
    return { url: task.url, headers, cookies, refererPolicy: 'strict-origin-when-cross-origin' };
  }

  async submit(task: any) {
    await this.connect();
    const url = new URL(task.url);
    const magnet = url.protocol === 'magnet:' && /^magnet:\?/i.test(task.url);
    if (!magnet && !['http:', 'https:'].includes(url.protocol)) throw new Error('Motrix 下载地址必须使用 HTTP、HTTPS 或 magnet。');
    const protocol = task.streamProtocol;
    const stream = task.taskOrigin === 'media-sniffing' && (protocol === 'hls' || protocol === 'dash');
    const mux = task.mux;
    const mediaKind = mux ? 'mux' : stream ? protocol : '';
    if (mediaKind && !this.capabilities.selectionKinds?.includes(mediaKind)) {
      const label = mux ? '音视频合并' : `${protocol.toUpperCase()} 流媒体下载`;
      throw new Error(`当前 Motrix 不支持 ${label}，请检查 Motrix 的 FFmpeg 设置。`);
    }
    let selection;
    let suggestedFilename = task.filename || 'download';
    if (magnet) {
      selection = { kind: 'magnet', uri: task.url };
    } else if (mux) {
      const video = this.makeResource(mux.video);
      const audio = this.makeResource(mux.audio);
      // Some Motrix hosts use the video headers for both inputs.
      if (new URL(video.url).origin !== new URL(audio.url).origin) {
        const audioHeaders = new Map(Object.entries(audio.headers).map(([key, value]) => [key.toLowerCase(), value]));
        for (const [key, value] of Object.entries(video.headers)) {
          const name = key.toLowerCase();
          const audioValue = audioHeaders.get(name);
          if (MUX_COMMON_HEADERS.has(name) || audioValue === value) continue;
          if (MUX_BROWSER_HEADERS.has(name) || name.startsWith('sec-fetch-') || name.startsWith('sec-ch-')) {
            delete video.headers[key];
            continue;
          }
          if (name === 'referer' && typeof value === 'string' && typeof audioValue === 'string') {
            try {
              const videoReferer = new URL(value);
              const audioReferer = new URL(audioValue);
              if (['http:', 'https:'].includes(videoReferer.protocol) && videoReferer.origin === audioReferer.origin) {
                video.headers[key] = `${videoReferer.origin}/`;
                continue;
              }
            } catch {}
          }
          throw Object.assign(new Error('音视频使用不同的 CDN，且视频请求含有无法与音频共用的请求头。'), { actionable: true });
        }
      }
      selection = { kind: 'mux', video, audio, container: mux.container };
    } else if (stream) {
      selection = { kind: protocol, primary: this.makeResource(task), container: 'mp4' };
      suggestedFilename = suggestedFilename.replace(/\.(m3u8|mpd)$/i, '.mp4');
    } else {
      selection = { kind: 'direct', primary: this.makeResource(task) };
    }
    return this.request('download/submit', {
      idempotencyKey: crypto.randomUUID(),
      source: { pageUrl: task.pageUrl || task.referrer || task.url, pageTitle: task.pageTitle || task.filename || '', detectedAt: Date.now() },
      selection,
      meta: { suggestedFilename, qualityLabel: 'auto' },
    });
  }

  disconnect(error = '') {
    ++this.generation;
    this.codeWaiter?.reject(new Error('配对已取消')); this.codeWaiter = null;
    this.channel?.close(); this.channel = null;
    const socket = this.socket; this.socket = null; this.envelope = null;
    socket?.close(); this.state = 'disconnected'; this.error = error;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(error || 'Motrix 连接已关闭')); }
    this.pending.clear();
  }
}

globalThis.MotrixProtocol = { MotrixClient };
