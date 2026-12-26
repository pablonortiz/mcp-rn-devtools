import vm from 'node:vm';
import { expect, it, vi } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { healthyAppResponses } from './helpers/fake-rn.js';

async function runtime() {
  const load = vi.fn();
  const getter = vi.fn();
  const exports = Object.defineProperty({ fetchList: 'private-value' }, 'current', { get: getter, enumerable: true });
  const modules = new Map([
    [0, { verboseName: 'src/Orders.ts', isInitialized: true, publicModule: { exports } }],
    [1, { verboseName: 'src/OrdersList.ts', isInitialized: false }],
    [2, { verboseName: 'src/User.ts', isInitialized: true }],
  ]);
  const context = vm.createContext({ __r: Object.assign(load, { getModules: () => modules }) });
  const { call } = await setupClient({
    respond: (expression) => expression.includes('getModules')
      ? vm.runInContext(expression, context) : healthyAppResponses(expression),
  });
  return { call, load, getter, context };
}

it('finds Metro modules by partial name and lists only export names without requiring modules', async () => {
  const { call, load, getter } = await runtime();
  const result = await call('find_modules', { search: 'orders', include_exports: true });
  expect(result.error).toBe(false);
  expect(result.text).toContain('src/Orders.ts');
  expect(result.text).toContain('fetchList');
  expect(result.text).toContain('current');
  expect(result.text).toContain('uninitialized');
  expect(result.text).not.toMatch(/User|private-value/);
  expect(getter).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

it('pages matches and treats the query literally', async () => {
  const { call } = await runtime();
  const result = await call('find_modules', { search: 'orders', offset: 1, limit: 1 });
  expect(result.text).toContain('OrdersList');
  expect(result.text).not.toContain('Orders.ts');
  expect((await call('find_modules', { search: '.*' })).text).toMatch(/No modules/);
});

it('explains when Metro does not expose its module registry', async () => {
  const { call, context } = await runtime();
  delete context.__r;
  expect((await call('find_modules', { search: 'orders' })).text).toContain('development');
});
