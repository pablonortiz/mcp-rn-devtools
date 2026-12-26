import { expect, it, onTestFinished, vi } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { fuseboxTarget, startFakeMetro } from './helpers/fake-rn.js';

it('honors an explicit port outside the scan range even if the same app runs locally', async () => {
  const { call, hermes, manager } = await setupClient();
  const other = await startFakeMetro([fuseboxTarget('other', hermes.url)]);
  onTestFinished(() => other.close());
  const result = await call('select_target', { app: 'com.example.app', metro_port: other.port });
  expect(result.error).toBe(false);
  expect(manager.metroPort).toBe(other.port);
  expect(manager.pinnedTargetId).toBe('other');
});

it('does not claim the wrong app when the requested port has no match', async () => {
  const { call, hermes } = await setupClient();
  const empty = await startFakeMetro();
  onTestFinished(() => empty.close());
  const result = await call('select_target', { app: 'com.example.app', metro_port: empty.port });
  expect(result.error).toBe(true);
  expect(result.text).toContain(String(empty.port));
  expect(hermes.connections).toHaveLength(0);
});

it('asks for a specific device before taking a debugger on ambiguous app selection', async () => {
  const { call, metro, hermes } = await setupClient();
  metro.targets.push(fuseboxTarget('tablet', hermes.url, { deviceName: 'tablet' }));
  const result = await call('select_target', { app: 'com.example.app' });
  expect(result.error).toBe(true);
  expect(result.text).toMatch(/target_id.*main.*tablet/s);
  expect(hermes.connections).toHaveLength(0);
});

it('isolates captures and state baselines when switching devices', async () => {
  const { manager, metro, hermes } = await setupClient();
  await manager.connect();
  manager.stateManager.setDiffBaseline('redux', { count: 1 });
  metro.targets.push(fuseboxTarget('second', hermes.url, { deviceName: 'tablet' }));
  await manager.connectToTarget('second');
  expect(manager.stateManager.getDiffBaseline('redux')).toBeUndefined();
});

it('releases the socket when debugger initialization fails', async () => {
  const { manager } = await setupClient();
  vi.spyOn(manager.cdp, 'send').mockRejectedValueOnce(new Error('enable failed'));
  await manager.connect();
  expect(manager.connected).toBe(false);
  expect(manager.currentTarget).toBeNull();
  await manager.connect();
  expect(manager.networkManager.interceptorInstalled).toBe(true);
});

it('keeps the pinned device after Metro reuses the old id', async () => {
  const { manager, metro, hermes } = await setupClient();
  await manager.connectToTarget('main');
  metro.targets = [
    fuseboxTarget('main', hermes.url, { deviceName: 'tablet' }),
    fuseboxTarget('new', hermes.url),
  ];
  expect((await manager.resolveTarget())?.target.id).toBe('new');
});

it('does not restart reconnects when suspended during discovery', async () => {
  const { manager, hermes } = await setupClient();
  const pending = manager.connect();
  manager.suspend();
  await pending;
  expect(hermes.connections).toHaveLength(0);
});
