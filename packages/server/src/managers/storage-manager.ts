import type { StorageBackend, StorageEntry } from '@mcp-rn-devtools/shared';
import { PendingRequests } from './pending-requests.js';

export class StorageManager {
  private keys = new PendingRequests<string[]>();
  private values = new PendingRequests<StorageEntry>();

  handleKeysResponse(_backend: StorageBackend, keys: string[], requestId: string): void {
    this.keys.resolve(requestId, keys);
  }

  handleValueResponse(entry: StorageEntry, requestId: string): void {
    this.values.resolve(requestId, entry);
  }

  waitForKeys(requestId: string, timeoutMs: number = 3000): Promise<string[] | null> {
    return this.keys.waitFor(requestId, timeoutMs);
  }

  waitForValue(requestId: string, timeoutMs: number = 3000): Promise<StorageEntry | null> {
    return this.values.waitFor(requestId, timeoutMs);
  }

  cancelPending(): void {
    this.keys.resolveAll(null);
    this.values.resolveAll(null);
  }
}
