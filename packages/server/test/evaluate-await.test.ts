import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import type { CDPConnection } from '../src/cdp/connection.js';
import { evaluateAwaiting, withGlobalAlias } from '../src/tools/evaluate-js.js';

/** A CDP connection whose Runtime.evaluate runs inside a vm context without a `global` binding. */
function contextCdp(context: vm.Context): CDPConnection {
  return {
    connected: true,
    async send(method: string, params?: Record<string, unknown>) {
      if (method !== 'Runtime.evaluate') return {};
      try {
        const value = vm.runInContext(params?.expression as string, context);
        return { result: { type: typeof value, value } };
      } catch (e) {
        return { exceptionDetails: { text: 'Uncaught', exception: { description: String(e) } } };
      }
    },
  } as unknown as CDPConnection;
}

describe('evaluate_js', () => {
  it('exposes `global` only for the duration of the call', () => {
    const context = vm.createContext({});
    expect(vm.runInContext(withGlobalAlias('global === globalThis'), context)).toBe(true);
    expect(vm.runInContext("'global' in globalThis", context)).toBe(false);
  });

  it('keeps statement semantics: the last expression is the result', () => {
    const context = vm.createContext({});
    expect(vm.runInContext(withGlobalAlias('var q = 2; q * 21'), context)).toBe(42);
  });

  it('leaves an existing `global` alone', () => {
    const context = vm.createContext({ global: 'mine' });
    vm.runInContext(withGlobalAlias('1'), context);
    expect(vm.runInContext('global', context)).toBe('mine');
  });

  it('awaits a resolved promise in-app', async () => {
    const cdp = contextCdp(vm.createContext({}));
    const settled = await evaluateAwaiting(cdp, 'Promise.resolve({ a: 1 })', 1000);
    expect(settled).toEqual({ ok: true, value: '{"a":1}' });
  });

  it('reports a rejection', async () => {
    const cdp = contextCdp(vm.createContext({}));
    const settled = await evaluateAwaiting(cdp, "Promise.reject(new Error('boom'))", 1000);
    expect(settled.ok).toBe(false);
    expect(settled.value).toContain('boom');
  });

  it('returns synchronous values directly', async () => {
    const cdp = contextCdp(vm.createContext({}));
    expect(await evaluateAwaiting(cdp, '3 + 4', 1000)).toEqual({ ok: true, value: '7' });
  });

  it('gives up on a promise that never settles', async () => {
    const cdp = contextCdp(vm.createContext({}));
    const settled = await evaluateAwaiting(cdp, 'new Promise(function() {})', 250);
    expect(settled.ok).toBe(false);
    expect(settled.value).toMatch(/did not settle within 250ms/);
  });
});

it('keeps the global alias across concurrent async continuations and restores it', async () => {
  const context = vm.createContext({ setTimeout });
  const cdp = contextCdp(context);
  const results = await Promise.all([10, 40].map((delay) => evaluateAwaiting(cdp,
    `new Promise(resolve => setTimeout(resolve, ${delay})).then(() => global === globalThis)`, 500)));
  expect(results).toEqual([{ ok: true, value: 'true' }, { ok: true, value: 'true' }]);
  expect('global' in context).toBe(false);
});

it('checks one last time before timing out at the minimum timeout', async () => {
  const context = vm.createContext({ setTimeout });
  const result = await evaluateAwaiting(contextCdp(context), 'new Promise(resolve => setTimeout(() => resolve(5), 20))', 100);
  expect(result).toEqual({ ok: true, value: '5' });
});

it('removes abandoned results and ignores late callbacks', async () => {
  const context = vm.createContext({});
  await evaluateAwaiting(contextCdp(context), 'new Promise(resolve => globalThis.finish = resolve)', 100);
  context.finish('late');
  await Promise.resolve();
  expect(Object.keys(context.__RN_DEVTOOLS_EVAL__)).toHaveLength(0);
  expect('global' in context).toBe(false);
});

it('preserves non-finite resolved numbers', async () => {
  const cdp = contextCdp(vm.createContext({}));
  expect((await evaluateAwaiting(cdp, 'Promise.resolve(NaN)', 500)).value).toBe('NaN');
});
