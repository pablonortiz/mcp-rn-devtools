import { afterEach, expect, it, vi } from 'vitest';
import { setupClient } from './helpers/mcp.js';
import { NavigationTimingManager } from '../src/managers/navigation-timing-manager.js';
import { CDPConnection } from '../src/cdp/connection.js';
import { PerformanceManager } from '../src/managers/performance-manager.js';

afterEach(() => vi.useRealTimers());

function route(name: string) {
  return { currentRoute: { name, key: name }, stack: [], index: 0, type: 'stack', stale: false };
}

it('does not reset elapsed time on repeated reads of the same screen', () => {
  vi.useFakeTimers();
  const manager = new NavigationTimingManager();
  manager.recordNavigation(route('Home'));
  vi.advanceTimersByTime(200);
  manager.recordNavigation(route('Home'));
  vi.advanceTimersByTime(50);
  manager.recordNavigation(route('Detail'));
  expect(manager.getTransitions()[0].duration).toBe(250);
});

it('honors summary filters and clears navigation independently', async () => {
  const { call, manager } = await setupClient();
  manager.sdkConnected = true;
  for (const name of ['Home', 'Cart', 'Payment']) manager.navigationTimingManager.recordNavigation(route(name));
  const result = await call('get_navigation_timing', { route: 'Payment', summary: true });
  expect(result.text).not.toContain('Cart');
  expect(result.text).not.toContain('mount time');
  expect((await call('clear_buffers', { buffers: ['navigation'] })).error).toBe(false);
  expect(manager.navigationTimingManager.count).toBe(0);
});

it('uses the requested slow threshold and limit for render summaries', async () => {
  const { manager, call } = await setupClient();
  manager.sdkConnected = true;
  for (const [component, actualDuration] of [['List', 7], ['Card', 10], ['Icon', 1]] as const) {
    manager.renderManager.add({ id: component, component, actualDuration, baseDuration: 0, phase: 'update', timestamp: 1, startTime: 0, commitTime: 0 });
  }
  const result = await call('get_render_profile', { summary: true, threshold: 5, slow_only: true, limit: 1 });
  expect(result.text).toContain('Card');
  expect(result.text).toContain('1 slow');
  expect(result.text).not.toMatch(/List|Icon/);
});

it('disables the CPU profiler when start fails', async () => {
  const connection = new CDPConnection();
  const send = vi.spyOn(connection, 'send').mockResolvedValue({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('busy'));
  await expect(new PerformanceManager().getCPUProfile(connection, 0)).rejects.toThrow('busy');
  expect(send).toHaveBeenLastCalledWith('Profiler.disable');
});

it('aggregates sub-millisecond samples before rounding', async () => {
  const connection = new CDPConnection();
  const callFrame = { functionName: 'render', url: 'App.js', lineNumber: 1 };
  const profile = { nodes: [{ id: 1, callFrame }, { id: 2, callFrame }], samples: [1, 2], timeDeltas: [400, 400] };
  vi.spyOn(connection, 'send').mockResolvedValue({ profile });
  const [render] = await new PerformanceManager().getCPUProfile(connection, 0);
  expect(render.selfTime).toBeCloseTo(0.8);
});

it('reports an unavailable collector instead of claiming success', async () => {
  const { call, manager } = await setupClient();
  await manager.connect();
  vi.spyOn(manager.cdp, 'send').mockResolvedValueOnce({ usedSize: 10, totalSize: 20 })
    .mockRejectedValueOnce(new Error('unsupported')).mockResolvedValueOnce({ result: { value: false } })
    .mockResolvedValueOnce({ usedSize: 10, totalSize: 20 });
  const result = await call('force_gc');
  expect(result.error).toBe(true);
  expect(result.text).toContain('unavailable');
});

it('rejects overlapping heap snapshots and reports missing chunks', async () => {
  const connection = new CDPConnection();
  vi.spyOn(connection, 'send').mockResolvedValue({});
  const manager = new PerformanceManager();
  const pending = manager.takeHeapSnapshot(connection);
  await Promise.all([
    expect(manager.takeHeapSnapshot(connection)).rejects.toThrow('already in progress'),
    expect(pending).rejects.toThrow('snapshot'),
  ]);
  expect(connection.listenerCount('HeapProfiler.addHeapSnapshotChunk')).toBe(0);
});

it('prints a CPU sample on the first line using source map coordinates', async () => {
  const { call, manager } = await setupClient();
  vi.spyOn(manager.performanceManager, 'getCPUProfile').mockResolvedValue([
    { functionName: 'render', url: 'index.bundle', lineNumber: 0, selfTime: 1, totalTime: 1 },
  ]);
  const result = await call('get_cpu_profile');
  expect(result.text).toContain('(index.bundle:1)');
});
