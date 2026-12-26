import { expect, it, vi } from 'vitest';
import { serializeProps } from '../src/qa/safe-props.js';

it('masks sensitive props before the QA report leaves the device', () => {
  const props = {
    secureTextEntry: true,
    value: 'private-value',
    defaultValue: 'private-default',
    text: 'private-text',
    accessibilityLabel: 'Sign in',
    sessionToken: 'private-token',
    config: { headers: { Authorization: 'private-header' }, color: 'red' },
    fields: [{ secureTextEntry: true, value: 'private-nested' }],
  };
  const captured = serializeProps(props);
  expect(JSON.stringify(captured)).not.toContain('private-');
  expect(captured).toMatchObject({ value: '[REDACTED]', accessibilityLabel: 'Sign in', config: { color: 'red' } });
});

it('does not read props through getters, including omitted fields', () => {
  const getter = vi.fn(() => { throw new Error('do not read'); });
  const props = Object.defineProperties({ name: 'Cart' }, {
    children: { enumerable: true, get: getter },
    computed: { enumerable: true, get: getter },
  });
  expect(serializeProps(props)).toEqual({ name: 'Cart' });
  expect(getter).not.toHaveBeenCalled();
});

it('keeps plain values and bounds arrays, long text, functions and React elements', () => {
  const props = serializeProps({
    value: 'visible', enabled: false, count: 0, input: 'x'.repeat(400), rows: Array.from({ length: 30 }, () => 1),
    title: { $$typeof: Symbol.for('react.element') }, onPress: () => {}, children: 'ignored',
  });
  expect(props).toMatchObject({ value: 'visible', count: 0, enabled: false, title: '[ReactElement]', onPress: '[Function]' });
  expect(props).not.toHaveProperty('children');
  expect(props.input).toHaveLength(201);
  expect(props.rows).toHaveLength(20);
});
