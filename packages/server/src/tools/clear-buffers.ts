import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';

const BUFFERS = ['logs', 'errors', 'network', 'actions', 'state', 'renders', 'navigation'] as const;

export function registerClearBuffers(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'clear_buffers',
    'Clear captured data buffers (logs, errors, network, actions, state, renders, navigation). Call before reproducing a bug so subsequent reads contain only fresh data.',
    {
      buffers: z
        .array(z.enum(BUFFERS))
        .optional()
        .describe('Buffers to clear (omit to clear all)'),
    },
    async ({ buffers }) => {
      const targets = buffers?.length ? [...new Set(buffers)] : BUFFERS;

      const warnings: string[] = [];
      for (const buffer of targets) {
        switch (buffer) {
          case 'logs':
            cm.logManager.clear();
            break;
          case 'errors':
            cm.errorManager.clear();
            break;
          case 'network':
            await cm.networkManager.resetCapture(cm.cdp).catch(() => warnings.push('network'));
            break;
          case 'actions':
            if (cm.connected) await cm.agentBridge.drainActions(cm.cdp).catch(() => warnings.push('actions'));
            cm.actionManager.clear();
            break;
          case 'state':
            cm.stateManager.clear();
            break;
          case 'navigation':
            cm.navigationTimingManager.clear();
            break;
          case 'renders':
            cm.renderManager.clear();
            break;
        }
      }

      const text = warnings.length
        ? `Cleared local buffers. Could not drain runtime queues: ${warnings.join(', ')}. Older entries may reappear.`
        : `Cleared: ${targets.join(', ')}. Reproduce the scenario now.`;
      return { content: [{ type: 'text', text }] };
    },
  );
}
