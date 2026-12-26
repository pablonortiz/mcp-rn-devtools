import { expect, it, vi } from 'vitest';
import { setupClient } from './helpers/mcp.js';

it.each([
  [{ type: 'undefined' }, 'undefined'],
  [{ type: 'object', subtype: 'null' }, 'null'],
  [{ type: 'number', value: 42 }, '42'],
  [{ type: 'number', unserializableValue: '-0' }, '-0'],
  [{ type: 'boolean', value: false }, 'false'],
  [{ type: 'string', value: 'hello' }, 'hello'],
  [{ type: 'object', value: { count: 2 } }, '{\n  "count": 2\n}'],
  [{ type: 'object', value: [1, 2] }, '[\n  1,\n  2\n]'],
  [{ type: 'symbol' }, '[symbol]'],
  [{ type: 'object', subtype: 'regexp' }, '[object:regexp]'],
  [{ type: 'function', description: 'function work()' }, 'function work()'],
])('formats actual CDP tool responses as %s', async (result, expected) => {
  const { call, manager } = await setupClient();
  await manager.connect();
  const send = vi.spyOn(manager.cdp, 'send').mockResolvedValueOnce({ result });
  expect(await call('evaluate_js', { expression: 'compute()' })).toEqual({ text: expected, error: false });
  expect(send).toHaveBeenCalledWith('Runtime.evaluate', {
    expression: expect.stringContaining('compute()'), returnByValue: true, generatePreview: false,
  });
});

it('reports exceptions even if Runtime.evaluate omits the result', async () => {
  const { call, manager } = await setupClient();
  await manager.connect();
  vi.spyOn(manager.cdp, 'send').mockResolvedValueOnce({ exceptionDetails: { text: 'SyntaxError' } });
  const response = await call('evaluate_js', { expression: 'bad code' });
  expect(response.error).toBe(true);
  expect(response.text).toContain('SyntaxError');
});

it('renders masked preview fields when returning by reference', async () => {
  const { call, manager } = await setupClient();
  await manager.connect();
  const preview = { properties: [{ name: 'password', type: 'string', value: 'hidden' }], overflow: true };
  const send = vi.spyOn(manager.cdp, 'send').mockResolvedValueOnce({ result: { type: 'object', preview } });
  const response = await call('evaluate_js', { expression: 'record', return_by_value: false });
  expect(response.text).toBe('{password: [REDACTED], ...}');
  expect(send).toHaveBeenCalledWith('Runtime.evaluate', expect.objectContaining({ returnByValue: false, generatePreview: true }));
});
