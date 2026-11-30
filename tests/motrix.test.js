const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHmac, hkdfSync, randomBytes } = require('node:crypto');
const ROOT = path.join(__dirname, '..');
const encode = value => Buffer.from(value).toString('base64url');
const decode = value => Buffer.from(value, 'base64url');
function enc(value) { const data = Buffer.from(value); const length = Buffer.alloc(8); length.writeBigUInt64LE(BigInt(data.length)); return Buffer.concat([length,data]); }
function rt(principal, id, instance) {
  const version = Buffer.alloc(4); version.writeUInt32BE(1);
  return Buffer.concat([enc('MBP1/reconnect/v1'),version,enc(id),enc(principal.browser),enc(principal.verifiedOrigin),enc(instance)]);
}
async function envelope(key, direction) {
  const imported = await webcrypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']);
  let sequence = 0;
  return async (data, encrypt) => {
    const seq = Buffer.alloc(8); seq.writeBigUInt64BE(BigInt(sequence++));
    const iv = Buffer.alloc(12); iv.writeUInt32BE(direction); seq.copy(iv,4);
    const options = {name:'AES-GCM',iv,additionalData:Buffer.from('MBP1/env/v1')};
    if (encrypt) return Buffer.concat([seq,Buffer.from(await webcrypto.subtle.encrypt(options,imported,data))]);
    assert.deepEqual(Buffer.from(data).subarray(0,8),seq);
    return Buffer.from(await webcrypto.subtle.decrypt(options,imported,Buffer.from(data).subarray(8)));
  };
}
function runtime({ badMac = false, selectionKinds = ['direct'], taskReveal = false } = {}) {
  const storage = {};
  const requests = [], sockets = [], frames = [];
  const key = Buffer.alloc(32,7), id = 'test-credential', instance = 'local-motrix-instance';
  let principal;
  class Socket {
    readyState = 0;
    listeners = new Map();
    serverTail = Promise.resolve();
    constructor(url, protocol) {
      this.url = url; sockets.push(this);
      assert.equal(protocol,'motrix-bridge.v1');
      this.S = randomBytes(32);
      setImmediate(() => {
        this.readyState = 1; this.emit('open',{});
        if (url.includes('/pair?')) return;
        this.emit('message',{data:JSON.stringify({type:'reconnectChallenge',protocolVersion:1,S:encode(this.S)})});
      });
    }
    addEventListener(name,fn) { if(!this.listeners.has(name)) this.listeners.set(name,new Set());this.listeners.get(name).add(fn); }
    removeEventListener(name,fn) { this.listeners.get(name)?.delete(fn); }
    emit(name,event) { for(const fn of [...(this.listeners.get(name)||[])]) fn(event); }
    send(data) {
      this.serverTail = this.serverTail.then(async () => {
        if (typeof data === 'string') {
          const frame = JSON.parse(data); frames.push(frame);
          if(frame.type === 'pakeA') { this.emit('message',{data:JSON.stringify({type:'pairError',code:'aborted'})}); return; }
          if(frame.type === 'pairHello') {
            this.emit('message',{data:JSON.stringify({type:'pairAccept',protocolVersion:1,instanceId:instance})}); return;
          }
          assert.equal(frame.type,'reconnectResponse');
          const C = decode(frame.C), transcript = rt(principal,id,instance);
          const mac = label => createHmac('sha256',key).update(Buffer.concat([Buffer.from(label),this.S,C,transcript])).digest();
          assert.equal(frame.mac,encode(mac('MBP1-R/c')));
          const salt = Buffer.concat([this.S,C]);
          this.read = await envelope(Buffer.from(hkdfSync('sha256',key,salt,'MBP1-traffic-c2s',32)),1);
          this.write = await envelope(Buffer.from(hkdfSync('sha256',key,salt,'MBP1-traffic-s2c',32)),2);
          this.emit('message',{data:JSON.stringify({type:'reconnectAccept',mac:encode(badMac ? Buffer.alloc(32) : mac('MBP1-R/s'))})});
          return;
        }
        const request = JSON.parse((await this.read(data,false)).toString()); requests.push(request);
        if (request.id === undefined) return;
        const result = request.method === 'motrix/initialize'
          ? {protocolVersion:'1.0',server:{runtime:'electron',name:'Motrix',version:'2.4.5'},capabilities:{progress:true,cancellation:true,selectionKinds,taskReveal}}
          : request.method === 'download/submit' ? {taskId:'durable-task-id'}
          : ['task/reveal','task/pause','task/resume'].includes(request.method) ? {ok:true}
          : {tasks:[{id:'finished-task',status:'completed',progress:1,bytesDone:100,bytesTotal:100}],total:1};
        await this.push({jsonrpc:'2.0',id:request.id,result});
      });
    }
    async push(message) {
      const sealed = await this.write(Buffer.from(JSON.stringify(message)),true);
      this.emit('message',{data:Uint8Array.from(sealed).buffer});
    }
    close() { if(this.readyState===3)return;this.readyState=3;this.emit('close',{}); }
  }
  const api = {runtime:{id:'downlink-test',getURL:()=> 'chrome-extension://downlink-test/',getManifest:()=>({version:'1.3.17'})},storage:{local:{
    async get(query) { if(typeof query==='string')return Object.hasOwn(storage,query) ? {[query]:storage[query]} : {};return {...query,...storage}; },
    async set(values) { Object.assign(storage,structuredClone(values)); }, async remove(name) { delete storage[name]; },
  }}};
  const context = {console,TextEncoder,TextDecoder,URL,Uint8Array,ArrayBuffer,DataView,AbortController,AbortSignal,
    crypto:webcrypto,chrome:api,navigator:{language:'zh-CN',userAgent:'Chrome/130'},WebSocket:Socket,
    btoa,atob,setTimeout,clearTimeout,
    fetch: async url => ({ok:true,json:async()=> String(url).endsWith('/nonce') ? {nonce:encode(Buffer.alloc(16,1))} : {app:'motrix-bridge',runtime:'electron',instanceId:instance,appVersion:'2.4.5'}}),
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT,'lib/motrix-client.js'),'utf8'),context);
  const client = new context.MotrixProtocol.MotrixClient();
  return {client,context,storage,requests,sockets,frames,async seed() {
    principal = await client.principal();
    await client.creds.writeProvisionalUnacked(principal,{credentialId:id,mutualKey:encode(key)},instance);
    await client.creds.markCommitUncertain(id);
    await client.creds.commitAndActivate(id,principal,instance);
    return principal;
  }};
}

