import React from 'react';
import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RNDevtoolsProvider } from '../src/RNDevtoolsProvider.js';
import { RNDevtoolsProfiler } from '../src/connectors/profiler-connector.js';
import { DevtoolsContext } from '../src/context.js';
import { FakeSocket } from './fake-socket.js';

vi.mock('../src/qa/QAOverlay.js', () => ({ QAOverlay: () => null }));

let renderer: ReactTestRenderer;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.sockets = [];
});

afterEach(() => {
  act(() => renderer?.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('preserves mounted children through connection changes and avoids idle polling', () => {
  const mounted = vi.fn();
  function App() {
    React.useEffect(() => { mounted(); }, []);
    const { connected } = React.useContext(DevtoolsContext);
    return connected ? 'up' : 'down';
  }
  act(() => { renderer = create(React.createElement(RNDevtoolsProvider, { children: React.createElement(App) })); });
  const [socket] = FakeSocket.sockets;
  act(() => { socket.onopen(); vi.advanceTimersByTime(1000); });
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(renderer.toJSON()).toBe('up');
  expect(vi.getTimerCount()).toBe(0);
  act(() => socket.onclose());
  expect(renderer.toJSON()).toBe('down');
  act(() => { vi.advanceTimersByTime(2000); });
  act(() => FakeSocket.sockets[1].onopen());
  expect(renderer.toJSON()).toBe('up');
  expect(mounted).toHaveBeenCalledTimes(1);
});

it('binds store requests to the new socket on a fast port change', () => {
  const stateManagers = { cart: { getState: () => 42, subscribe: () => () => {} } };
  const provider = (port: number) => React.createElement(RNDevtoolsProvider, { children: null, stateManagers, port });
  act(() => { renderer = create(provider(8098)); });
  const [first] = FakeSocket.sockets;
  act(() => { first.onopen(); vi.advanceTimersByTime(1000); });
  act(() => renderer.update(provider(8099)));
  const second = FakeSocket.sockets[1];
  act(() => { second.onopen(); vi.advanceTimersByTime(1000); });
  second.onmessage({ data: JSON.stringify({ type: 'request:state', payload: { name: 'cart' } }) });
  expect(first.close).toHaveBeenCalledOnce();
  expect(second.send).toHaveBeenCalledWith(expect.stringContaining('"state":42'));
});

it('does not start a socket for production builds', () => {
  vi.stubGlobal('__DEV__', false);
  act(() => { renderer = create(React.createElement(RNDevtoolsProvider, { children: 'app' })); });
  expect(renderer.toJSON()).toBe('app');
  expect(FakeSocket.sockets).toHaveLength(0);
});

it('retries a late navigation ref only while connected and removes the subscription on close', () => {
  const unsubscribe = vi.fn();
  const navigation = {
    getRootState: () => ({ routes: [] }),
    getCurrentRoute: () => ({ name: 'Home', key: 'home' }),
    addListener: vi.fn(() => unsubscribe),
  };
  const navigationRef: { current: typeof navigation | null } = { current: null };
  act(() => { renderer = create(React.createElement(RNDevtoolsProvider, { children: null, navigationRef })); });
  const [socket] = FakeSocket.sockets;
  act(() => socket.onopen());
  navigationRef.current = navigation;
  act(() => { vi.advanceTimersByTime(1500); });
  expect(navigation.addListener).toHaveBeenCalledOnce();
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"name":"Home"'));
  expect(vi.getTimerCount()).toBe(0);
  act(() => socket.onclose());
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('profiles a nested component with the provider client using the documented API', () => {
  const profile = (children: string) => React.createElement(RNDevtoolsProfiler, { id: 'Cart', children });
  const provider = (children: string) => React.createElement(RNDevtoolsProvider, { children: profile(children) });
  act(() => { renderer = create(provider('empty')); });
  const [socket] = FakeSocket.sockets;
  act(() => socket.onopen());
  act(() => renderer.update(provider('full')));
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"component":"Cart"'));
  expect(renderer.toJSON()).toBe('full');
});

it('renders profiled children outside a provider', () => {
  act(() => { renderer = create(React.createElement(RNDevtoolsProfiler, { id: 'Cart', children: 'offline' })); });
  expect(renderer.toJSON()).toBe('offline');
});
