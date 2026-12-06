// What-if for fix 1A (docs/agent-activity-ui-slowdown-2026-12.md): reuse one Intl.DateTimeFormat per (locale, options)
// instead of constructing a new one on every render. Inject with browser_probe.py --init-script to measure the gain.
(() => {
  const Native = Intl.DateTimeFormat;
  const cache = new Map();
  function Cached(locales, options) {
    const key = JSON.stringify([locales, options]);
    let f = cache.get(key);
    if (!f) { f = new Native(locales, options); cache.set(key, f); }
    return f;
  }
  Cached.prototype = Native.prototype;
  Cached.supportedLocalesOf = Native.supportedLocalesOf;
  Intl.DateTimeFormat = Cached;
})();
