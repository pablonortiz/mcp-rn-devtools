import type { LogLevel } from '@mcp-rn-devtools/shared';
import type { WSClient } from '../bridge/ws-client.js';
import { uuid } from '../utils/uuid.js';

const METHODS: LogLevel[] = ['log', 'info', 'debug', 'warn', 'error'];
const MAX_OBJECT_CHARS = 2048;

function captureArgument(argument: unknown): { text: string; value: unknown } {
  try {
    const type = typeof argument;
    if (argument === null || type !== 'object') {
      const text = String(argument);
      const value = type === 'bigint' || type === 'symbol' || type === 'function' ? text : argument;
      return { text, value };
    }
    if (argument instanceof Error) {
      const text = (argument.stack || String(argument)).slice(0, MAX_OBJECT_CHARS);
      return { text, value: text };
    }
    const json = JSON.stringify(argument, null, 2);
    if (json && json.length <= MAX_OBJECT_CHARS) return { text: json, value: JSON.parse(json) };
    const text = json ? json.slice(0, MAX_OBJECT_CHARS) : '[Unserializable]';
    return { text, value: text };
  } catch {
    return { text: '[Unserializable]', value: '[Unserializable]' };
  }
}

function forwardLog(client: WSClient, level: LogLevel, args: unknown[]) {
  const messages: string[] = [];
  const values: unknown[] = [];
  for (const argument of args) {
    const { text, value } = captureArgument(argument);
    messages.push(text);
    values.push(value);
  }
  const message = messages.join(' ');
  const timestamp = Date.now();
  if (level === 'error') {
    client.send({
      type: 'error:report', timestamp, id: uuid(),
      payload: { error: { id: `sdk-err-${uuid()}`, timestamp, message, isFatal: false } },
    });
  }
  client.send({
    type: 'console:log', timestamp, id: uuid(),
    payload: { entry: { id: `sdk-log-${uuid()}`, timestamp, level, message, args: values } },
  });
}

export function installConsoleInterceptor(client: WSClient): () => void {
  const restore: Array<() => void> = [];
  let active: WSClient | null = client;
  for (const method of METHODS) {
    const original = console[method];
    if (typeof original !== 'function') continue;
    const intercepted = (...args: unknown[]) => {
      original.apply(console, args);
      if (active?.connected) forwardLog(active, method, args);
    };
    console[method] = intercepted;
    restore.push(() => {
      if (console[method] === intercepted) console[method] = original;
    });
  }

  return () => {
    active = null;
    for (const undo of restore) undo();
  };
}
