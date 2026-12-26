import { vi } from 'vitest';

export class FakeSocket {
  static sockets: FakeSocket[] = [];
  send = vi.fn();
  close = vi.fn();
  onopen = () => {};
  onclose = () => {};
  onmessage = (_event: { data: string }) => {};
  constructor() { FakeSocket.sockets.push(this); }
}
