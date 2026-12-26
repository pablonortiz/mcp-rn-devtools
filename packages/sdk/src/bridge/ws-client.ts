import { SDK_WS_PORT } from '@mcp-rn-devtools/shared';
import type { SDKMessage } from '@mcp-rn-devtools/shared';
import { uuid } from '../utils/uuid.js';
import { getAppId, getDefaultHost } from '../utils/platform.js';
import { SDK_VERSION } from '../version.js';

type MessageHandler = (msg: SDKMessage) => void;

export class WSClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private handlers: MessageHandler[] = [];
  private connectionListeners = new Set<() => void>();
  private host: string;
  private port: number;
  private _connected = false;

  constructor(port: number = SDK_WS_PORT, host?: string) {
    this.port = port;
    this.host = host ?? getDefaultHost();
  }

  get connected(): boolean {
    return this._connected;
  }

  onConnectionChange = (listener: () => void) => {
    this.connectionListeners.add(listener);
    return () => { this.connectionListeners.delete(listener); };
  };

  private notifyConnectionChange() {
    for (const listener of this.connectionListeners) listener();
  }

  connect(): void {
    if (this.ws) return;
    this.stopReconnect();
    this.doConnect();
  }

  private doConnect(): void {
    try {
      const ws = new WebSocket(`ws://${this.host}:${this.port}`);

      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this._connected = true;
        this.stopReconnect();

        this.send({
          type: 'handshake',
          payload: {
            sdkVersion: SDK_VERSION,
            appName: getAppId() ?? undefined,
          },
          timestamp: Date.now(),
          id: uuid(),
        });
        this.notifyConnectionChange();
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        try {
          const msg: SDKMessage = JSON.parse(
            typeof event.data === 'string' ? event.data : '',
          );

          if (msg.type === 'ping') {
            this.send({
              type: 'pong',
              payload: {},
              timestamp: Date.now(),
              id: uuid(),
            });
            return;
          }

          for (const handler of this.handlers) {
            handler(msg);
          }
        } catch {
          // ignore parse errors
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this._connected = false;
        this.ws = null;
        this.scheduleReconnect();
        this.notifyConnectionChange();
      };

      ws.onerror = () => {
        // onclose will fire after this
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  send(msg: SDKMessage): void {
    if (this.ws && this._connected) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // connection lost
      }
    }
  }

  onMessage(handler: MessageHandler): () => void {
    this.handlers.push(handler);
    return () => {
      const idx = this.handlers.indexOf(handler);
      if (idx !== -1) this.handlers.splice(idx, 1);
    };
  }

  disconnect(): void {
    this.stopReconnect();
    const socket = this.ws;
    this.ws = null;
    this._connected = false;
    socket?.close();
    this.notifyConnectionChange();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.doConnect();
    }, 2000);
  }

  private stopReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
