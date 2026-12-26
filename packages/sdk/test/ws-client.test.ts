import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WSClient } from '../src/bridge/ws-client.js';
import { version } from '../package.json';

vi.mock('../src/utils/platform.js', () => ({ getAppId: () => 'com.example.app', getDefaultHost: () => 'localhost' }));

class FakeSocket {
  static sockets: FakeSocket[] = [];
  send = vi.fn();
  close = vi.fn();
  onopen = () => {};
  onclose = () => {};
  constructor() { FakeSocket.sockets.push(this); }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.sockets = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reports the package version in the handshake', () => {
  const client = new WSClient();
  client.connect();
  const [socket] = FakeSocket.sockets;
  socket.onopen();
  expect(JSON.parse(socket.send.mock.calls[0][0]).payload.sdkVersion).toBe(version);
});

it.each([true, false])('never reconnects after teardown (open=%s)', (opened) => {
  const client = new WSClient();
  client.connect();
  const [socket] = FakeSocket.sockets;
  if (opened) socket.onopen();
  client.disconnect();
  if (!opened) socket.onopen();
  socket.onclose();
  vi.advanceTimersByTime(3000);
  expect(socket.close).toHaveBeenCalled();
  expect(client.connected).toBe(false);
  expect(FakeSocket.sockets).toHaveLength(1);
});

it('retries unexpected closures once and ignores callbacks from the previous socket', () => {
  const client = new WSClient();
  client.connect();
  client.connect();
  const [first] = FakeSocket.sockets;
  first.onopen();
  first.onclose();
  vi.advanceTimersByTime(2100);
  FakeSocket.sockets[1].onopen();
  first.onclose();
  expect(client.connected).toBe(true);
  expect(FakeSocket.sockets).toHaveLength(2);
});
