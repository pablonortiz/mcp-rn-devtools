import { redact } from '../utils/redact.js';
import { foregroundHint, isAppPaused } from '../cdp/app-state.js';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import type { SDKBridgeServer } from '../sdk-bridge/sdk-server.js';

export function registerGetNavigationState(
  server: ToolRegistrar,
  cm: ConnectionManager,
  sdkBridge: SDKBridgeServer,
): void {
  server.tool(
    'get_navigation_state',
    'Get the current navigation state (React Navigation). Zero-config: the runtime agent discovers the navigation container automatically; the SDK channel is used when available.',
    {},
    { readOnlyHint: true },
    async () => {
      // SDK channel first (richer, event-driven)
      if (cm.sdkConnected) {
        const state = await sdkBridge.getNavigationState();
        if (state) {
          const lines = [
            `Current Route: ${state.currentRoute.name}`,
            `Route Key: ${state.currentRoute.key}`,
            state.currentRoute.params
              ? `Params: ${JSON.stringify(redact(state.currentRoute.params), null, 2)}`
              : null,
            `Navigator Type: ${state.type}`,
            `Stack Index: ${state.index}`,
            '',
            'Navigation Stack:',
            ...state.stack.map(
              (route, i) =>
                `  ${i === state.index ? '→' : ' '} ${route.name}${route.params ? ` (${JSON.stringify(redact(route.params))})` : ''}`,
            ),
          ].filter(Boolean);

          return text(lines.join('\n'));
        }
      }

      return readAgentNavigation(cm);
    },
  );
}

async function readAgentNavigation(cm: ConnectionManager) {
  if (!cm.connected && !cm.sdkConnected) return text('Not connected to a React Native app. Run health_check.');
  const nav = cm.connected ? await cm.agentBridge.getNavigation(cm.cdp).catch(() => null) : null;
  if (nav?.found) {
    return text([
      `Current Route: ${JSON.stringify(redact(nav.currentRoute), null, 2)}`,
      '',
      'Navigation State:',
      JSON.stringify(redact(nav.state), null, 2),
    ].join('\n'));
  }

  const hint = foregroundHint(nav?.appState);
  if (isAppPaused(nav?.appState)) return text(`Navigation state unavailable. ${hint} Retry get_navigation_state.`);
  if (!nav || nav.error) {
    return text(['Could not read navigation state.', hint, 'Run health_check.'].filter(Boolean).join(' '));
  }
  const reason = hint ? `Navigation state unavailable. ${hint}` : 'No navigation container found.';
  return text(`${reason} Check that the React Navigation container has rendered or provide a navigationRef through mcp-rn-devtools-sdk.`);
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}
