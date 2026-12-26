import type { NetworkRequest } from '@mcp-rn-devtools/shared';
import {
  NETWORK_BUFFER_SIZE,
  NETWORK_POLL_INTERVAL_MS,
  GLOBAL_NETWORK_KEY,
  GLOBAL_INJECTED_KEY,
} from '@mcp-rn-devtools/shared';
import type { CDPConnection } from '../cdp/connection.js';
import { evaluateByValue } from '../cdp/evaluate.js';
import { logger } from '../utils/logger.js';

// `global` is not a binding in Hermes' evaluate scope (Metro only passes it to
// module factories), so the scripts resolve the global object themselves.
export const NETWORK_INTERCEPTOR_SCRIPT = `
(function() {
  var g = (typeof globalThis !== 'undefined' ? globalThis : this);
  if (g.${GLOBAL_INJECTED_KEY}) return true;
  if (typeof g.XMLHttpRequest !== 'function') return false;
  g.${GLOBAL_INJECTED_KEY} = true;
  g.${GLOBAL_NETWORK_KEY} = [];

  var _id = 0;
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  var origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function(method, url) {
    this._devtools = {
      id: 'cdp-net-' + (++_id),
      method: method,
      url: typeof url === 'string' ? url : String(url),
      requestHeaders: {},
      startTime: Date.now()
    };
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function(key, value) {
    if (this._devtools) {
      this._devtools.requestHeaders[key] = value;
    }
    return origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function(body) {
    if (this._devtools) {
      this._devtools.requestBody = typeof body === 'string' ? body.substring(0, 4096) : null;
      var entry = this._devtools;
      this._devtools = null;
      var finished = false;
      var queue = g.${GLOBAL_NETWORK_KEY};
      function failed() { entry.error = 'Network error'; }
      function timedOut() { entry.error = 'Timeout'; }
      function aborted() { entry.error = 'Aborted'; }
      function finish() {
        if (finished) return;
        finished = true;
        this.removeEventListener('loadend', finish);
        this.removeEventListener('error', failed);
        this.removeEventListener('timeout', timedOut);
        this.removeEventListener('abort', aborted);
        if (g.${GLOBAL_NETWORK_KEY} !== queue) return;
        entry.status = entry.error ? null : this.status;
        entry.endTime = Date.now();
        entry.duration = entry.endTime - entry.startTime;
        try {
          entry.responseHeaders = {};
          var headers = this.getAllResponseHeaders();
          if (headers) {
            headers.split('\\r\\n').forEach(function(line) {
              var idx = line.indexOf(': ');
              if (idx > 0) entry.responseHeaders[line.substring(0, idx)] = line.substring(idx + 2);
            });
          }
        } catch(e) {}
        try {
          if (this.responseType === '' || this.responseType === 'text') {
            entry.responseBody = typeof this.responseText === 'string' ? this.responseText.substring(0, 4096) : null;
          }
        } catch(e) {}
        if (queue.length >= ${NETWORK_BUFFER_SIZE}) queue.shift();
        queue.push(entry);
      }
      this.addEventListener('loadend', finish);
      this.addEventListener('error', failed);
      this.addEventListener('timeout', timedOut);
      this.addEventListener('abort', aborted);
      try {
        return origSend.apply(this, arguments);
      } catch (error) {
        failed();
        finish.call(this);
        throw error;
      }
    }
    return origSend.apply(this, arguments);
  };
  return true;
})()
`;

export const DRAIN_SCRIPT = `
(function() {
  var g = (typeof globalThis !== 'undefined' ? globalThis : this);
  var arr = g.${GLOBAL_NETWORK_KEY};
  if (!arr || arr.length === 0) return JSON.stringify([]);
  var items = arr.splice(0, arr.length);
  return JSON.stringify(items);
})()
`;

const RESET_SCRIPT = `
(function() {
  var g = (typeof globalThis !== 'undefined' ? globalThis : this);
  var arr = g.${GLOBAL_NETWORK_KEY};
  if (arr) arr.splice(0, arr.length);
  g.${GLOBAL_NETWORK_KEY} = [];
  return true;
})()
`;

export interface NetworkQuery {
  limit?: number;
  since?: number;
  search?: string;
  method?: string;
  status?: number;
  statusFilter?: 'failed' | 'success';
}

export class NetworkManager {
  private buffer: NetworkRequest[] = [];
  private sdkRequests = new Map<string, NetworkRequest>();
  private discarded = new Set<string>();
  private generation = 0;
  private polling = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private sdkConnected = false;
  private _interceptorInstalled = false;

