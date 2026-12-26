import vm from 'node:vm';
import { expect, it, vi, afterEach } from 'vitest';
import { GLOBAL_NETWORK_KEY, NETWORK_BUFFER_SIZE } from '@mcp-rn-devtools/shared';
import { installNetworkInterceptor } from '../../sdk/src/interceptors/network-interceptor.js';
import { NETWORK_INTERCEPTOR_SCRIPT, NetworkManager } from '../src/managers/network-manager.js';

afterEach(() => vi.unstubAllGlobals());

function makeRuntime() {
  class FakeRequest extends EventTarget {
    status = 0;
    open(_method: string, _url: string) {}
    send() {}
    setRequestHeader() {}
  }
  const context = vm.createContext({ XMLHttpRequest: FakeRequest });
  vm.runInContext(NETWORK_INTERCEPTOR_SCRIPT, context);
  return { FakeRequest, queue: context[GLOBAL_NETWORK_KEY] };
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
