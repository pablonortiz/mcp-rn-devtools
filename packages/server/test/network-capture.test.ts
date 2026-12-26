import { setupClient } from './helpers/mcp.js';
import { healthyAppResponses } from './helpers/fake-rn.js';
import vm from 'node:vm';
import { expect, it, vi, afterEach } from 'vitest';
import { GLOBAL_NETWORK_KEY, NETWORK_BUFFER_SIZE } from '@mcp-rn-devtools/shared';
import { installNetworkInterceptor } from '../../sdk/src/interceptors/network-interceptor.js';
import { NETWORK_INTERCEPTOR_SCRIPT, NetworkManager } from '../src/managers/network-manager.js';

afterEach(() => vi.unstubAllGlobals());

function makeRequestClass() {
  return class FakeRequest extends EventTarget {
    status = 0;
    open(_method: string, _url: string) {}
    failSend = false;
    send() { if (this.failSend) throw new Error('Send failed'); }
    setRequestHeader() {}
  };
}

function makeRuntime() {
  const FakeRequest = makeRequestClass();
  const context = vm.createContext({ XMLHttpRequest: FakeRequest });
  vm.runInContext(NETWORK_INTERCEPTOR_SCRIPT, context);
  return { FakeRequest, context, queue: context[GLOBAL_NETWORK_KEY] };
}

it.each(['timeout', 'error', 'abort'])('records %s once even when the XHR is reused', (event) => {
  const { FakeRequest, queue } = makeRuntime();
  const request = new FakeRequest();
  request.open('GET', '/first');
  request.send();
  request.dispatchEvent(new Event(event));
  request.dispatchEvent(new Event('loadend'));
  request.open('GET', '/second');
  request.send();
  request.status = 200;
  request.dispatchEvent(new Event('loadend'));
  expect(queue).toHaveLength(2);
  expect(queue[0].error).toBeTruthy();
  expect(queue[1].status).toBe(200);
});

it('bounds the queue while the debugger is detached', () => {
  const { FakeRequest, queue } = makeRuntime();
  for (let i = 0; i <= NETWORK_BUFFER_SIZE; i++) {
    const request = new FakeRequest();
    request.open('POST', '/' + i);
    request.send();
    request.dispatchEvent(new Event('loadend'));
  }
  expect(queue).toHaveLength(NETWORK_BUFFER_SIZE);
  expect(queue[0].url).toBe('/1');
});

it('keeps SDK and CDP identifiers independent and sends one SDK response', () => {
  const { FakeRequest, queue } = makeRuntime();
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  const send = vi.fn();
  const uninstall = installNetworkInterceptor({ send } as never);
  const request = new FakeRequest();
  request.open('GET', '/first');
  request.send();
  request.dispatchEvent(new Event('error'));
  request.dispatchEvent(new Event('loadend'));
  uninstall();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][0].payload.request.id).toMatch(/^sdk-net-/);
  expect(send.mock.calls[1][0].payload.request.error).toBe('Network error');
  expect(queue[0].id).toMatch(/^cdp-net-/);
});

it('updates a pending SDK request in place and ignores repeat completions', () => {
  const manager = new NetworkManager();
  const request = { id: 'request', url: '/items', method: 'GET', startTime: 1 };
  manager.addFromSDK({ ...request, status: null });
  manager.addFromSDK({ ...request, status: null, error: 'Timeout', endTime: 3 });
  manager.addFromSDK({ ...request, status: 0, endTime: 3 });
  expect(manager.totalCount).toBe(1);
  expect(manager.failedCount).toBe(1);
  expect(manager.getRequests({ statusFilter: 'success' })).toHaveLength(0);
});

it('discards in-flight CDP requests when the reproduction starts', async () => {
  const { FakeRequest, context } = makeRuntime();
  const { call } = await setupClient({
    respond: (expression) => expression.includes('__RN_DEVTOOLS_NETWORK__')
      ? vm.runInContext(expression, context) : healthyAppResponses(expression),
  });
  const xhr = new FakeRequest();
  xhr.open('GET', '/old');
  xhr.send();
  await call('clear_buffers', { buffers: ['network'] });
  xhr.dispatchEvent(new Event('loadend'));
  xhr.open('GET', '/new');
  xhr.send();
  xhr.dispatchEvent(new Event('loadend'));
  const result = await call('get_network_requests');
  expect(result.text).toContain('/new');
  expect(result.text).not.toContain('/old');
});

it('preserves a later CDP interceptor when the SDK unmounts', () => {
  const Request = makeRequestClass();
  vi.stubGlobal('XMLHttpRequest', Request);
  const send = vi.fn();
  const uninstall = installNetworkInterceptor({ send } as never);
  const context = vm.createContext({ XMLHttpRequest: Request });
  vm.runInContext(NETWORK_INTERCEPTOR_SCRIPT, context);
  uninstall();
  const request = new Request();
  request.status = 204;
  request.open('GET', '/after-unmount');
  request.send();
  request.dispatchEvent(new Event('loadend'));
  expect(context[GLOBAL_NETWORK_KEY]).toMatchObject([{ url: '/after-unmount', status: 204 }]);
  expect(send).not.toHaveBeenCalled();
});

it('finishes synchronous send failures without swallowing them or leaking listeners', () => {
  const { FakeRequest, queue } = makeRuntime();
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  const send = vi.fn();
  const uninstall = installNetworkInterceptor({ send } as never);
  const request = new FakeRequest();
  request.open('GET', '/failed');
  request.failSend = true;
  expect(() => request.send()).toThrow('Send failed');
  expect(queue).toMatchObject([{ url: '/failed', error: 'Network error' }]);
  expect(send.mock.calls[1][0].payload.request.error).toBe('Network error');
  request.failSend = false;
  request.open('GET', '/ok');
  request.send();
  request.status = 200;
  request.dispatchEvent(new Event('loadend'));
  uninstall();
  expect(queue).toHaveLength(2);
  expect(send).toHaveBeenCalledTimes(4);
});
