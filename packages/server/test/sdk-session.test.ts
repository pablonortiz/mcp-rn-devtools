import { expect, it, onTestFinished } from 'vitest';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import { setupClient } from './helpers/mcp.js';
import { waitFor, fuseboxTarget } from './helpers/fake-rn.js';

async function connectApp(port: number, appName: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  onTestFinished(() => socket.terminate());
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'handshake', payload: { appName, sdkVersion: '1' } }));
  return socket;
}

it('reports the assigned ephemeral port', async () => {
  const { stack } = await setupClient();
  expect(stack.sdkBridge.port).toBeGreaterThan(0);
});

it('ignores SDK data from a different app and resumes when that app is selected', async () => {
  const { manager, metro, hermes, stack } = await setupClient();
  await manager.connect();
  const appName = 'com.example.other';
  const socket = await connectApp(stack.sdkBridge.port, appName);
  await waitFor(() => stack.sdkBridge.connectedApp === appName);
  expect(manager.sdkConnected).toBe(false);
  expect(stack.sdkBridge.navigate('Home')).toBe(false);
  socket.send(JSON.stringify({ type: 'console:log', payload: { entry: { message: 'foreign' } } }));
  metro.targets.push(fuseboxTarget('other', hermes.url, { appId: appName }));
  await manager.connectToTarget('other');
  expect(manager.sdkConnected).toBe(true);
  expect(manager.logManager.count).toBe(0);
});

it('releases all pending SDK reads on disconnect', async () => {
  const { stack, manager } = await setupClient();
  const socket = await connectApp(stack.sdkBridge.port, 'com.example.app');
  await waitFor(() => manager.sdkConnected);
  const bridge = stack.sdkBridge;
  const reads = Promise.all([
    bridge.getNavigationState(), bridge.getAppState(), bridge.getStorageKeys('async-storage'),
    bridge.getStorageValue('mmkv', 'cart'),
  ]);
  socket.close();
  const fallback = new Promise((resolve) => setTimeout(() => resolve('still waiting'), 300));
  expect(await Promise.race([reads, fallback])).toEqual([null, null, null, null]);
});

it('does not replace a working SDK client with a socket that never handshakes', async () => {
  const { manager, stack } = await setupClient();
  const appName = 'com.example.app';
  await connectApp(stack.sdkBridge.port, appName);
  await waitFor(() => manager.sdkConnected);
  const idle = new WebSocket(`ws://127.0.0.1:${stack.sdkBridge.port}`);
  onTestFinished(() => idle.terminate());
  await once(idle, 'open');
  expect(stack.sdkBridge.connectedApp).toBe(appName);
  expect(manager.sdkConnected).toBe(true);
});

it('waits for fresh navigation even when a route was cached', async () => {
  const { manager, stack } = await setupClient();
  const socket = await connectApp(stack.sdkBridge.port, 'com.example.app');
  const report = (name: string) => socket.send(JSON.stringify({
    type: 'navigation:state', payload: { state: { currentRoute: { name }, stack: [], index: 0 } },
  }));
  await waitFor(() => manager.sdkConnected);
  report('Previous');
  expect((await stack.sdkBridge.getNavigationState(500))?.currentRoute.name).toBe('Previous');
  const next = stack.sdkBridge.getNavigationState(500);
  report('Latest');
  expect((await next)?.currentRoute.name).toBe('Latest');
});

it('does not return an unrelated route update on navigation timeout', async () => {
  const { manager, stack } = await setupClient();
  const socket = await connectApp(stack.sdkBridge.port, 'com.example.app');
  await waitFor(() => manager.sdkConnected);
  const pending = stack.sdkBridge.getNavigationState(100);
  socket.send(JSON.stringify({
    type: 'navigation:state',
    payload: { state: { currentRoute: { name: 'Earlier' }, stack: [], index: 0 }, requestId: null },
  }));
  expect(await pending).toBeNull();
});
