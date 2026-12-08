(function initArchiveVolumes(global) {
  // A bare numeric suffix (e.g. .001) is not enough to infer an archive.
  // Each range has an independent, reserved capture rule identifier.
  const index = '(?:00[1-9]|0[1-9][0-9]|[1-9][0-9]{2})';
  const rules = [
    { id: '@volume-7z', type: '7z', first: '.7z.001', last: '.7z.999', pattern: String.raw`\.7z\.` + index },
    { id: '@volume-zip', type: 'zip', first: '.zip.001', last: '.zip.999', pattern: String.raw`\.zip\.` + index },
    { id: '@volume-z', type: 'zip', first: '.z01', last: '.z99', pattern: String.raw`\.z(?:0[1-9]|[1-9][0-9])` },
    { id: '@volume-r', type: 'rar', first: '.r00', last: '.r99', pattern: String.raw`\.r[0-9]{2}` },
  ].map((rule) => ({
    ...rule,
    filenameMatcher: new RegExp('^.+(?:' + rule.pattern + ')$', 'i'),
    suffixMatcher: new RegExp('^(?:' + rule.pattern + ')$', 'i'),
  }));
  const families = rules.map(({ id, type, first, last }) => ({ id, type, first, last }));

  function familyForSuffix(value) {
    const suffix = '.' + String(value || '').replace(/^\./, '');
    const index = rules.findIndex((rule) => rule.suffixMatcher.test(suffix));
    return families[index] || null;
  }

  function suffixPatterns(extensions) {
    const selected = new Set(extensions || []);
    return rules.filter(({ id }) => selected.has(id)).map(({ pattern }) => pattern);
  }

  function matchesFilename(filename, extensions = []) {
    const leaf = String(filename || '').split(/[\\/]/).pop();
    return rules.some(({ id, filenameMatcher }) => extensions.includes(id) && filenameMatcher.test(leaf));
  }

  function matchesUrl(url, extensions) {
    try {
      const parsed = new URL(url);
      return ['http:', 'https:'].includes(parsed.protocol) && matchesFilename(parsed.pathname, extensions);
    } catch {
      return false;
    }
  }

  const api = { families, familyForSuffix, suffixPatterns, matchesFilename, matchesUrl };
  global.ArchiveVolumes = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
