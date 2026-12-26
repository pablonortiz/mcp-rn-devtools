import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';

export function registerResolveSourceLocation(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'resolve_source_location',
    'Resolve a bundle line/column (e.g. from a CPU profile or stack trace showing index.bundle:69306) back to the original source file and line. Requires Metro to be running.',
    {
      bundle_url: z.string().url().regex(/^https?:\/\//i).optional()
        .describe('Full .bundle URL from a stack frame. Uses the selected local Metro port, including for lazy bundles.'),
      line: z.number().int().positive().describe('One-based line in the bundle'),
      column: z.number().int().nonnegative().default(0).describe('Zero-based column in the bundle'),
    },
    { readOnlyHint: true },
    async ({ line, column, bundle_url }) => {
      const location = bundle_url
        ? await cm.sourcemapManager.resolveAtUrl(bundle_url, line, column)
        : await cm.sourcemapManager.resolve(line, column);

      if (!location) {
        return {
          content: [
            {
              type: 'text',
              text: `Could not resolve bundle line ${line}:${column}. Make sure Metro is running on port ${cm.metroPort}.`,
            },
          ],
        };
      }

      const lines = [
        `Bundle line ${line}:${column} →`,
        `  File: ${location.source}`,
        `  Line: ${location.line}:${location.column}`,
      ];

      if (location.name) {
        lines.push(`  Symbol: ${location.name}`);
      }

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
      };
    },
  );
}
