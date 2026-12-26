import { StyleSheet } from 'react-native';
import { isSensitiveKey, REDACTED } from '@mcp-rn-devtools/shared';

const MAX_STRING_LENGTH = 200;
const MAX_DEPTH = 2;
const MAX_KEYS = 40;

export function serializeProps(props: Record<string, unknown> | undefined): Record<string, unknown> {
  return props ? serializeObject(props, 0) : {};
}

const SECURE_TEXT_FIELDS = new Set(['value', 'defaultValue', 'text']);

function serializeObject(props: object, depth: number) {
  const output: Record<string, unknown> = Object.create(null);
  const secure = Object.getOwnPropertyDescriptor(props, 'secureTextEntry')?.value === true;
  let count = 0;
  for (const key of Object.keys(props)) {
    if (key === 'children') continue;
    if (count >= MAX_KEYS) {
      output['…'] = '[more props omitted]';
      break;
    }
    const field = Object.getOwnPropertyDescriptor(props, key);
    if (!field || !('value' in field)) continue;
    output[key] = isSensitiveKey(key) || (secure && SECURE_TEXT_FIELDS.has(key))
      ? REDACTED : serializeValue(field.value, depth);
    count++;
  }
  return output;
}

export function flattenStyle(style: unknown): Record<string, unknown> | null {
  if (style === null || style === undefined) return null;
  try {
    const flat = StyleSheet.flatten(style as never);
    if (!flat || typeof flat !== 'object') return null;
    return serializeValue(flat, 0) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function serializeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value;

  const type = typeof value;
  if (type === 'string') {
    const str = value as string;
    return str.length > MAX_STRING_LENGTH ? `${str.slice(0, MAX_STRING_LENGTH)}…` : str;
  }
  if (type === 'number' || type === 'boolean') return value;
  if (type === 'function') return '[Function]';
  if (type !== 'object') return String(value);

  if (isReactElement(value)) return '[ReactElement]';
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]';

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => serializeValue(item, depth + 1));
  }

  return serializeObject(value as object, depth + 1);
}

function isReactElement(value: unknown): boolean {
  return typeof value === 'object' && value !== null && '$$typeof' in value;
}
