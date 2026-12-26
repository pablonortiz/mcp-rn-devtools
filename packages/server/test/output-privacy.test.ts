import { expect, it, vi, afterEach } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { redact, redactText } from '../src/utils/redact.js';

afterEach(() => vi.unstubAllEnvs());

it('masks query and form fields including encoded keys, without changing other fields', () => {
  expect(redactText('/orders?api%5Fkey=private-value&page=2')).toBe('/orders?api%5Fkey=[REDACTED]&page=2');
  expect(redactText('password=private-value&lang=en')).toBe('password=[REDACTED]&lang=en');
  expect(redactText('/?bad%=ok')).toBe('/?bad%=ok');
});

it('does not reveal a deeply nested secret at the traversal limit', () => {
  let value: unknown = { token: 'private-value' };
  for (let i = 0; i < 25; i++) value = { nested: value };
  expect(JSON.stringify(redact(value))).not.toContain('private-value');
});

it('preserves repeated objects while masking cycles', () => {
  const record = { token: 'private-value', count: 3 };
  expect(redact([record, record])[1]).toEqual({ token: '[REDACTED]', count: 3 });
});

it('redacts URLs, errors, JSON and incomplete bodies before rendering both request tools', async () => {
  const { manager, call } = await setupClient();
  manager.networkManager.addFromSDK({
    id: 'request', url: '/items?access_token=private-value&limit=3', method: 'POST', status: 403,
    startTime: 1, duration: 0, requestBody: '{"password":"private-value","id":7}',
    responseBody: '{"nested":{"apiKey":"private-value', error: 'Bearer private-value',
  });
  for (const name of ['get_network_requests', 'get_failed_requests']) {
    for (const full of [true, false]) {
      const result = await call(name, { verbose: true, full });
      expect(result.text).not.toContain('private-value');
      expect(result.text).toContain('limit=3');
      expect(result.text).toContain('[REDACTED]');
    }
  }
});

it('masks state leaf values and both sides of a diff while preserving ordinary changes', async () => {
  const { manager, call } = await setupClient();
  const response = { found: true, stores: ['redux'], store: 'redux' };
  vi.spyOn(manager.agentBridge, 'getState')
    .mockResolvedValueOnce({ ...response, data: 'private-value' })
    .mockResolvedValueOnce({ ...response, data: { user: { token: 'private-old' }, count: 1 } })
    .mockResolvedValueOnce({ ...response, data: { user: { token: 'private-new' }, count: 2 } });
  expect((await call('get_app_state', { path: 'user.token' })).text).toContain('[REDACTED]');
  await call('get_state_diff');
  const result = await call('get_state_diff');
  expect(result.text).not.toContain('private-');
  expect(result.text).toContain('user.token');
  expect(result.text).toContain('count: 1 → 2');
});

it('masks route parameters, logs and evaluation results, including JSON returned as a string', async () => {
  const { manager, call } = await setupClient();
  const params = { password: 'private-value', account: 42 };
  vi.spyOn(manager.agentBridge, 'getNavigation').mockResolvedValue({ found: true, currentRoute: { params } });
  manager.logManager.addFromSDK({ id: 'log', timestamp: 1, level: 'log', message: 'Bearer private-value', args: [] });
  expect((await call('get_navigation_state')).text).not.toContain('private-value');
  expect((await call('get_console_logs')).text).not.toContain('private-value');
  for (const value of [params, JSON.stringify(params)]) {
    vi.spyOn(manager.cdp, 'send').mockResolvedValueOnce({ result: { type: typeof value, value } });
    const result = await call('evaluate_js', { expression: 'test' });
    expect(result.text).toContain('42');
    expect(result.text).not.toContain('private-value');
  }
});

it('honors the explicit opt-out', () => {
  vi.stubEnv('MCP_RN_NO_REDACT', '1');
  expect(redactText('?token=original')).toBe('?token=original');
});
