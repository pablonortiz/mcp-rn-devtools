import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import type { SDKBridgeServer } from '../sdk-bridge/sdk-server.js';
import { resolvePath } from '../managers/state-manager.js';
import { pruneValue } from '../utils/prune.js';
import { redactAtPath, redactText } from '../utils/redact.js';

interface StateQuery {
  name?: string;
  path?: string;
  paths?: string[];
  depth: number;
}

export function registerGetAppState(
  server: ToolRegistrar,
  cm: ConnectionManager,
  sdkBridge: SDKBridgeServer,
): void {
  server.tool(
    'get_app_state',
    'Get application state from Redux/Zustand stores. Zero-config: discovers Redux stores automatically via the injected runtime agent. The optional SDK adds Zustand and custom stores.',
    {
      name: z.string().optional().describe('Store name to query (omit to use the first/only store)'),
      path: z.string().min(1).optional().describe('Dot-separated path, e.g. "cart.items.0.name"'),
      paths: z.array(z.string().min(1)).min(1).max(20).optional()
        .describe('Read multiple paths from one store snapshot instead of path. Missing fields show [missing].'),
      depth: z.number().int().min(1).max(8).optional().default(4)
        .describe('Levels of nesting to expand — deeper levels are summarized'),
    },
    { readOnlyHint: true },
    async (query) => {
      if (query.path && query.paths) return { ...text('Pass either path or paths, not both.'), isError: true };
      if (cm.sdkConnected) {
        const result = await readSdkState(cm, sdkBridge, query);
        if (result) return result;
      }
      if (cm.connected) return readAgentState(cm, query);
      return text('Not connected to a React Native app. Run health_check.');
    },
  );
}

async function readSdkState(cm: ConnectionManager, bridge: SDKBridgeServer, query: StateQuery) {
  const { name, path, paths, depth } = query;
  const snapshot = await bridge.getAppState(name);
  if (!snapshot) return null;
  if (paths) {
    const fields = paths.map((field) => ({ data: pruneValue(resolvePath(snapshot.state, field), depth) }));
    return formatFields(snapshot.name, paths, fields, 'sdk');
  }
  if (path) {
    const value = resolvePath(snapshot.state, path);
    if (value === undefined) return text(`Path "${path}" not found in store "${snapshot.name}".`);
    return formatState(pruneValue(value, depth), [], snapshot.name, path, 'sdk');
  }
  const result = cm.stateManager.getState(name, undefined, depth);
  return result.found ? formatState(result.data, result.stores, name, undefined, 'sdk') : null;
}

async function readAgentState(cm: ConnectionManager, { name, path, paths, depth }: StateQuery) {
  const result = await cm.agentBridge.getState(cm.cdp, name, paths ?? path, depth);
  if (result?.error) return { ...text(`Store read failed: ${redactText(result.error)}`), isError: true };
  if (!result?.found) {
    if (name && result?.stores.length) return text(`Store "${name}" not found. Available stores: ${result.stores.join(', ')}`);
    return text('No Redux store discovered. For Zustand or custom stores, pass stateManagers to the SDK provider.');
  }
  const store = result.store ?? 'redux';
  if (result.missing) return text(`Path "${path}" not found in store "${store}".`);
  if (paths) {
    if (!result.fields) return { ...text('Reconnect to update the runtime agent.'), isError: true };
    return formatFields(store, paths, result.fields, 'agent');
  }
  if (!path) cm.stateManager.addSnapshot({ name: store, state: result.data, timestamp: Date.now() });
  return formatState(result.data, result.stores, store, path, 'agent');
}

function formatFields(store: string, paths: string[], fields: Array<{ data?: unknown }>, source: string) {
  const values = Object.fromEntries(paths.map((path, index) => {
    const value = fields[index]?.data;
    return [path, value === undefined ? '[missing]' : redactAtPath(path, value)];
  }));
  return text(`State for "${store}" [${source}]:\n\n${JSON.stringify(values, null, 2)}`);
}

function formatState(
  data: unknown,
  stores: string[],
  name?: string,
  path?: string,
  source?: string,
) {
  const header = name
    ? `State for "${name}"${path ? ` at path "${path}"` : ''} [${source}]:`
    : `All stores (${stores.join(', ')}) [${source}]:`;
  const formatted = JSON.stringify(redactAtPath(path, data), null, 2);
  return text(`${header}\n\n${formatted}`);
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}
