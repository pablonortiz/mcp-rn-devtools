import { afterEach, expect, it, vi } from 'vitest';
import { installConsoleInterceptor } from '../src/interceptors/console-interceptor.js';
import type { WSClient } from '../src/bridge/ws-client.js';

afterEach(() => vi.unstubAllGlobals());

function intercept(connected: boolean) {
  const original = vi.fn();
  vi.stubGlobal('console', { ...console, log: original });
  const send = vi.fn();
  const uninstall = installConsoleInterceptor({ send, connected } as unknown as WSClient);
  return { original, send, uninstall };
}

it('leaves console objects untouched while disconnected', () => {
  const { original, send, uninstall } = intercept(false);
  const toJSON = vi.fn();
  console.log({ toJSON });
  uninstall();
  expect(original).toHaveBeenCalledOnce();
  expect(toJSON).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('serializes objects once and keeps logs JSON-safe with bigint and cyclic objects', () => {
  const { send, uninstall } = intercept(true);
  const toJSON = vi.fn(() => ({ count: 1 }));
  const cyclic = Object.create(null);
  cyclic.self = cyclic;
  expect(() => console.log({ toJSON }, 42n, cyclic)).not.toThrow();
  uninstall();
  expect(toJSON).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.stringify(send.mock.calls[0][0])).toContain('42');
  expect(send.mock.calls[0][0].payload.entry.args[0]).toEqual({ count: 1 });
});

it('keeps later console hooks active and stops forwarding to the unmounted SDK', () => {
  const { original, send, uninstall } = intercept(true);
  const wrapped = console.log;
  const later = vi.fn((...args: unknown[]) => wrapped(...args));
  console.log = later;
  uninstall();
  console.log('after');
  expect(later).toHaveBeenCalledOnce();
  expect(original).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it('preserves the useful message when the app logs an Error object', () => {
  const { send, uninstall } = intercept(true);
  console.log(new Error('Failed to load cart'));
  uninstall();
  expect(send.mock.calls[0][0].payload.entry.message).toContain('Failed to load cart');
});