  /** True once the zero-config XHR interceptor is confirmed running in the app. */
  get interceptorInstalled(): boolean {
    return this._interceptorInstalled;
  }

  addFromSDK(request: Omit<NetworkRequest, 'source'>): void {
    if (this.discarded.has(request.id)) return;
    const existing = this.sdkRequests.get(request.id);
    if (existing) {
      if (existing.status === null && !existing.error && existing.endTime == null) Object.assign(existing, request);
      return;
    }
    const entry: NetworkRequest = { ...request, source: 'sdk' };
    this.sdkRequests.set(entry.id, entry);
    this.push(entry);
  }

  getRequests(options: NetworkQuery = {}): NetworkRequest[] {
    const search = options.search?.toLowerCase();
    const method = options.method?.toUpperCase();
    const matches: NetworkRequest[] = [];
    for (let i = this.buffer.length - 1; i >= 0; i--) {
      const request = this.buffer[i];
      if (options.since !== undefined && request.startTime < options.since) continue;
      if (options.status !== undefined && request.status !== options.status) continue;
      if (method && request.method.toUpperCase() !== method) continue;
      if (search && !request.url.toLowerCase().includes(search)) continue;
      const failed = !!request.error || (request.status !== null && request.status >= 400);
      if (options.statusFilter === 'failed' && !failed) continue;
      if (options.statusFilter === 'success' && (failed || !request.status)) continue;
      matches.push(request);
      if (matches.length === options.limit) break;
    }
    return matches.reverse();
  }

  getFailedRequests(options?: NetworkQuery): NetworkRequest[] {
    return this.getRequests({ ...options, statusFilter: 'failed' });
  }

  get totalCount(): number {
    return this.buffer.length;
  }

  get failedCount(): number {
    return this.buffer.filter(
      (e) => (e.status !== null && e.status >= 400) || e.error,
    ).length;
  }

  setSDKConnected(connected: boolean): void {
    if (connected !== this.sdkConnected) this.generation++;
    this.sdkConnected = connected;
  }

  async injectInterceptor(cdp: CDPConnection): Promise<boolean> {
    try {
      const installed = await evaluateByValue(cdp, NETWORK_INTERCEPTOR_SCRIPT);
      this._interceptorInstalled = installed === true;
      if (this._interceptorInstalled) logger.info('Network interceptor injected via CDP');
      else logger.warn('Network interceptor not installed: XMLHttpRequest is not available in this runtime');
    } catch (e) {
      this._interceptorInstalled = false;
      logger.warn('Failed to inject network interceptor', (e as Error).message);
    }
    return this._interceptorInstalled;
  }

  startPolling(cdp: CDPConnection): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      if (this.polling) return;
      this.polling = true;
      void this.flush(cdp).catch(() => {}).finally(() => { this.polling = false; });
    }, NETWORK_POLL_INTERVAL_MS);
  }

  async flush(cdp: CDPConnection): Promise<void> {
    if (!this._interceptorInstalled || !cdp.connected) return;
    const generation = this.generation;
    const value = await evaluateByValue(cdp, DRAIN_SCRIPT);
    if (generation !== this.generation || this.sdkConnected || typeof value !== 'string') return;
    const requests: NetworkRequest[] = JSON.parse(value);
    for (const request of requests) this.push({ ...request, source: 'cdp' });
  }

  stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /** The runtime is gone (disconnect, reload, yield): the interceptor must be injected again. */
  detach(): void {
    this.generation++;
    this.stopPolling();
    this._interceptorInstalled = false;
  }

  async resetCapture(cdp: CDPConnection): Promise<void> {
    for (const request of this.sdkRequests.values()) {
      if (request.status !== null || request.error || request.endTime != null) continue;
      this.discarded.add(request.id);
      if (this.discarded.size > NETWORK_BUFFER_SIZE) this.discarded.delete(this.discarded.values().next().value!);
    }
    this.clear();
    if (this._interceptorInstalled && cdp.connected) await evaluateByValue(cdp, RESET_SCRIPT);
  }

  clear(): void {
    this.generation++;
    this.sdkRequests.clear();
    this.buffer = [];
  }

  private push(entry: NetworkRequest): void {
    this.buffer.push(entry);
    if (this.buffer.length > NETWORK_BUFFER_SIZE) {
      const oldest = this.buffer.shift();
      if (oldest?.source === 'sdk') this.sdkRequests.delete(oldest.id);
    }
  }
}
