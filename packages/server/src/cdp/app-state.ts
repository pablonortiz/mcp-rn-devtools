// Read the live singleton only. Requiring AppState can install native listeners,
// and the native initialAppState constant can be stale after a login handoff.
export const APP_STATE_EXPRESSION = String.raw`(function() {
  try {
    var metro = globalThis.__r;
    if (!metro || typeof metro.getModules !== 'function') return null;
    var state = null;
    var path = /(?:^|[\\/])react-native[\\/]Libraries[\\/]AppState[\\/]AppState\.js$/;
    metro.getModules().forEach(function(record) {
      if (state || !record || !record.isInitialized || !path.test(record.verboseName)) return;
      var exported = record.publicModule.exports;
      var main = Object.getOwnPropertyDescriptor(exported, 'default');
      var current = Object.getOwnPropertyDescriptor(main ? main.value : exported, 'currentState');
      var value = current && current.value;
      if (value === 'active' || value === 'background' || value === 'inactive') state = value;
    });
    return state;
  } catch (error) { return null; }
})()`;

export function isAppPaused(state: unknown): boolean {
  return state === 'background' || state === 'inactive';
}

export function foregroundHint(state?: unknown): string {
  if (state === 'active') return '';
  if (!isAppPaused(state)) return 'If the app is in the background, bring it back to the foreground.';
  const status = state === 'background' ? 'in the background' : 'inactive';
  return `React Native reports the app is ${status}. Bring it back to the foreground.`;
}