test('Motrix reconnect authenticates before encrypted MDXP and reads durable completed tasks',async () => {
  const r = runtime();await r.seed();
  await r.client.connect();
  assert.equal(r.client.state,'connected');
  assert.equal(r.requests[0].method,'motrix/initialize');
  await r.sockets[0].serverTail;
  assert.equal(r.requests[1].method,'motrix/initialized');
  const list = await r.client.request('task/list',{status:'completed'});
  assert.equal(list.tasks[0].status,'completed');
  assert.ok(r.sockets[0].url.endsWith('/v1'));
  r.client.disconnect();
});

test('Motrix rejects an invalid peer MAC without sending application data or erasing credentials',async () => {
  const r = runtime({badMac:true});const principal = await r.seed();
  await assert.rejects(r.client.connect());
  assert.equal(r.requests.length,0);
  assert.equal((await r.client.creds.recoverOrder(principal)).length,1);
  assert.equal(r.client.state,'disconnected');
});

test('Motrix submits HTTP credentials as structured cookies and uses app task IDs',async () => {
  const r = runtime();await r.seed();
  const result = await r.client.submit({url:'https://example.com/file.zip',filename:'file.zip',headers:{cookie:'session=abc=123; other=xyz',referer:'https://example.com/'}});
  assert.equal(result.taskId,'durable-task-id');
  const request = r.requests.find(req=>req.method==='download/submit');
  assert.equal(request.params.selection.primary.headers.cookie,undefined);
  assert.equal(request.params.selection.primary.cookies[0].value,'abc=123');
  assert.equal(request.params.selection.primary.cookies[0].domain,'example.com');
  assert.ok(request.params.idempotencyKey.length>=8);
  r.client.disconnect();
});

