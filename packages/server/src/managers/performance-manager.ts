import type { HeapUsage, HeapSnapshotSummary, CPUProfileFunction } from '@mcp-rn-devtools/shared';
import type { CDPConnection } from '../cdp/connection.js';
import { evaluateByValue } from '../cdp/evaluate.js';
import { logger } from '../utils/logger.js';

export class PerformanceManager {
  private profiling = false;
  private takingSnapshot = false;

  // Note: Debugger.enable is called globally by ConnectionManager at connect time.
  // Hermes transitions from RunningDetached → Running, enabling HeapProfiler,
  // Runtime.evaluate, and console events. No per-operation enable/disable needed.

  async getHeapUsage(cdp: CDPConnection): Promise<HeapUsage> {
    const response = await cdp.send('Runtime.getHeapUsage');
    return {
      usedSize: (response.usedSize as number) ?? 0,
      totalSize: (response.totalSize as number) ?? 0,
    };
  }

  async takeHeapSnapshot(cdp: CDPConnection): Promise<HeapSnapshotSummary> {
    if (this.takingSnapshot) throw new Error('Heap snapshot already in progress');
    this.takingSnapshot = true;
    const chunks: string[] = [];

    const chunkHandler = (params: Record<string, unknown>) => {
      const chunk = params.chunk as string;
      if (chunk) chunks.push(chunk);
    };

    cdp.on('HeapProfiler.addHeapSnapshotChunk', chunkHandler);

    try {
      await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });

      const raw = chunks.join('');
      return this.summarizeSnapshot(raw);
    } finally {
      this.takingSnapshot = false;
      cdp.removeListener('HeapProfiler.addHeapSnapshotChunk', chunkHandler);
    }
  }

  async getCPUProfile(cdp: CDPConnection, durationMs: number): Promise<CPUProfileFunction[]> {
    if (this.profiling) {
      throw new Error('CPU profiling already in progress');
    }

    this.profiling = true;
    let enabled = false;
    try {
      await cdp.send('Profiler.enable');
      enabled = true;
      await cdp.send('Profiler.start');

      await new Promise((resolve) => setTimeout(resolve, durationMs));

      const response = await cdp.send('Profiler.stop');

      const profile = response.profile as Record<string, unknown> | undefined;
      if (!profile) return [];

      return this.extractHotFunctions(profile);
    } finally {
      if (enabled) await cdp.send('Profiler.disable').catch((error) => logger.debug('Profiler cleanup failed', error.message));
      this.profiling = false;
    }
  }

  async forceGC(cdp: CDPConnection): Promise<{ before: HeapUsage; after: HeapUsage }> {
    const before = await this.getHeapUsage(cdp);

    try {
      await cdp.send('HeapProfiler.collectGarbage');
    } catch {
      const collected = await evaluateByValue(cdp, 'typeof gc === "function" && (gc(), true)');
      if (collected !== true) throw new Error('Garbage collection unavailable in this runtime');
    }

    // Small delay to let GC settle
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = await this.getHeapUsage(cdp);
    return { before, after };
  }

  private summarizeSnapshot(raw: string): HeapSnapshotSummary {
    try {
      const snapshot = JSON.parse(raw);
      const nodes = snapshot.nodes as number[] | undefined;
      const strings = snapshot.strings as string[] | undefined;
      const nodeFields = snapshot.snapshot?.meta?.node_fields as string[] | undefined;

      if (!nodes || !strings || !nodeFields?.length || nodes.length % nodeFields.length) {
        throw new Error('Invalid heap snapshot structure');
      }

      const fieldCount = nodeFields.length;
      const nameIdx = nodeFields.indexOf('name');
      const selfSizeIdx = nodeFields.indexOf('self_size');

      const retainerMap = new Map<string, { size: number; count: number }>();
      let totalSize = 0;
      let totalObjects = 0;

      for (let i = 0; i < nodes.length; i += fieldCount) {
        const selfSize = selfSizeIdx >= 0 ? nodes[i + selfSizeIdx] : 0;
        const name = nameIdx >= 0 ? strings[nodes[i + nameIdx]] : 'unknown';

        totalSize += selfSize;
        totalObjects++;

        if (selfSize > 0 && name) {
          const existing = retainerMap.get(name);
          if (existing) {
            existing.size += selfSize;
            existing.count++;
          } else {
            retainerMap.set(name, { size: selfSize, count: 1 });
          }
        }
      }

      const topRetainers = Array.from(retainerMap.entries())
        .map(([name, { size, count }]) => ({ name, size, count }))
        .sort((a, b) => b.size - a.size)
        .slice(0, 20);

      return { totalSize, totalObjects, topRetainers };
    } catch (e) {
      throw new Error('Invalid or incomplete heap snapshot', { cause: e });
    }
  }

  private extractHotFunctions(profile: Record<string, unknown>): CPUProfileFunction[] {
    const nodes = profile.nodes as Array<{
      id: number;
      callFrame: { functionName: string; url: string; lineNumber: number };
      hitCount?: number;
      children?: number[];
    }> | undefined;

    if (!nodes) return [];

    const samples = profile.samples as number[] | undefined;
    const timeDeltas = profile.timeDeltas as number[] | undefined;

    // Calculate self time from samples and time deltas
    const selfTimeMap = new Map<number, number>();

    if (samples && timeDeltas) {
      for (let i = 0; i < samples.length; i++) {
        const nodeId = samples[i];
        const delta = timeDeltas[i] ?? 0;
        selfTimeMap.set(nodeId, (selfTimeMap.get(nodeId) ?? 0) + delta);
      }
    }

    const functions = new Map<string, CPUProfileFunction>();
    for (const node of nodes) {
      const micros = selfTimeMap.get(node.id) ?? 0;
      if (micros <= 0) continue;
      const { functionName, url, lineNumber } = node.callFrame;
      const key = `${functionName}@${url}:${lineNumber}`;
      const existing = functions.get(key);
      if (existing) existing.selfTime += micros / 1000;
      else functions.set(key, {
        functionName: functionName || '<anonymous>',
        url: url || '(native)',
        lineNumber,
        selfTime: micros / 1000,
        totalTime: 0,
      });
    }

    return Array.from(functions.values())
      .sort((a, b) => b.selfTime - a.selfTime)
      .slice(0, 30);
  }
}
