const test = require('node:test');
const assert = require('node:assert/strict');

const {
  decodeHttpFilename,
  filenameFromCD,
  filenameFromUrl,
  ensureFilenameExtension,
  pickDisplayFilename,
  fallbackMediaFilename,
  mediaKindOf,
} = require('../filename-logic.js');

test('decodes RFC 2047 Chinese filenames', () => {
  assert.equal(
    decodeHttpFilename('=?UTF-8?B?5Lit5paH5rWL6K+VLm1wNA==?='),
    '中文测试.mp4'
  );
});

test('decodes percent-encoded Chinese filenames', () => {
  assert.equal(
    decodeHttpFilename('%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.mp4'),
    '中文 空格.mp4'
  );
});

test('repairs Firefox filenames that decode UTF-8 bytes as Latin-1', () => {
  const firefoxFilename = Buffer.from('Lightroom#解锁设计.hcc', 'utf8').toString('latin1');
  assert.equal(decodeHttpFilename(firefoxFilename), 'Lightroom#解锁设计.hcc');
});

test('preserves legitimate Latin-1 filenames', () => {
  assert.equal(decodeHttpFilename('café.txt'), 'café.txt');
});

test('preserves plus signs while decoding percent-encoded filenames', () => {
  assert.equal(decodeHttpFilename('C++%20Primer.pdf'), 'C++ Primer.pdf');
  assert.equal(filenameFromUrl('https://example.com/files/C++%20Primer.pdf?token=1'), 'C++ Primer.pdf');
});

test('does not infer filenames from query parameters', () => {
  assert.equal(filenameFromUrl('https://example.com/download?filename=C++%20Primer.pdf'), 'download');
});

test('extracts UTF-8 filename* from content-disposition', () => {
  assert.equal(
    filenameFromCD("attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87%E6%B5%8B%E8%AF%95.mp4"),
    '中文测试.mp4'
  );
});

test('preserves plus signs in content-disposition filenames', () => {
  assert.equal(
    filenameFromCD("attachment; filename*=UTF-8''C++%20Primer.pdf"),
    'C++ Primer.pdf'
  );
  assert.equal(
    filenameFromCD('attachment; filename="C++%20Primer.pdf"'),
    'C++ Primer.pdf'
  );
});

test('extracts basic quoted Chinese filename from content-disposition', () => {
  assert.equal(
    filenameFromCD('attachment; filename="%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.mp4"'),
    '中文 空格.mp4'
  );
});

test('extracts Chinese filename from URL path', () => {
  assert.equal(
    filenameFromUrl('https://example.com/files/%E4%B8%AD%E6%96%87%E8%A7%86%E9%A2%91.mp4?token=1'),
    '中文视频.mp4'
  );
});

test('appends extension for Chinese filename when missing', () => {
  assert.equal(
    ensureFilenameExtension('中文测试', 'https://example.com/video', 'video/mp4'),
    '中文测试.mp4'
  );
});

test('prefers explicit Chinese media filename over generic placeholders', () => {
  assert.equal(
    pickDisplayFilename({
      filename: 'video',
      resourceUrl: 'https://cdn.example.com/%E4%B8%AD%E6%96%87%E5%90%8D.mp4',
      pageTitle: '播放页',
      kind: 'video',
    }),
    '中文名.mp4'
  );
});

test('falls back to page title and inferred extension when media filename is low quality', () => {
  assert.equal(
    fallbackMediaFilename({
      filename: 'media',
      resourceUrl: 'https://cdn.example.com/stream',
      pageTitle: '中文专辑',
      kind: 'audio',
      mime: 'audio/mpeg',
    }),
    '中文专辑-stream.mp3'
  );
});

test('prefers a generic URL basename over a generic content-disposition placeholder', () => {
  assert.equal(
    fallbackMediaFilename({
      filename: 'video.mp4',
      resourceUrl: 'https://cdn.example.com/master.m3u8',
      pageTitle: '示例节目',
      kind: 'video',
    }),
    '示例节目-master.m3u8'
  );
});

test('uses the page title while retaining generic media basenames for identification', () => {
  for (const basename of ['index', 'master', 'playlist', 'movie']) {
    assert.equal(
      fallbackMediaFilename({
        filename: `${basename}.m3u8`,
        resourceUrl: `https://cdn.example.com/${basename}.m3u8`,
        pageTitle: '示例节目',
        kind: 'video',
      }),
      `示例节目-${basename}.m3u8`
    );
  }
});

test('detects media kind from Chinese filenames and mime', () => {
  assert.equal(mediaKindOf('https://example.com/%E4%B8%AD%E6%96%87.mp4', ''), 'video');
  assert.equal(mediaKindOf('https://example.com/live.flv', ''), 'video');
  assert.equal(mediaKindOf('https://example.com/stream', 'audio/mpeg'), 'audio');
});

