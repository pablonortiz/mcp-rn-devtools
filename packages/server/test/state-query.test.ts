import vm from 'node:vm';
import { expect, it, vi } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { AGENT_GLOBAL_KEY } from '../src/cdp/agent-script.js';
import { healthyAppResponses } from './helpers/fake-rn.js';

const state = { products: [{ count: 0, selected: false }], user: { token: 'hidden' }, selection: null };

async function stateClient(channel: string) {
  const context = vm.createContext({});
  const getState = vi.fn(() => state);
  const { call, manager, stack } = await setupClient({
    respond(expression) {
      if (!expression.includes(AGENT_GLOBAL_KEY)) return healthyAppResponses(expression);
      const result = vm.runInContext(expression, context);
      context[AGENT_GLOBAL_KEY].stores.redux = { getState };
      return result;
    },
  });
  if (channel === 'sdk') {
    manager.sdkConnected = true;
    vi.spyOn(stack.sdkBridge, 'getAppState').mockImplementation(async () => {
      const snapshot = { name: 'redux', state: getState(), timestamp: 1 };
      manager.stateManager.addSnapshot(snapshot);
      return snapshot;
    });
  }
  return { call, getState, manager };
}

for (const channel of ['agent', 'sdk']) {
  it(`reads multiple paths from one ${channel} snapshot and masks each path`, async () => {
    const { call, getState } = await stateClient(channel);
    const paths = ['products.0.count', 'products.0.selected', 'selection', 'user.token', 'absent'];
    const result = await call('get_app_state', { paths });
    expect(result.error).toBe(false);
    expect(result.text).toContain('"products.0.count": 0');
    expect(result.text).toContain('"products.0.selected": false');
    expect(result.text).toContain('"selection": null');
    expect(result.text).toContain('"user.token": "[REDACTED]"');
    expect(result.text).toContain('"absent": "[missing]"');
    expect(getState).toHaveBeenCalledTimes(1);
  });

  it(`resolves a path with no store name via ${channel} and distinguishes missing from null`, async () => {
    const { call } = await stateClient(channel);
    expect((await call('get_app_state', { path: 'selection' })).text).toMatch(/\nnull$/);
    for (const path of ['user.unknown', 'toString', 'products.5']) {
      expect((await call('get_app_state', { path })).text).toContain('not found');
    }
  });
}

it('rejects conflicting paths and never caches a subtree as the whole store', async () => {
  const { call, manager } = await stateClient('agent');
  expect((await call('get_app_state', { path: 'products', paths: ['selection'] })).error).toBe(true);
  await call('get_app_state', { path: 'products' });
  expect(manager.stateManager.getState('redux').found).toBe(false);
});
