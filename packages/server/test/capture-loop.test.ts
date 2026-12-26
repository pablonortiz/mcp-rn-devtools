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
