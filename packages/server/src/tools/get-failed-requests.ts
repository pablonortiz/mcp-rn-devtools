import { emptyNetworkHint, networkFilters, networkResult, readNetwork } from './network-query.js';
import { redactText } from '../utils/redact.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import { FULL_PARAM_DESCRIPTION, formatBody, renderEntries } from './entry-format.js';

export function registerGetFailedRequests(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'get_failed_requests',
    'Get failed HTTP requests (status >= 400 or network errors) from the running React Native app.',
    {
      ...networkFilters,
      full: z.boolean().optional().default(false).describe(FULL_PARAM_DESCRIPTION),
    },
    { readOnlyHint: true },
    async ({ full, wait_ms, ...filters }, { signal }) => {
      const { requests, failed } = await readNetwork(cm, { ...filters, statusFilter: 'failed' }, wait_ms, signal);
      if (!requests.length) return networkResult(emptyNetworkHint(cm, true), failed);

      const formatted = requests.map((r) => {
        const status = r.status !== null ? `${r.status}` : 'no status';
        const duration = r.duration != null ? `${r.duration}ms` : 'unknown';
        const error = r.error ? `\n  Error: ${redactText(r.error)}` : '';
        const body = r.responseBody
          ? `\n  Response: ${formatBody(r.responseBody, full)}`
          : '';
        return `${r.method} ${redactText(r.url)} → ${status} (${duration})${error}${body}`;
      });

      return networkResult(renderEntries('failed request(s)', formatted, full), failed);
    },
  );
}
