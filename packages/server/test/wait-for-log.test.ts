import { expect, it } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { sleep } from './helpers/fake-rn.js';

it('captures a log near the deadline despite device clock skew and masks the message', async () => {
  const { manager, call } = await setupClient();
  await manager.connect();
  const waiting = call('wait_for_log', { pattern: 'ready', timeout_ms: 500 });
  await sleep(360);
  manager.logManager.addFromSDK({ id: 'entry', timestamp: 1, level: 'info', message: 'Ready Bearer private-value', args: [] });
  const result = await waiting;
  expect(result.text).toContain('Matched log');
  expect(result.text).not.toContain('private-value');
});

it('matches transient errors even if a burst evicts them from the buffer', async () => {
  const { manager, call } = await setupClient();
  await manager.connect();
  const waiting = call('wait_for_log', { pattern: '[code', timeout_ms: 500 });
  await sleep(40);
  manager.errorManager.addFromCDP({ type: 'error', args: [{ type: 'string', value: '[code' }], timestamp: 0 });
  manager.errorManager.clear();
  expect((await waiting).text).toContain('Matched error');
});

it('ignores old messages and excluded errors and cleans up on timeout', async () => {
  const { manager, call } = await setupClient();
  await manager.connect();
  manager.logManager.addFromSDK({ id: 'old', timestamp: Date.now() + 50000, level: 'log', message: 'ready', args: [] });
  const waiting = call('wait_for_log', { pattern: 'ready', timeout_ms: 500, include_errors: false });
  await sleep(30);
  manager.errorManager.addFromCDP({ type: 'error', args: [{ type: 'string', value: 'ready' }], timestamp: 0 });
  expect((await waiting).text).toContain('No log');
  expect(manager.logManager.listenerCount('entry')).toBe(0);
  expect(manager.errorManager.listenerCount('entry')).toBe(0);
});
