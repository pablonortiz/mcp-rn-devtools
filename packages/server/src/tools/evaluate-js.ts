import { redact, redactBody, redactText, redactAtPath } from '../utils/redact.js';
import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import { CDPRequestTimeoutError, type CDPConnection } from '../cdp/connection.js';
import { APP_STATE_EXPRESSION, foregroundHint } from '../cdp/app-state.js';
import { evaluateByValue } from '../cdp/evaluate.js';

const EVAL_SLOTS_KEY = '__RN_DEVTOOLS_EVAL__';
const POLL_INTERVAL_MS = 100;

/**
 * Hermes' evaluate scope has no `global` binding (Metro only passes it to
 * module factories) and its eval is always indirect, so aliasing `global` for
 * the duration of the call is the only way `global.foo` works like in app code.
 * Statements and completion values behave like a plain Runtime.evaluate.
 */
export function withGlobalAlias(expression: string): string {
  return `(function() {
  var g = (typeof globalThis !== 'undefined' ? globalThis : this);
  var had = ('global' in g);
  if (!had) g.global = g;
  try { return (0, eval)(${JSON.stringify(expression)}); }
  finally { if (!had) delete g.global; }
})()`;
}

// Hermes does not await React Native's Promise polyfill through CDP.
function awaitingScript(expression: string, id: string, timeoutMs: number): string {
  return `(function() {
    var g = (typeof globalThis !== 'undefined' ? globalThis : this);
    var slots = g.${EVAL_SLOTS_KEY} || (g.${EVAL_SLOTS_KEY} = {});
    var id = ${JSON.stringify(id)};
    if (!('global' in g)) { g.global = g; slots.aliases = 0; }
    var ownsAlias = typeof slots.aliases === 'number';
    if (ownsAlias) slots.aliases++;
    var slot = slots[id] = { done: false };
    function release() {
      if (!ownsAlias) return;
      ownsAlias = false;
      if (--slots.aliases === 0) {
        if (g.global === g) delete g.global;
        delete slots.aliases;
      }
    }
    slot.dispose = function() {
      release();
      if (slots[id] === slot) delete slots[id];
      if (typeof clearTimeout === 'function') clearTimeout(timer);
    };
    // Bound abandoned slots even if the debugger disconnects before polling.
    var timer = typeof setTimeout === 'function' ? setTimeout(slot.dispose, ${timeoutMs + 1000}) : null;
    function serialize(value) {
      if (typeof value === 'number' && !isFinite(value)) return String(value);
      try { var json = JSON.stringify(value); return json === undefined ? String(value) : json; }
      catch (error) { return String(value); }
    }
    function settle(ok, value) {
      if (slots[id] !== slot || slot.done) return;
      slot.done = true;
      slot.ok = ok;
      slot.value = ok ? serialize(value) : String((value && (value.stack || value.message)) || value);
      release();
    }
    try {
      var result = (0, eval)(${JSON.stringify(expression)});
      if (result && typeof result.then === 'function') {
        result.then(function(value) { settle(true, value); }, function(error) { settle(false, error); });
      } else settle(true, result);
    } catch (error) { settle(false, error); }
    return 'started';
  })()`;
}

function readSlotScript(id: string, last: boolean): string {
  return `(function() {
    var g = (typeof globalThis !== 'undefined' ? globalThis : this);
    var slot = (g.${EVAL_SLOTS_KEY} || {})[${JSON.stringify(id)}];
    if (!slot) return JSON.stringify({ done: true, ok: false, value: 'Evaluation lost after runtime reload or expiry' });
    if (slot.done || ${last}) slot.dispose();
    ${last ? `if (!slot.done) slot.appState = ${APP_STATE_EXPRESSION};` : ''}
    return JSON.stringify(slot);
  })()`;
}

export interface SettledEvaluation {
  ok: boolean;
  value: string;
}

