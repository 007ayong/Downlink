(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
    return;
  }
  root.FilenameLogic = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', 'ogv', 'm4s', 'flv']);
  const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4s']);

  function decodeBase64(payload) {
    const normalized = String(payload || '').replace(/\s+/g, '');
    if (typeof atob === 'function') return atob(normalized);
    return Buffer.from(normalized, 'base64').toString('binary');
  }

  function sanitizeFilenamePart(value = '') {
    return String(value)
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
  }

  function decodeTextWithCharset(bytes, charset = 'utf-8') {
    const normalized = String(charset || 'utf-8').trim().toLowerCase().replace(/_/g, '-');
    try {
      return new TextDecoder(normalized || 'utf-8').decode(new Uint8Array(bytes));
    } catch {
      try {
        return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      } catch {
        return bytes.map(byte => String.fromCharCode(byte)).join('');
      }
    }
  }

  function decodeRfc2047Words(value = '') {
    const text = String(value || '');
    if (!text.includes('=?')) return text;
    return text.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (match, charset, encoding, payload) => {
      try {
        let bytes = [];
        if (encoding.toLowerCase() === 'b') {
          const binary = decodeBase64(payload);
          bytes = Array.from(binary, ch => ch.charCodeAt(0));
        } else {
          const qp = payload.replace(/_/g, ' ');
          for (let i = 0; i < qp.length; i++) {
            const ch = qp[i];
            if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(qp.slice(i + 1, i + 3))) {
              bytes.push(parseInt(qp.slice(i + 1, i + 3), 16));
              i += 2;
            } else {
              bytes.push(ch.charCodeAt(0));
            }
          }
        }
        return decodeTextWithCharset(bytes, charset);
      } catch {
        return match;
      }
    });
  }

  function decodePercentEncodedText(value = '', charset = 'utf-8') {
    const input = String(value || '');
    if (!/%[0-9a-fA-F]{2}/.test(input)) return input;
    if (/^utf-?8$/i.test(String(charset || 'utf-8'))) {
      try {
        return decodeURIComponent(input);
      } catch {
        // fall through to byte-based decoding
      }
    }
    const bytes = [];
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (ch === '%' && i + 2 < input.length && /^[0-9A-Fa-f]{2}$/.test(input.slice(i + 1, i + 3))) {
        bytes.push(parseInt(input.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(ch.charCodeAt(0) & 0xff);
      }
    }
    return decodeTextWithCharset(bytes, charset);
  }

  function repairUtf8Mojibake(value = '') {
    const text = String(value || '');
    // Firefox can expose a UTF-8 filename as one Latin-1 character per byte.
    // Only try to reverse it when the text contains a UTF-8-looking byte pair
    // (or a C1 control), so legitimate names such as "café.txt" stay intact.
    if (!/[\u0080-\u009f]|[\u00c2-\u00f4][\u0080-\u00bf]/.test(text)) return text;
    const bytes = [];
    for (const ch of text) {
      const code = ch.codePointAt(0);
      if (code > 0xff) return text;
      bytes.push(code);
    }
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
      return decoded && decoded !== text ? decoded : text;
    } catch {
      return text;
    }
  }

  function decodeHttpFilename(value = '') {
    const text = decodeRfc2047Words(String(value || '').trim().replace(/^["']|["']$/g, ''));
    if (!text) return '';
    if (!/%[0-9a-fA-F]{2}/.test(text)) return repairUtf8Mojibake(text);
    try {
      return repairUtf8Mojibake(decodeURIComponent(text));
    } catch {
      return repairUtf8Mojibake(text);
    }
  }

  function filenameFromCD(cd) {
    if (!cd) return '';
    let match = cd.match(/filename\*\s*=\s*([^;]+)/i);
    if (match) {
      const rawValue = match[1].trim().replace(/^["']|["']$/g, '');
      const parts = rawValue.match(/^([^']*)'[^']*'(.*)$/);
      const charset = parts?.[1] || 'utf-8';
      const encodedPart = parts ? parts[2] : rawValue;
      const decoded = decodePercentEncodedText(encodedPart, charset);
      if (decoded) return decoded;
    }
    match = cd.match(/filename\s*=\s*["']?([^"';\r\n]+)["']?/i);
    return match ? decodeHttpFilename(match[1].trim().replace(/["']/g, '')) : '';
  }

  function extOf(str) {
    const match = (str || '').match(/\.([a-zA-Z0-9]+)(?:[?#]|$)/);
    return match ? match[1].toLowerCase() : '';
  }

  function filenameFromUrl(url = '', { download = false } = {}) {
    try {
      const parsed = new URL(url);
      const name = decodeHttpFilename(parsed.pathname.split('/').pop() || '');
      if (!download || extOf(name)) return name;
      // Only use an explicit hint for extensionless download paths.
      for (const key of ['filename', 'file_name']) {
        const hint = decodeHttpFilename(parsed.searchParams.get(key) || '');
        if (/[/\\\x00-\x1f]/.test(hint) || !extOf(hint) || isLowQualityFilename(hint)) continue;
        const safe = sanitizeFilenamePart(hint);
        if (extOf(safe) === extOf(hint)) return safe;
      }
      return name;
    } catch {
      try {
        return decodeHttpFilename(url.split('?')[0].split('/').pop() || '');
      } catch {
        return url.split('?')[0].split('/').pop() || '';
      }
    }
  }

  // Lanzou download links can move between CDN domains. On unfamiliar hosts,
  // accept fn only for the observed archive and dated executable path layouts.
  function filenameFromLanzouUrl(url = '', serverFilename = '') {
    try {
      const target = new URL(url);
      if (target.protocol !== 'https:' || target.port || target.username || target.password) return '';
      const pathFilename = filenameFromUrl(target.href);
      const ext = extOf(pathFilename);
      const node = /^(zip|exe)\d+\.webgetstore\.com$/.exec(target.host);
      if (!/^[a-f0-9]{32}\.(zip|exe)$/i.test(pathFilename)) return '';
      const knownLayout = /^\/archive\/[a-f0-9]{32}\.zip$/i.test(target.pathname) ||
        /^\/[a-f0-9]{32}\/[a-f0-9]{8}\/\d{4}\/\d{2}\/\d{2}\/[a-f0-9]{32}\.exe$/i.test(target.pathname);
      if (node ? node[1] !== ext : !knownLayout) return '';
      const names = target.searchParams.getAll('fn');
      if (names.length !== 1) return '';
      const name = names[0];
      const unsafe = /[\\/:*?"<>|\x00-\x1F\x7F-\x9F]|%[a-f0-9]{2}/i;
      if (!name || name.length > 255 || name !== name.trim() || unsafe.test(name) ||
          name.includes('\uFFFD') || extOf(name) !== ext || isLowQualityFilename(name)) return '';
      if (serverFilename && !unsafe.test(serverFilename) && !isLowQualityFilename(serverFilename)) return serverFilename;
      return name;
    } catch {
      return '';
    }
  }

  function extensionFromMime(mime = '') {
    const normalized = String(mime).split(';')[0].trim().toLowerCase();
    const map = {
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'video/ogg': 'ogv',
      'video/quicktime': 'mov',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'audio/aac': 'aac',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/webm': 'webm',
      'audio/ogg': 'ogg',
      'audio/opus': 'opus',
      'audio/flac': 'flac',
    };
    return map[normalized] || '';
  }

  function guessMediaExtension(url = '', mime = '') {
    return extOf(url) || extensionFromMime(mime);
  }

  function ensureFilenameExtension(filename = '', url = '', mime = '') {
    const cleanName = sanitizeFilenamePart(decodeHttpFilename(filename));
    const ext = guessMediaExtension(url, mime);
    if (!cleanName) return ext ? `media.${ext}` : 'media';
    if ((ext && extOf(cleanName) === ext) || /\.[a-z0-9]{2,5}$/i.test(cleanName)) return cleanName;
    return ext ? `${cleanName}.${ext}` : cleanName;
  }

  function isLowQualityFilename(filename = '') {
    const cleanName = sanitizeFilenamePart(filename).toLowerCase();
    if (!cleanName) return true;
    const basename = cleanName.replace(/\.[a-z0-9]{2,5}$/i, '');
    if (!basename) return true;
    if (/^(media|video|audio|play|stream|download|file|index|master|playlist|movie)$/.test(basename)) return true;
    if (/^[a-f0-9]{16,}(?:_\d+)?$/i.test(basename)) return true;
    if (/^\d{10,}$/.test(basename)) return true;
    if (/^\d{6,}(?:_da\d+)?(?:-\d+){2,}$/.test(basename)) return true;
    return false;
  }

  function pickDisplayFilename(item = {}) {
    const preferred = sanitizeFilenamePart(item.filename || '');
    if (preferred && !isLowQualityFilename(preferred)) return preferred;
    const urlName = sanitizeFilenamePart(filenameFromUrl(item.resourceUrl || ''));
    if (urlName && !isLowQualityFilename(urlName)) return urlName;
    // Both candidates are generic at this point. Prefer the URL basename
    // because it usually distinguishes manifests better than a server-wide
    // Content-Disposition placeholder such as "media" or "video".
    const genericName = urlName || preferred;
    const genericBasename = genericName.replace(/\.[a-z0-9]{2,5}$/i, '');
    const discriminator = genericBasename || (item.kind === 'audio' ? 'audio' : 'video');
    const pageTitle = sanitizeFilenamePart(item.pageTitle || '');
    if (pageTitle) return `${pageTitle}-${discriminator}`;
    const host = (() => {
      try {
        return new URL(item.pageUrl || item.referrer || item.resourceUrl || '').hostname.replace(/^www\./, '');
      } catch {
        return 'media';
      }
    })();
    return `${host || 'media'}-${discriminator}`;
  }

  function fallbackMediaFilename(item = {}) {
    return ensureFilenameExtension(pickDisplayFilename(item), item.resourceUrl, item.mime);
  }

  function mediaKindOf(url = '', mime = '', filename = '') {
    const normalizedMime = String(mime).split(';')[0].trim().toLowerCase();
    if (normalizedMime === 'text/plain') return '';
    if (normalizedMime.startsWith('video/')) return 'video';
    if (normalizedMime.startsWith('audio/')) return 'audio';
    const ext = extOf(url) || extOf(filename);
    const inVideo = VIDEO_EXTENSIONS.has(ext);
    const inAudio = AUDIO_EXTENSIONS.has(ext);
    if (inVideo && inAudio) return 'media';
    if (inVideo) return 'video';
    if (inAudio) return 'audio';
    return '';
  }

  return {
    sanitizeFilenamePart,
    decodeTextWithCharset,
    decodeRfc2047Words,
    decodePercentEncodedText,
    repairUtf8Mojibake,
    decodeHttpFilename,
    filenameFromCD,
    extOf,
    filenameFromUrl,
    filenameFromLanzouUrl,
    extensionFromMime,
    guessMediaExtension,
    ensureFilenameExtension,
    isLowQualityFilename,
    pickDisplayFilename,
    fallbackMediaFilename,
    mediaKindOf,
  };
});
