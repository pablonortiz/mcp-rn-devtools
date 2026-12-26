import { expect, it } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { healthyAppResponses } from './helpers/fake-rn.js';

async function scenario() {
  const requests: unknown[] = [];
  const actions: unknown[] = [];
  const { call } = await setupClient({
    respond(expression) {
      if (expression.includes('arr.splice')) return JSON.stringify(requests.splice(0));
      if (expression.includes('a.drainActionsJson()')) return JSON.stringify(actions.splice(0));
      return healthyAppResponses(expression);
    },
  });
  function record(label: string) {
    requests.push({ id: label, url: '/' + label, method: 'GET', status: 500, startTime: 1, duration: 0 });
    actions.push({ actionType: label, timestamp: 1, duration: 0, changedKeys: [] });
  }
  return { record, call, requests, actions };
}

it('clears runtime queues before the next reproduction', async () => {
  const { record, call, requests, actions } = await scenario();
  record('old');
  await call('clear_buffers');
  expect(requests).toEqual([]);
  expect(actions).toEqual([]);
  record('fresh');
  expect((await call('get_action_log')).text).toMatch(/fresh/);
  expect((await call('get_network_requests')).text).toMatch(/fresh.*0ms/);
});

it('reads completed failures immediately and respects selective clearing', async () => {
  const { record, call } = await scenario();
  record('original');
  await call('clear_buffers', { buffers: ['actions'] });
  expect((await call('get_failed_requests')).text).toMatch(/original.*0ms/);
  expect((await call('get_action_log')).text).not.toContain('original');
});

it('applies filters to action summaries', async () => {
  const { record, call } = await scenario();
  record('first');
  record('latest');
  const result = await call('get_action_log', { summary: true, search: 'latest' });
  expect(result.text).toContain('1 total');
  expect(result.text).not.toContain('first');
});

it('can wait for the first matching response after clearing the capture', async () => {
  const { record, call } = await scenario();
  await call('clear_buffers', { buffers: ['network'] });
  record('unrelated');
  const waiting = call('get_network_requests', { search: 'orders', wait_ms: 1000 });
  setTimeout(() => record('orders'), 80);
  const result = await waiting;
  expect(result.text).toContain('/orders');
  expect(result.text).not.toContain('unrelated');
});

it('filters by status, URL and method before applying the limit in both network tools', async () => {
  const { call, manager } = await setupClient();
  for (const [url, method, status] of [['/wanted', 'POST', 401], ['/wanted', 'GET', 401], ['/wanted', 'POST', 404], ['/other', 'POST', 401]] as const) {
    manager.networkManager.addFromSDK({ id: url + method + status, url, method, status, startTime: 1 });
  }
  for (const name of ['get_network_requests', 'get_failed_requests']) {
    const result = await call(name, { method: 'post', status: 401, search: 'wanted', limit: 1 });
    expect(result.text).toContain('POST /wanted → 401');
    expect((await call(name, { search: 'absent' })).text).toMatch(/4 captured/);
    expect((await call(name, { limit: 0 })).error).toBe(true);
  }
});

it('distinguishes capture disabled from zero requests', async () => {
  const { call } = await setupClient({
    respond: (expression) => expression.includes('XMLHttpRequest.prototype') ? false : healthyAppResponses(expression),
  });
  expect((await call('get_network_requests')).text).toMatch(/XMLHttpRequest/);
});

it('shows a clipped body by default and the entire captured body with full=true', async () => {
  const { manager, call } = await setupClient();
  manager.networkManager.addFromSDK({
    id: 'long', url: '/items', method: 'GET', status: 200, startTime: 1,
    responseBody: 'a'.repeat(650) + 'tail',
  });
  expect((await call('get_network_requests', { verbose: true })).text).not.toContain('tail');
  expect((await call('get_network_requests', { verbose: true, full: true })).text).toContain('tail');
});

it('keeps late SDK completions from repopulating a cleared capture', async () => {
  const { call, manager } = await setupClient();
  const pending = { id: 'old', url: '/old', method: 'GET', status: null, startTime: 1 };
  manager.networkManager.addFromSDK(pending);
  await call('clear_buffers', { buffers: ['network'] });
  manager.networkManager.addFromSDK({ ...pending, status: 200, endTime: 3 });
  expect(manager.networkManager.totalCount).toBe(0);
});
