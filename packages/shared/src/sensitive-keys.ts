const SENSITIVE_KEY =
  /token|password|passwd|pwd|secret|authorization|bearer|credential|api[-_]?key|access[-_]?key|private[-_]?key|session|cookie|jwt|refresh/i;
const EXACT_SENSITIVE = new Set(['auth']);

export const REDACTED = '[REDACTED]';

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || EXACT_SENSITIVE.has(key.toLowerCase());
}
