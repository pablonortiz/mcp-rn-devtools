import { emptyNetworkHint, networkFilters, networkResult, readNetwork } from './network-query.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import { redactHeaders, redactText } from '../utils/redact.js';
import { FULL_PARAM_DESCRIPTION, formatBody, renderEntries } from './entry-format.js';

export function registerGetNetworkRequests(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'get_network_requests',
    'Get HTTP network requests from the running React Native app. Shows URL, method, status and duration; verbose mode adds headers and truncated bodies (secrets redacted).',
    {
      ...networkFilters,
      verbose: z.boolean().optional().default(false)
        .describe('Include request/response headers and truncated bodies'),
      full: z.boolean().optional().default(false).describe(FULL_PARAM_DESCRIPTION),
    },
    { readOnlyHint: true },
    async ({ full, verbose, wait_ms, ...filters }, { signal }) => {
      const { requests, failed } = await readNetwork(cm, filters, wait_ms, signal);
      if (!requests.length) return networkResult(emptyNetworkHint(cm, false), failed);

      const formatted = requests.map((r) => {
        const status = r.status !== null ? `${r.status}` : r.error ? 'failed' : 'pending';
        const duration = r.duration != null ? `${r.duration}ms` : r.error ? 'unknown' : 'ongoing';
        const error = r.error ? ` [${redactText(r.error)}]` : '';
        const summary = `${r.method} ${redactText(r.url)} → ${status} (${duration})${error} [${r.source}]`;
        if (!verbose) return summary;

        const detail: string[] = [summary];
        const reqHeaders = redactHeaders(r.requestHeaders);
        const resHeaders = redactHeaders(r.responseHeaders);
        if (reqHeaders && Object.keys(reqHeaders).length > 0) {
          detail.push(`  request headers: ${JSON.stringify(reqHeaders)}`);
        }
        if (r.requestBody) {
          detail.push(`  request body: ${formatBody(r.requestBody, full)}`);
        }
        if (resHeaders && Object.keys(resHeaders).length > 0) {
          detail.push(`  response headers: ${JSON.stringify(resHeaders)}`);
        }
        if (r.responseBody) {
          detail.push(`  response body: ${formatBody(r.responseBody, full)}`);
        }
        return detail.join('\n');
      });

      return networkResult(renderEntries('network request(s)', formatted, full), failed);
    },
  );
}