test('falls back to the page title for hexadecimal resource names with numeric suffixes', () => {
  const filename = '01ea87d3f8b3f6fd01037001a022cb79bc_108.mp4';
  assert.equal(pickDisplayFilename({ filename, pageTitle: 'Episode title' }),
    'Episode title-01ea87d3f8b3f6fd01037001a022cb79bc_108');
});

test('falls back to the page title for numeric resource names with hyphens', () => {
  assert.equal(pickDisplayFilename({
    filename: '123456789-1-30080.m4s',
    resourceUrl: 'https://example.com/123456789-1-30080.m4s',
    pageTitle: 'Episode title',
  }), 'Episode title-123456789-1-30080');
});

test('Lanzou ZIP hints replace opaque path names but not real server filenames', () => {
  const { filenameFromLanzouUrl } = require('../filename-logic.js');
  const raw = 'https://zip3.webgetstore.com/archive/edb0eb4255f672e9e839a92691477f5c.zip';
  const url = raw + '?fn=' + encodeURIComponent('报告+C++.zip');
  assert.equal(filenameFromLanzouUrl(url), '报告+C++.zip');
  assert.equal(filenameFromLanzouUrl(url.replace('zip3.', 'zip27.')), '报告+C++.zip');
  const exe = url.replace('zip3.', 'exe19.').replaceAll('.zip', '.exe');
  assert.equal(filenameFromLanzouUrl(exe), '报告+C++.exe');
  assert.equal(filenameFromLanzouUrl(exe.replace('exe19.', 'zip19.')), '');
  const alternateZip = url.replace('zip3.webgetstore.com', 'cdn.example.net');
  assert.equal(filenameFromLanzouUrl(alternateZip), '报告+C++.zip');
  assert.equal(filenameFromLanzouUrl(alternateZip, 'server-name.zip'), 'server-name.zip');
  const alternateExe = exe.replace('exe19.webgetstore.com/archive/', 'cdn.example.net/5edac4ef72a594de490f89737e4bfdaf/6b1965cd/2018/11/10/');
  assert.equal(filenameFromLanzouUrl(alternateExe), '报告+C++.exe');
  assert.equal(filenameFromLanzouUrl(alternateExe.replace('/2018/11/10/', '/files/')), '');
  assert.equal(filenameFromLanzouUrl(alternateZip.replace('/archive/', '/files/')), '');
  assert.equal(filenameFromLanzouUrl(url, 'server-name.zip'), 'server-name.zip');
  assert.equal(filenameFromLanzouUrl(url, 'server-name'), 'server-name');
  assert.equal(filenameFromLanzouUrl(url, 'edb0eb4255f672e9e839a92691477f5c.zip'), '报告+C++.zip');
  assert.equal(filenameFromUrl(url), 'edb0eb4255f672e9e839a92691477f5c.zip');
  for (const bad of ['evil.exe', '../evil.zip', 'folder\\evil.zip', 'evil%2Ffile.zip',
    'name\u0000.zip', 'evil.zip?x=', 'file.zip', ' name.zip', 'name.zip ']) {
    assert.equal(filenameFromLanzouUrl(raw + '?fn=' + encodeURIComponent(bad)), '', bad);
  }
  for (const bad of [raw, url + '&fn=other.zip', url.replace('zip3.webgetstore.com/archive/', 'zip3.webgetstore.com.invalid/files/'),
    url.replace('https:', 'http:'), url.replace('zip3.webgetstore.com', 'zip3.webgetstore.com:444'),
    url.replace('edb0eb4255f672e9e839a92691477f5c.zip', 'ordinary.zip')]) {
    assert.equal(filenameFromLanzouUrl(bad), '', bad);
  }
});

test('download hints resolve opaque paths without overriding file extensions or accepting paths', () => {
  const options = { download: true };
  const url = 'https://cdn.example.com/id?filename=Petit+Planet_1.0.0_APKPure.xapk';
  assert.equal(filenameFromUrl(url, options), 'Petit Planet_1.0.0_APKPure.xapk');
  assert.equal(filenameFromUrl(url.replace('id?', 'id.zip?'), options), 'id.zip');
  assert.equal(filenameFromUrl('https://cdn.example.com/id?file_name=..%2Fevil.exe', options), 'id');
  assert.equal(ensureFilenameExtension('com.HoYoverse.Planet', 'https://d.apkpure.com/b/XAPK/com.HoYoverse.Planet?version=latest'), 'com.HoYoverse.Planet');
});