export async function evaluateAwaiting(
  cdp: CDPConnection,
  expression: string,
  timeoutMs: number,
): Promise<SettledEvaluation> {
  const id = `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await evaluateByValue(cdp, awaitingScript(expression, id, timeoutMs));
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const last = Date.now() >= deadline;
    const raw = await evaluateByValue(cdp, readSlotScript(id, last));
    const slot = JSON.parse(String(raw)) as SettledEvaluation & { done: boolean; appState?: unknown };
    if (slot.done) return { ok: slot.ok, value: slot.value };
    if (last) {
      const hint = foregroundHint(slot.appState);
      const reason = `Promise did not settle within ${timeoutMs}ms`;
      return { ok: false, value: hint ? `${reason}. ${hint} The operation may still complete.` : reason };
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_INTERVAL_MS, deadline - Date.now())));
  }
}

export function registerEvaluateJS(server: ToolRegistrar, cm: ConnectionManager): void {
  server.tool(
    'evaluate_js',
    'Execute JavaScript in the React Native app (Hermes) via CDP Runtime.evaluate. Runs in the global scope: `globalThis` and `global` both work, `require` does not exist — use find_modules to locate Metro module IDs or get_app_state for Redux. Set await_promise to wait for a Promise result (settled in-app, polled).',
    {
      expression: z.string().describe('JavaScript expression (or statements; the last expression is the result)'),
      await_promise: z
        .boolean()
        .optional()
        .default(false)
        .describe('If the result is a Promise, wait for it to settle and return the resolved value'),
      timeout_ms: z
        .number()
        .min(100)
        .max(30000)
        .optional()
        .default(5000)
        .describe('How long to wait for a Promise when await_promise is set'),
      return_by_value: z
        .boolean()
        .optional()
        .default(true)
        .describe('If true, returns the result serialized by value (default). Set to false for large objects to get a preview instead.'),
    },
    async ({ expression, await_promise, timeout_ms, return_by_value }) => {
      if (!cm.connected) {
        return { ...text('Not connected to a React Native app — run health_check for the diagnosis.'), isError: true };
      }

      try {
        if (await_promise) {
          const settled = await evaluateAwaiting(cm.cdp, expression, timeout_ms);
          return settled.ok
            ? text(prettyJson(settled.value))
            : { ...text(`Evaluation error: ${settled.value}`), isError: true };
        }

        const response = await cm.cdp.send('Runtime.evaluate', {
          expression: withGlobalAlias(expression),
          returnByValue: return_by_value,
          generatePreview: !return_by_value,
        });

        const result = response.result as Record<string, unknown> | undefined;

        const exceptionDetails = response.exceptionDetails as Record<string, unknown> | undefined;
        if (exceptionDetails) {
          const exText = (exceptionDetails.text as string) ?? 'Unknown error';
          const exception = exceptionDetails.exception as Record<string, unknown> | undefined;
          const desc = (exception?.description as string) ?? '';
          return { ...text(`Evaluation error: ${exText}${desc ? `\n${desc}` : ''}`), isError: true };
        }

        if (!result) return { ...text('No result returned.'), isError: true };
        return text(formatResult(result));
      } catch (e) {
        const hint = e instanceof CDPRequestTimeoutError ? `. ${foregroundHint()}` : '';
        return { ...text(`Failed to evaluate: ${(e as Error).message}${hint}`), isError: true };
      }
    },
  );
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: redactText(message) }] };
}

function prettyJson(json: string): string {
  try {
    const parsed = JSON.parse(json);
    return typeof parsed === 'string' ? redactBody(parsed) : JSON.stringify(redact(parsed), null, 2);
  } catch {
    return json;
  }
}

function formatResult(result: Record<string, unknown>): string {
  const type = result.type as string;
  const subtype = result.subtype as string | undefined;
  const value = result.value;
  const description = result.description as string | undefined;
  const preview = result.preview as Record<string, unknown> | undefined;

  if (typeof result.unserializableValue === 'string') return result.unserializableValue;

  // Undefined
  if (type === 'undefined') return 'undefined';

  // Null
  if (subtype === 'null') return 'null';

  // Primitive types returned by value
  if (value !== undefined) {
    if (typeof value === 'string') return redactBody(value);
    try {
      return JSON.stringify(redact(value), null, 2);
    } catch {
      return String(value);
    }
  }

  // Object preview (when returnByValue is false)
  if (preview) {
    return formatPreview(preview);
  }

  // Fallback to description
  if (description) return description;

  return `[${type}${subtype ? `:${subtype}` : ''}]`;
}

function formatPreview(preview: Record<string, unknown>): string {
  const type = preview.type as string;
  const subtype = preview.subtype as string | undefined;
  const description = preview.description as string | undefined;
  const properties = preview.properties as Array<{
    name: string;
    type: string;
    value?: string;
  }> | undefined;
  const overflow = preview.overflow as boolean | undefined;

  if (!properties || properties.length === 0) {
    return description ?? `[${type}]`;
  }

  const isArray = subtype === 'array';
  const entries = properties.map((p) => {
    if (isArray) return p.value ?? `[${p.type}]`;
    return `${p.name}: ${redactAtPath(p.name, p.value) ?? `[${p.type}]`}`;
  });

  const suffix = overflow ? ', ...' : '';

  if (isArray) {
    return `[${entries.join(', ')}${suffix}]`;
  }
  return `{${entries.join(', ')}${suffix}}`;
}
