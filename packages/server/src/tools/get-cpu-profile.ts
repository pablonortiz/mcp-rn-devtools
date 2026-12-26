import { formatPosition } from './entry-format.js';
import { redactText } from '../utils/redact.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';

export function registerGetCPUProfile(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'get_cpu_profile',
    'Profile CPU usage for a given duration and return the hottest functions sorted by self time.',
    {
      duration: z
        .number()
        .optional()
        .default(5000)
        .describe('Profiling duration in milliseconds (default 5000, max 30000)'),
    },
    { readOnlyHint: true },
    async ({ duration }) => {
      if (!cm.connected) {
        return {
          content: [
            {
              type: 'text',
              text: 'Not connected to a React Native app. Make sure Metro is running and a Hermes-powered app is active.',
            },
          ],
        };
      }

      const cappedDuration = Math.min(Math.max(duration, 500), 30000);

      try {
        const functions = await cm.performanceManager.getCPUProfile(cm.cdp, cappedDuration);

        if (functions.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `CPU profile completed (${cappedDuration}ms) — no significant function activity recorded.`,
              },
            ],
          };
        }

        const lines = [
          `CPU Profile (${cappedDuration}ms) — Top functions by self time:`,
          '',
          ...functions.map((fn, i) => {
            const loc = fn.url !== '(native)' ? ` (${redactText(fn.url)}${formatPosition('cdp', fn.lineNumber)})` : ' (native)';
            return `  ${i + 1}. ${fn.functionName} — ${Number(fn.selfTime.toFixed(3))}ms${loc}`;
          }),
        ];

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
        };
      } catch (e) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to get CPU profile: ${(e as Error).message}`,
            },
          ],
        };
      }
    },
  );
}
