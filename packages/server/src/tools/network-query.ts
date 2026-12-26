import { entryLimit } from './entry-limit.js';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { ConnectionManager } from '../managers/connection-manager.js';
import type { NetworkQuery } from '../managers/network-manager.js';

export const networkFilters = {
  full: z.boolean().default(false)
    .describe('Show captured text bodies up to 4096 characters each and remove the overall output cap. For get_network_requests also enable verbose.'),
  limit: entryLimit.default(50).describe('Newest matching requests to return'),
  since: z.number().optional().describe('Minimum request start time on the device (ms)'),
  search: z.string().optional().describe('Case-insensitive URL substring'),
  method: z.string().trim().min(1).optional().describe('Exact HTTP method, case-insensitive'),
  status: z.number().int().min(100).max(599).optional().describe('Exact HTTP status'),
  wait_ms: z.number().int().min(0).max(30000).default(0)
    .describe('If no matching response exists, wait up to this long. Clear network first to capture a new event.'),
};

export async function readNetwork(manager: ConnectionManager, query: NetworkQuery, waitMs: number, signal: AbortSignal) {
  const deadline = Date.now() + waitMs;
  const target = manager.currentTargetKey;
  while (true) {
    const network = manager.networkManager;
    const failed = await network.flush(manager.cdp).then(() => false, () => true);
    if (target !== manager.currentTargetKey) throw new Error('Target changed during capture. Retry on the selected device.');
    const requests = network.getRequests(query);
    const ready = !waitMs || requests.some((request) => request.status !== null || request.error);
    if (failed || ready || (!network.interceptorInstalled && !manager.sdkConnected)) return { requests, failed };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { requests, failed };
    await delay(Math.min(remaining, 250), undefined, { signal });
  }
}

export function emptyNetworkHint(manager: ConnectionManager, failuresOnly: boolean): string {
  if (!manager.sdkConnected) {
    if (!manager.connected) return 'Not connected to a React Native app — run health_check for the diagnosis.';
    if (!manager.networkManager.interceptorInstalled) return 'Network capture unavailable. Check XMLHttpRequest and run health_check.';
  }
  const count = manager.networkManager.totalCount;
  if (!count) return 'No network requests captured. Reproduce the request or use wait_ms.';
  const label = failuresOnly ? 'failed requests' : 'requests';
  return `No matching ${label} among ${count} captured. Check the filters.`;
}

export function networkResult(message: string, failed: boolean) {
  const text = failed ? `Live network read failed. Showing cached data only. Run health_check.\n${message}` : message;
  return { content: [{ type: 'text' as const, text }] };
}
