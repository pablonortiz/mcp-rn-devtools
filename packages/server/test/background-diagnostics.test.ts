import vm from 'node:vm';
import { expect, it, vi } from 'vitest';
import { CDPRequestTimeoutError } from '../src/cdp/connection.js';
import { setupClient } from './helpers/mcp.js';

const pending = { expression: 'new Promise(() => {})', await_promise: true, timeout_ms: 100 };

async function runtime(currentState: string | null) {
  const appState = { currentState };
  const record = {
    verboseName: 'node_modules/react-native/Libraries/AppState/AppState.js',
    isInitialized: true,
    publicModule: { exports: { default: appState } },
  };
  const getModules = vi.fn(() => new Map([[12, record]]));
  const metro = Object.assign(vi.fn(), { getModules });
  const context = vm.createContext({ __r: metro });
  const { call } = await setupClient({ respond: (expression) => vm.runInContext(expression, context) });
  return { call, context, appState, record, metro };
}

it('explains missing navigation in the background and rediscovers it immediately on resume', async () => {
  const { call, context, appState, metro } = await runtime('background');
  const response = await call('get_navigation_state');
  expect(response.text).toMatch(/in the background/i);
  expect(response.text).toMatch(/foreground/i);
  expect(response.text).not.toMatch(/No navigation container|install/i);

  appState.currentState = 'active';
  const value = { getCurrentRoute: () => ({ name: 'Home' }), getRootState: () => ({ index: 0 }) };
  context.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map([[1, {}]]),
    getFiberRoots: () => new Set([{ current: { memoizedProps: { value } } }]),
  };
  expect((await call('get_navigation_state')).text).toContain('Home');
  expect(metro.getModules).toHaveBeenCalledTimes(1);
  expect(metro).not.toHaveBeenCalled();
});

it('reads AppState only at the deadline and never repeats the expression', async () => {
  const { call, context, metro, appState } = await runtime('active');
  context.pause = vi.fn(() => { appState.currentState = 'background'; });
  const response = await call('evaluate_js', { ...pending, expression: 'pause(); new Promise(() => {})' });
  expect(response.error).toBe(true);
  expect(response.text).toContain('did not settle within 100ms');
  expect(response.text).toMatch(/in the background/i);
  expect(response.text).toMatch(/foreground/i);
  expect(context.pause).toHaveBeenCalledTimes(1);
  expect(metro.getModules).toHaveBeenCalledTimes(1);
  expect(Object.keys(context.__RN_DEVTOOLS_EVAL__)).toHaveLength(0);
});

it('keeps the original diagnostics for a foreground app', async () => {
  const { call } = await runtime('active');
  const navigation = await call('get_navigation_state');
  expect(navigation.text).toContain('No navigation container found');
  expect(navigation.text).not.toMatch(/background|foreground/);
  expect((await call('evaluate_js', pending)).text).toBe('Evaluation error: Promise did not settle within 100ms');
});

it('distinguishes inactive from background and leaves settled promises alone', async () => {
  const { call, metro } = await runtime('inactive');
  const evaluate = (expression: string) => call('evaluate_js', { ...pending, expression });
  expect(await evaluate('Promise.resolve(42)')).toEqual({ text: '42', error: false });
  expect(await evaluate('Promise.reject("failed")')).toEqual({ text: 'Evaluation error: failed', error: true });
  expect(metro.getModules).not.toHaveBeenCalled();
  expect((await call('get_navigation_state')).text).toContain('inactive');
  expect((await call('evaluate_js', pending)).text).toContain('inactive');
});

it('gives conditional advice when Metro cannot confirm the state, without loading anything', async () => {
  const { call, record, context, metro } = await runtime('background');
  record.isInitialized = false;
  const navigation = await call('get_navigation_state');
  expect(navigation.text).toMatch(/if the app is in the background/i);
  expect(navigation.text).not.toContain('No navigation container');
  expect(metro).not.toHaveBeenCalled();
  delete context.__r;
  expect((await call('evaluate_js', pending)).text).toMatch(/if the app is in the background/i);
});

it('ignores unrelated modules and never invokes lazy AppState getters', async () => {
  const { call, record } = await runtime('background');
  record.verboseName = 'src/Libraries/AppState/AppState.js';
  expect((await call('get_navigation_state')).text).toMatch(/if the app is in the background/i);
  record.verboseName = 'node_modules/react-native/Libraries/AppState/AppState.js';
  const getter = vi.fn();
  Object.defineProperty(record.publicModule.exports, 'default', { get: getter });
  expect((await call('get_navigation_state')).text).toMatch(/if the app is in the background/i);
  expect(getter).not.toHaveBeenCalled();
});

it('suggests checking the foreground when CDP stops answering, without another evaluation', async () => {
  const { call, manager } = await setupClient();
  await manager.connect();
  const timeout = new CDPRequestTimeoutError('CDP request timeout: Runtime.evaluate');
  const send = vi.spyOn(manager.cdp, 'send').mockRejectedValue(timeout);
  const navigation = await call('get_navigation_state');
  expect(navigation.text).toMatch(/if the app is in the background/i);
  expect(navigation.text).not.toContain('No navigation container');
  const evaluation = await call('evaluate_js', pending);
  expect(evaluation.error).toBe(true);
  expect(evaluation.text).toContain('CDP request timeout');
  expect(evaluation.text).toMatch(/if the app is in the background/i);
  expect(send).toHaveBeenCalledTimes(2);
});
