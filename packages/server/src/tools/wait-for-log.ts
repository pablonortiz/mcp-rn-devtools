import { redactBody } from '../utils/redact.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';

import type { ConsoleLogEntry, ErrorEntry } from '@mcp-rn-devtools/shared';

export function registerWaitForLog(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'wait_for_log',
    'Block until a console log or error matching a pattern appears (only new entries after registration). Use it to synchronize with app activity: call it, interact with the app, and it returns the moment the log shows up.',
    {
      pattern: z.string().min(1).describe('Pattern to match against log messages (regex, falls back to substring)'),
      timeout_ms: z.number().min(500).max(60000).optional().default(10000)
        .describe('How long to wait before giving up'),
      include_errors: z.boolean().optional().default(true).describe('Also match error entries'),
    },
    { readOnlyHint: true },
    async ({ pattern, timeout_ms, include_errors }, { signal }) => {
      const result = await waitForEntry(cm, buildMatcher(pattern), timeout_ms, include_errors, signal);
      const text = result ?? `No log matching "${pattern}" appeared within ${timeout_ms}ms.`;
      return { content: [{ type: 'text', text }] };
    },
  );
}

function waitForEntry(
  manager: ConnectionManager,
  matches: (message: string) => boolean,
  timeout: number,
  includeErrors: boolean,
  signal: AbortSignal,
): Promise<string | undefined> {
  const start = Date.now();
  return new Promise((resolve) => {
    const finish = (result?: string) => {
      clearTimeout(timer);
      manager.logManager.off('entry', onEntry);
      manager.errorManager.off('entry', onEntry);
      manager.off('shutdown', cancel);
      manager.off('connecting', cancel);
      signal.removeEventListener('abort', cancel);
      resolve(result);
    };
    const cancel = () => finish('Log wait interrupted. Retry after checking the connection.');
    const onEntry = (entry: ConsoleLogEntry | ErrorEntry) => {
      if (!matches(entry.message)) return;
      const kind = 'level' in entry ? 'log' : 'error';
      const prefix = 'level' in entry ? `[${entry.level}] ` : '';
      finish(`Matched ${kind} after ${Date.now() - start}ms:\n${prefix}${redactBody(entry.message)}`);
    };
    const timer = setTimeout(finish, timeout);
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel);
    manager.once('shutdown', cancel);
    manager.once('connecting', cancel);
    manager.logManager.on('entry', onEntry);
    if (includeErrors) manager.errorManager.on('entry', onEntry);
  });
}

function buildMatcher(pattern: string): (message: string) => boolean {
  try {
    const regex = new RegExp(pattern, 'i');
    return (message) => regex.test(message);
  } catch {
    const needle = pattern.toLowerCase();
    return (message) => message.toLowerCase().includes(needle);
  }
}
