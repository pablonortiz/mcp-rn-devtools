import type { StateSnapshot } from '@mcp-rn-devtools/shared';
import { PendingRequests } from './pending-requests.js';
import { pruneValue } from '../utils/prune.js';

export class StateManager {
  private latest = new Map<string, StateSnapshot>();
  private snapshots = new PendingRequests<StateSnapshot>();
  private diffBaselines = new Map<string, StateSnapshot>();

  addSnapshot(snapshot: StateSnapshot, requestId?: string): void {
    this.latest.set(snapshot.name, snapshot);
    if (requestId) this.snapshots.resolve(requestId, snapshot);
  }

  waitForSnapshot(requestId: string, timeoutMs: number = 3000): Promise<StateSnapshot | null> {
    return this.snapshots.waitFor(requestId, timeoutMs);
  }

  cancelPending(): void {
    this.snapshots.resolveAll(null);
  }

  getState(name?: string, path?: string, depth: number = 4): {
    found: boolean;
    stores: string[];
    data: unknown;
  } {
    const stores = Array.from(this.latest.keys());

    if (name) {
      const snapshot = this.latest.get(name);
      if (!snapshot) {
        return { found: false, stores, data: null };
      }
      const data = path ? resolvePath(snapshot.state, path) : snapshot.state;
      return { found: true, stores, data: pruneValue(data, depth) };
    }

    if (stores.length === 0) {
      return { found: false, stores, data: null };
    }

    const allStates: Record<string, unknown> = Object.create(null);
    for (const [storeName, snapshot] of this.latest) {
      allStates[storeName] = snapshot.state;
    }
    return { found: true, stores, data: pruneValue(allStates, depth) };
  }

  getStoreNames(): string[] {
    return Array.from(this.latest.keys());
  }

  setDiffBaseline(name: string, state: unknown): void {
    this.diffBaselines.set(name, { name, state, timestamp: Date.now() });
  }

  getDiffBaseline(name: string): StateSnapshot | undefined {
    return this.diffBaselines.get(name);
  }

  clear(): void {
    this.latest.clear();
    this.diffBaselines.clear();
  }
}

export function resolvePath(state: unknown, path: string): unknown {
  let current = state;
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}
