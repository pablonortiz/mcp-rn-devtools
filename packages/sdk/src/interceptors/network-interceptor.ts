import type { NetworkRequest } from '@mcp-rn-devtools/shared';
import type { WSClient } from '../bridge/ws-client.js';
import { uuid } from '../utils/uuid.js';

type Capture = Omit<NetworkRequest, 'source'>;

function readHeaders(xhr: XMLHttpRequest) {
  const headers: Record<string, string> = {};
  try {
    for (const line of (xhr.getAllResponseHeaders() ?? '').split(/\r?\n/)) {
      const separator = line.indexOf(':');
      if (separator > 0) headers[line.slice(0, separator)] = line.slice(separator + 1).trim();
    }
  } catch { /* response headers may be unavailable */ }
  return headers;
}

function readBody(xhr: XMLHttpRequest) {
  try {
    if (xhr.responseType === '' || xhr.responseType === 'text') return xhr.responseText?.slice(0, 4096) ?? null;
  } catch { /* aborted request */ }
  return null;
}

function captureResponse(xhr: XMLHttpRequest, request: Capture, error?: string): Capture {
  const endTime = Date.now();
  return {
    ...request, error, endTime,
    status: error ? null : xhr.status,
    duration: endTime - request.startTime,
    responseHeaders: readHeaders(xhr),
    responseBody: readBody(xhr),
  };
}

function watchResponse(xhr: XMLHttpRequest, respond: (error?: string) => void) {
  let failure: string | undefined;
  let finished = false;
  const failed = () => { failure = 'Network error'; };
  const timedOut = () => { failure = 'Timeout'; };
  const aborted = () => { failure = 'Aborted'; };
  const finish = () => {
    if (finished) return;
    finished = true;
    xhr.removeEventListener('loadend', finish);
    xhr.removeEventListener('error', failed);
    xhr.removeEventListener('timeout', timedOut);
    xhr.removeEventListener('abort', aborted);
    respond(failure);
  };
  xhr.addEventListener('loadend', finish);
  xhr.addEventListener('error', failed);
  xhr.addEventListener('timeout', timedOut);
  xhr.addEventListener('abort', aborted);
  return () => { failed(); finish(); };
}

export function installNetworkInterceptor(client: WSClient): () => void {
  if (typeof XMLHttpRequest !== 'function') return () => {};
  const prototype = XMLHttpRequest.prototype;
  const { open, send, setRequestHeader } = prototype;
  const requests = new WeakMap<XMLHttpRequest, Capture>();
  let active: WSClient | null = client;

  const trackedOpen = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
    if (active) {
      requests.set(this, {
        id: `sdk-net-${uuid()}`, method, url: String(url), status: null, requestHeaders: {}, startTime: Date.now(),
      });
    }
    return open.call(this, method, url, ...rest);
  } as typeof open;

  function trackedHeader(this: XMLHttpRequest, name: string, value: string) {
    const request = requests.get(this);
    if (active && request?.requestHeaders) request.requestHeaders[name] = value;
    return setRequestHeader.call(this, name, value);
  }

  const trackedSend = function (this: XMLHttpRequest, body?: XMLHttpRequestBodyInit | null) {
    const request = requests.get(this);
    if (!active || !request) return send.call(this, body);
    requests.delete(this);
    request.requestBody = typeof body === 'string' ? body.slice(0, 4096) : null;
    active.send({ type: 'network:request', payload: { request }, timestamp: Date.now(), id: uuid() });

    const fail = watchResponse(this, (error) => {
      active?.send({
        type: 'network:response', payload: { request: captureResponse(this, request, error) },
        timestamp: Date.now(), id: uuid(),
      });
    });
    try {
      return send.call(this, body);
    } catch (error) {
      fail();
      throw error;
    }
  } as typeof send;

  prototype.open = trackedOpen;
  prototype.setRequestHeader = trackedHeader;
  prototype.send = trackedSend;
  return () => {
    // CDP may have wrapped these methods after the SDK mounted.
    active = null;
    if (prototype.open === trackedOpen) prototype.open = open;
    if (prototype.setRequestHeader === trackedHeader) prototype.setRequestHeader = setRequestHeader;
    if (prototype.send === trackedSend) prototype.send = send;
  };
}
