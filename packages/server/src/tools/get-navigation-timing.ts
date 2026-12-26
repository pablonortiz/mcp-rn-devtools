import { entryLimit } from './entry-limit.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';

export function registerGetNavigationTiming(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'get_navigation_timing',
    'Get elapsed time between route changes, including time spent on the previous screen. Requires mcp-rn-devtools-sdk with navigationRef.',
    {
      route: z.string().optional().describe('Filter transitions involving this route name'),
      limit: entryLimit.optional().describe('Max transitions to return'),
      since: z.number().optional().describe('Only return transitions after this timestamp (ms)'),
      slow_threshold: z.number().optional().describe('Minimum interval between routes (ms)'),
      summary: z.boolean().optional().default(false).describe('Return per-route aggregate summary'),
    },
    { readOnlyHint: true },
    async ({ route, limit, since, slow_threshold, summary }) => {
      if (!cm.sdkConnected) {
        return {
          content: [
            {
              type: 'text',
              text: 'SDK not connected. Navigation timing requires mcp-rn-devtools-sdk with navigationRef configured.',
            },
          ],
        };
      }

      const transitions = cm.navigationTimingManager.getTransitions({
        route,
        limit: limit ?? (summary ? undefined : 50),
        since,
        slow_threshold,
      });

      if (summary) {
        const stats = cm.navigationTimingManager.getSummary(transitions);

        if (stats.length === 0) {
          return {
            content: [{ type: 'text', text: 'No navigation transitions recorded yet. Navigate between screens in the app.' }],
          };
        }

        const lines = [
          'Navigation Timing Summary (average interval before entering each route):',
          '',
          ...stats.map((s, i) =>
            `  ${i + 1}. ${s.route} — avg ${s.avgMountTime}ms, ${s.visits} visit(s), longest ${s.slowest}ms`,
          ),
        ];

        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      if (transitions.length === 0) {
        return {
          content: [{ type: 'text', text: 'No navigation transitions found matching the criteria.' }],
        };
      }

      const formatted = transitions.map((t) => {
        const time = new Date(t.timestamp).toISOString();
        return `[${time}] ${t.fromRoute} → ${t.toRoute}: ${t.duration}ms`;
      });

      return {
        content: [
          {
            type: 'text',
            text: `${transitions.length} transition(s):\n\n${formatted.join('\n')}`,
          },
        ],
      };
    },
  );
}
