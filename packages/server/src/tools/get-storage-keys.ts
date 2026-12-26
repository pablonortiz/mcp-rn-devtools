import { entryLimit } from './entry-limit.js';
import { redactBody } from '../utils/redact.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import type { SDKBridgeServer } from '../sdk-bridge/sdk-server.js';

export function registerGetStorageKeys(
  server: ToolRegistrar,
  cm: ConnectionManager,
  sdkBridge: SDKBridgeServer,
): void {
  server.tool(
    'get_storage_keys',
    'List storage keys from AsyncStorage or MMKV. AsyncStorage works zero-config via the runtime agent; MMKV requires the SDK.',
    {
      backend: z
        .enum(['async-storage', 'mmkv'])
        .optional()
        .default('async-storage')
        .describe('Storage backend to query'),
      search: z.string().optional().describe('Filter keys containing this string'),
      limit: entryLimit.optional().default(100).describe('Max number of keys to return'),
    },
    { readOnlyHint: true },
    async ({ backend, search, limit }) => {
      let keys: string[] | null = null;

      if (cm.sdkConnected) {
        keys = await sdkBridge.getStorageKeys(backend);
      }

      // Zero-config agent fallback (AsyncStorage via native module proxy)
      if (!keys && backend === 'async-storage' && cm.connected) {
        const result = await cm.agentBridge.storageOp(cm.cdp, 'keys');
        if (result.error) return { isError: true, content: [{ type: 'text', text: redactBody(result.error) }] };
        if (result.ok && Array.isArray(result.value)) {
          keys = result.value as string[];
        }
      }

      if (!keys) {
        const hint = cm.sdkConnected
          ? `The SDK did not return a ${backend} result. Check the storage connector.`
          : backend === 'mmkv'
          ? 'MMKV requires SDK connection. Install mcp-rn-devtools-sdk and pass mmkv prop to <RNDevtoolsProvider>.'
          : 'Not connected. Make sure Metro is running and the app is active.';

        return {
          isError: true,
          content: [{ type: 'text', text: `Could not retrieve storage keys. ${hint}` }],
        };
      }

      // Apply search filter
      if (search) {
        const s = search.toLowerCase();
        keys = keys.filter((k) => k.toLowerCase().includes(s));
      }

      // Apply limit
      const total = keys.length;
      if (keys.length > limit) {
        keys = keys.slice(0, limit);
      }

      if (keys.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: search
                ? `No ${backend} keys found matching "${search}".`
                : `No ${backend} keys found.`,
            },
          ],
        };
      }

      const lines = [
        `${backend} keys (${keys.length}${total > limit ? ` of ${total}` : ''}):`,
        '',
        ...keys.map((k) => `  - ${k}`),
      ];

      return { content: [{ type: 'text', text: lines.join('\n') }] };
    },
  );
}