test('Motrix magnet submission uses the official magnet selection',async () => {
  const r = runtime();await r.seed();
  await r.client.submit({url:'magnet:?xt=urn:btih:example',filename:'example'});
  const request=r.requests.find(req=>req.method==='download/submit');
  assert.equal(request.params.selection.kind,'magnet');
  r.client.disconnect();
});

test('Motrix connection failure preserves saved pairing and never falls back to aria2',async () => {
  const r = runtime();const principal=await r.seed();
  r.context.fetch=async()=>{throw new Error('offline')};
  await assert.rejects(r.client.connect(),/未发现/);
  assert.equal((await r.client.creds.recoverOrder(principal)).length,1);
  assert.equal(r.requests.length,0);
});

test('Motrix adapter maps app completion and restricts control requests to extension pages',async () => {
  const listeners=[];
  const context={chrome:{runtime:{getURL:()=> 'chrome-extension://downlink/',onMessage:{addListener(fn){listeners.push(fn)}}}},setInterval(){},Date};context.globalThis=context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT,'lib/background-motrix.js'),'utf8'),context);
  const mapped=context.BackgroundMotrix.normalizeTask({id:'durable',status:'completed',name:'file',bytesDone:69,bytesTotal:100,speedBps:0});
  assert.equal(mapped.status,'complete');assert.equal(mapped.completedLength,100);assert.equal(mapped.provider,'motrix');
  const bridge=context.BackgroundMotrix.createBridge();
  await assert.rejects(bridge.handle({type:'MOTRIX_RPC',method:'task/list'},{url:'https://example.com/'}),/仅扩展页面/);
  await assert.rejects(bridge.rpc('aria2.addUri'),/不支持/);
});

test('Initial Motrix pairing requests a code without treating pairAccept as approval',async () => {
  const r=runtime();
  const connecting=r.client.connect(true,16802);
  const rejected=assert.rejects(connecting);
  for(let i=0;i<30 && !r.client.codeWaiter;i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.client.state,'awaiting-code',r.client.error);
  assert.equal(r.frames[0].type,'pairHello');
  assert.equal(r.frames[0].claimedExtensionId,'downlink-test');
  assert.equal(r.requests.length,0);
  assert.throws(()=>r.client.code('bad'),/8 位/);
  const principal=await r.client.principal();
  assert.equal((await r.client.creds.recoverOrder(principal)).length,0);
  r.client.disconnect();await rejected;
});


test('Motrix first-pair derives SPAKE2 shares without transmitting the pairing code',async () => {
  const r=runtime();const connecting=r.client.connect(true,16802);const rejected=assert.rejects(connecting);
  for(let i=0;i<30&&!r.client.codeWaiter;i++)await new Promise(resolve=>setImmediate(resolve));
  r.client.code('01234567');await rejected;
  assert.ok(r.frames.some(frame=>frame.type==='pakeA'));
  assert.ok(!JSON.stringify(r.frames).includes('01234567'));
  assert.equal(r.requests.length,0);
});

test('Selecting Motrix dispatches to its adapter and never to aria2 RPC',async () => {
  let accepted,submitted;
  const context={fetch:async()=>{throw new Error('unexpected aria2 HTTP')},DownlinkMotrix:{send:async task=>{submitted=task;return{ok:true,gid:'app-task-id'}}},console};context.globalThis=context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT,'lib/background-downloaders.js'),'utf8'),context);
  const clients=context.BackgroundDownloaders.createClients({getConfig:()=>({downloaderType:'motrix'}),notify(){},onTaskAccepted:value=>{accepted=value}});
  const result=await clients.sendTask({url:'https://example.com/file.zip',filename:'file.zip'});
  assert.equal(result.gid,'app-task-id');assert.equal(submitted.url,'https://example.com/file.zip');
  assert.equal(accepted.provider,'motrix');assert.equal(accepted.trackable,true);
});

