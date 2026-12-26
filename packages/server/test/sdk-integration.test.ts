import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { WebSocket } from 'ws';
import { setupClient } from './helpers/mcp.js';
import { waitFor } from './helpers/fake-rn.js';
import { WSClient } from '../../sdk/src/bridge/ws-client.js';
import { connectStateManager } from '../../sdk/src/connectors/state-connector.js';
import { connectAsyncStorage, connectMMKV } from '../../sdk/src/connectors/storage-connector.js';
import { connectNavigation } from '../../sdk/src/connectors/navigation-connector.js';
import { createDevtoolsMiddleware } from '../../sdk/src/connectors/redux-middleware.js';
import { createProfilerCallback } from '../../sdk/src/connectors/profiler-connector.js';
import { installConsoleInterceptor } from '../../sdk/src/interceptors/console-interceptor.js';
import { installErrorInterceptor } from '../../sdk/src/interceptors/error-interceptor.js';

vi.mock('../../sdk/src/utils/platform.js', () => ({ getAppId: () => 'com.example.app' }));

afterEach(() => vi.unstubAllGlobals());

async function connectedSDK() {
  vi.stubGlobal('WebSocket', WebSocket);
  const { stack, manager, call } = await setupClient();
  await manager.connect();
  const client = new WSClient(stack.sdkBridge.port, '127.0.0.1');
  client.connect();
  onTestFinished(() => client.disconnect());
  await waitFor(() => manager.sdkConnected);
  return { client, call, manager, bridge: stack.sdkBridge };
}

it('routes SDK warnings, errors and normal logs to their respective tools', async () => {
  const { client, call, manager } = await connectedSDK();
  const original = console;
  vi.stubGlobal('console', { ...original, warn: vi.fn(), error: vi.fn(), log: vi.fn() });
  const uninstall = installConsoleInterceptor(client);
  console.warn('attention');
  console.error('failure');
  console.log('info', { count: 2 }, null, undefined, 5, false);
  uninstall();
  vi.stubGlobal('console', original);
  await waitFor(() => manager.logManager.count > 0 && manager.errorManager.errorsCount > 0);
  expect((await call('get_warnings')).text).toContain('attention');
  expect((await call('get_errors')).text).toContain('failure');
  const logs = await call('get_console_logs');
  expect(logs.text).toContain('info');
  expect(logs.text).not.toMatch(/failure|attention/);
});

it('round-trips both storage backends and independent keys over a real SDK socket', async () => {
  const { client, call } = await connectedSDK();
  const detachAsync = connectAsyncStorage({
    getItem: async (key) => key === 'preferences' ? '{"theme":"dark","password":"hidden"}' : null,
    getAllKeys: async () => ['preferences', 'flags'], multiGet: async () => [],
  }, client);
  const detachMMKV = connectMMKV({ getString: () => 'blue', getAllKeys: () => ['color'] }, client);
  const [keys, preferences, missing, colors, color] = await Promise.all([
    call('get_storage_keys', { search: 'pref' }),
    call('get_storage_value', { key: 'preferences' }),
    call('get_storage_value', { key: 'missing' }),
    call('get_storage_keys', { backend: 'mmkv' }),
    call('get_storage_value', { backend: 'mmkv', key: 'color' }),
  ]);
  expect(keys.text).toContain('preferences');
  expect(keys.text).not.toContain('flags');
  expect(preferences.text).toContain('dark');
  expect(preferences.text).not.toContain('hidden');
  expect(missing.text).toContain('not found');
  expect(colors.text).toContain('color');
  expect(color.text).toContain('blue');
  detachAsync();
  detachMMKV();
});

it('captures deleted Redux slices, named store changes and profiler results', async () => {
  const { client, manager, call } = await connectedSDK();
  let state: Record<string, unknown> = { old: true };
  const store = { getState: () => state, subscribe: () => () => {} };
  const detach = connectStateManager(store, client, 'cart');
  const middleware = createDevtoolsMiddleware('cart');
  const dispatch = middleware(store)((action) => { state = { count: 2 }; return action; });
  expect((await call('get_state_diff', { store: 'cart' })).text).toContain('Baseline');
  dispatch({ type: 'REPLACE' });
  middleware._attachClient(client);
  createProfilerCallback(client)('Cart', 'mount', 10, 12, 3, 13);
  await waitFor(() => manager.renderManager.count === 1);
  expect((await call('get_render_profile')).text).toContain('Cart');
  expect((await call('get_state_diff', { store: 'cart' })).text).toContain('- old');
  expect((await call('get_app_state', { name: 'cart', path: 'count' })).text).toMatch(/\n2$/);
  expect((await call('get_action_log', { store_name: 'cart' })).text).toContain('old');
  middleware._detachClient();
  detach();
});

it('reads refreshed navigation state and redacts route parameters', async () => {
  const { client, bridge, call } = await connectedSDK();
  let screen = 'First';
  const route = () => ({ name: screen, key: screen, params: { password: 'private-value' } });
  const detach = connectNavigation({
    getRootState: () => ({ routes: [route()] }), getCurrentRoute: route, addListener: () => () => {},
    navigate: (name) => { screen = name; },
  }, client);
  expect((await call('get_navigation_state')).text).toContain('First');
  expect(bridge.navigate('Next')).toBe(true);
  const result = await call('get_navigation_state');
  expect(result.text).toContain('Next');
  expect(result.text).not.toContain('private-value');
  detach();
});

it('forwards fatal errors to the original handler and restores it on teardown', async () => {
  const { client, manager, call } = await connectedSDK();
  const original = vi.fn();
  let handler = original;
  vi.stubGlobal('ErrorUtils', { getGlobalHandler: () => handler, setGlobalHandler: (next: typeof original) => { handler = next; } });
  const uninstall = installErrorInterceptor(client);
  const error = new Error('Crash');
  error.stack = 'Error: Crash\n    at render (App.js:12:3)\n    at index.js:18:4';
  handler(error, true);
  uninstall();
  expect(handler).toBe(original);
  expect(original).toHaveBeenCalledWith(error, true);
  await waitFor(() => manager.errorManager.errorsCount > 0);
  expect((await call('get_errors')).text).toMatch(/FATAL.*Crash.*\n.*App.js:12:3/);
});
