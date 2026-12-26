import { redactText } from '../utils/redact.js';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';

export function registerTakeHeapSnapshot(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'take_heap_snapshot',
    'Take a heap snapshot and return a summary with largest groups by shallow size. This may take a few seconds.',
    {},
    { readOnlyHint: true },
    async () => {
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

      try {
        const summary = await cm.performanceManager.takeHeapSnapshot(cm.cdp);
        const totalMB = (summary.totalSize / (1024 * 1024)).toFixed(2);

        const lines = [
          `Heap Snapshot Summary`,
          `Total size: ${totalMB} MB`,
          `Total objects: ${summary.totalObjects.toLocaleString()}`,
          '',
          'Top groups by shallow size:',
          ...summary.topRetainers.map((r, i) => {
            const sizeMB = (r.size / (1024 * 1024)).toFixed(3);
            return `  ${i + 1}. ${redactText(r.name)} — ${sizeMB} MB (${r.count} objects)`;
          }),
        ];

        if (summary.topRetainers.length === 0) {
          lines.push('  (no retainer data available)');
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
        };
      } catch (e) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to take heap snapshot: ${(e as Error).message}`,
            },
          ],
        };
      }
    },
  );
}