test('Motrix sniffed file keeps its signed URL and credentials without replaying playback ranges', async () => {
  const r = runtime();
  await r.seed();
  const url = 'https://cdn.example.com/video.mp4?token=a%2Bb&part=1';
  try {
    await r.client.submit({
      url, filename: 'video.mp4', taskOrigin: 'media-sniffing',
      headers: { Range: 'bytes=1024-', 'if-range': '"etag"', 'if-none-match': '"etag"',
        referer: 'https://example.com/watch', cookie: 'session=abc', authorization: 'Bearer media' },
    });
    const { selection } = r.requests.find(req => req.method === 'download/submit').params;
    assert.equal(selection.kind, 'direct');
    assert.equal(selection.primary.url, url);
    assert.deepEqual(selection.primary.headers, {
      referer: 'https://example.com/watch', authorization: 'Bearer media',
    });
    assert.equal(selection.primary.cookies[0].value, 'abc');
  } finally {
    r.client.disconnect();
  }
});

test('Motrix submits sniffed HLS and DASH with the advertised stream kind', async () => {
  const r = runtime({ selectionKinds: ['direct', 'hls', 'dash'] });
  await r.seed();
  try {
    for (const [kind, extension] of [['hls', 'm3u8'], ['dash', 'mpd']]) {
      const url = `https://cdn.example.com/manifest?type=${kind}`;
      await r.client.submit({
        url, filename: `video.${extension}`, streamProtocol: kind, taskOrigin: 'media-sniffing',
        headers: { range: 'bytes=0-4095' },
      });
      const { selection, meta } = r.requests.at(-1).params;
      assert.equal(selection.kind, kind);
      assert.equal(selection.container, 'mp4');
      assert.equal(selection.primary.url, url);
      assert.deepEqual(selection.primary.headers, {});
      assert.equal(meta.suggestedFilename, 'video.mp4');
    }
  } finally {
    r.client.disconnect();
  }
});

test('Motrix does not submit a sniffed stream as a file when the host lacks stream support', async () => {
  const r = runtime();
  await r.seed();
  try {
    await assert.rejects(r.client.submit({
      url: 'https://cdn.example.com/video.m3u8', streamProtocol: 'hls', taskOrigin: 'media-sniffing',
    }), /不支持 HLS/);
    assert.equal(r.requests.some(req => req.method === 'download/submit'), false);
  } finally {
    r.client.disconnect();
  }
});

