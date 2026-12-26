import { expect, it, vi, afterEach } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { buildHealthReport } from '../src/tools/health-report.js';
import { probeMetro } from '../src/cdp/discovery.js';
import { fuseboxTarget } from './helpers/fake-rn.js';

afterEach(() => vi.unstubAllGlobals());

it('ignores unrelated services and incomplete debugger entries during discovery', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: 'ok' }) });
  vi.stubGlobal('fetch', fetch);
  expect(await probeMetro()).toEqual({ reachable: false, targets: [] });
  const valid = fuseboxTarget('one', 'ws://localhost:8081');
  fetch.mockResolvedValue({ ok: true, json: async () => [null, { id: 'incomplete' }, valid] });
  expect((await probeMetro()).targets).toEqual([valid]);
});

it('recognizes an exact app id in a device-qualified Metro title without appId', async () => {
  const { metro, call } = await setupClient();
  delete metro.targets[0].appId;
  const result = await call('select_target', { app: 'com.example.app', metro_port: metro.port });
  expect(result.error).toBe(false);
});

it('redacts errors in the health report and distinguishes a simultaneous warning', async () => {
  const { manager, stack } = await setupClient();
  const entry = { timestamp: 123, args: [{ type: 'string', value: 'Bearer private-value' }] };
  manager.errorManager.addFromCDP({ ...entry, type: 'error' });
  manager.errorManager.addFromCDP({ ...entry, type: 'warning' });
  const report = await buildHealthReport(manager, stack.sdkBridge, {
    probeMetro: async () => ({ reachable: false, targets: [] }),
    scanMetroPorts: async () => [], readDevServerHint: async () => null, latestVersion: async () => null,
  });
  expect(report).not.toContain('private-value');
  expect(manager.errorManager.warningsCount).toBe(1);
});

it('reports actual storage failures on a connected app', async () => {
  const { call, manager } = await setupClient();
  vi.spyOn(manager.agentBridge, 'storageOp').mockResolvedValue({ done: true, ok: false, error: 'AsyncStorage native module not found' });
  for (const name of ['get_storage_keys', 'get_storage_value']) {
    const result = await call(name, { key: 'store' });
    expect(result.text).toContain('native module not found');
    expect(result.error).toBe(true);
  }
});

it('reads the same console event on another device after an explicit switch', async () => {
  const { manager, metro, hermes } = await setupClient();
  const entry = { type: 'log', timestamp: 123, args: [{ type: 'string', value: 'started' }] };
  await manager.connect();
  manager.logManager.addFromCDP(entry);
  metro.targets.push(fuseboxTarget('other', hermes.url, { deviceName: 'tablet' }));
  await manager.connectToTarget('other');
  manager.logManager.addFromCDP(entry);
  expect(manager.logManager.count).toBe(1);
});

it('accepts decimal limit strings while rejecting non-integer and non-numeric values', async () => {
  const { call } = await setupClient();
  expect((await call('get_warnings', { limit: '30' })).error).toBe(false);
  for (const limit of [true, false, null, 0, -1, 1.5, '2e3', '3.5', '5 requests']) {
    expect((await call('get_warnings', { limit })).error).toBe(true);
  }
});