test('Motrix submits one mux task with separately scoped video and audio resources', async () => {
  const r = runtime({ selectionKinds: ['direct', 'mux'] });
  await r.seed();
  const video = {
    url: 'https://video.example.com/track.m4s?token=1', taskOrigin: 'media-sniffing',
    headers: {
      range: 'bytes=1024-', 'user-agent': 'test browser', cookie: 'v=1',
      Host: 'video.example.com', 'Sec-Fetch-Site': 'same-site', Priority: 'u=2',
      Referer: 'https://example.com/watch?video-only=1', Origin: 'https://example.com',
    },
  };
  const audio = {
    url: 'https://audio.example.com/track.m4s?token=2', taskOrigin: 'media-sniffing',
    headers: {
      'if-range': '"etag"', 'user-agent': 'test browser', cookie: 'a=2',
      host: 'audio.example.com', 'sec-fetch-site': 'cross-site', priority: 'u=4',
      referer: 'https://example.com/watch', origin: 'https://example.com',
    },
  };
  try {
    const task = { url: video.url, filename: 'movie.mkv', mux: { video, audio, container: 'mkv' } };
    const result = await r.client.submit(task);
    assert.equal(result.taskId, 'durable-task-id');
    const [request] = r.requests.filter(req => req.method === 'download/submit');
    const { selection, meta } = request.params;
    assert.equal(selection.kind, 'mux');
    assert.equal(selection.container, 'mkv');
    assert.equal(meta.suggestedFilename, 'movie.mkv');
    assert.equal(selection.video.url, video.url);
    assert.equal(selection.audio.url, audio.url);
    assert.deepEqual(selection.video.headers, {
      'user-agent': 'test browser', Referer: 'https://example.com/', Origin: 'https://example.com',
    });
    assert.deepEqual(selection.audio.headers, {
      'user-agent': 'test browser', referer: 'https://example.com/watch', origin: 'https://example.com',
      host: 'audio.example.com', 'sec-fetch-site': 'cross-site', priority: 'u=4',
    });
    assert.equal(selection.video.cookies[0].domain, 'video.example.com');
    assert.equal(selection.audio.cookies[0].domain, 'audio.example.com');

    video.headers.authorization = 'Bearer video-only';
    await assert.rejects(r.client.submit(task), error =>
      error.actionable === true && /无法与音频共用/.test(error.message));
    assert.equal(r.requests.filter(req => req.method === 'download/submit').length, 1);
  } finally {
    r.client.disconnect();
  }
});

test('Motrix does not submit a merge if the host lacks mux capability', async () => {
  const r = runtime();
  await r.seed();
  const url = 'https://example.com/video.mp4';
  try {
    await assert.rejects(r.client.submit({
      url, mux: { video: { url }, audio: { url: 'https://example.com/audio.m4a' }, container: 'mp4' },
    }), /不支持 音视频合并/);
    assert.equal(r.requests.some(req => req.method === 'download/submit'), false);
  } finally {
    r.client.disconnect();
  }
});


test('Motrix reveals a completed download by task ID only when the host supports it', async () => {
  for (const taskReveal of [false, true]) {
    const r = runtime({ taskReveal });
    await r.seed();
    r.context.MotrixProtocol.MotrixClient = function () { return r.client; };
    r.context.chrome.runtime.onMessage = { addListener() {} };
    r.context.setInterval = () => {};
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'lib/background-motrix.js'), 'utf8'), r.context);
    const bridge = r.context.BackgroundMotrix.createBridge();
    try {
      const result = await bridge.reveal('finished-task');
      const requests = r.requests.filter(request => request.method === 'task/reveal');
      assert.equal(result.ok, taskReveal);
      assert.equal(requests.length, taskReveal ? 1 : 0);
      if (taskReveal) assert.deepEqual(requests[0].params, { taskId: 'finished-task' });
      else assert.match(result.error, /当前 Motrix 版本不支持/);
    } finally {
      r.client.disconnect();
    }
  }
});

test('Motrix sends pause and resume with the task ID and refreshes after each acknowledgement', async () => {
  const r = runtime();
  await r.seed();
  r.context.MotrixProtocol.MotrixClient = function () { return r.client; };
  r.context.chrome.runtime.onMessage = { addListener() {} };
  r.context.setInterval = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'lib/background-motrix.js'), 'utf8'), r.context);
  const bridge = r.context.BackgroundMotrix.createBridge();
  try {
    assert.equal((await bridge.setPaused('task-id', true)).ok, true);
    assert.equal((await bridge.setPaused('task-id', false)).ok, true);
    const operations = r.requests.filter(request => request.method.startsWith('task/'));
    assert.deepEqual(operations.map(request => request.method), ['task/pause', 'task/list', 'task/resume', 'task/list']);
    assert.deepEqual(operations[0].params, { taskId: 'task-id' });
    assert.deepEqual(operations[2].params, { taskId: 'task-id' });
  } finally {
    r.client.disconnect();
  }
});
