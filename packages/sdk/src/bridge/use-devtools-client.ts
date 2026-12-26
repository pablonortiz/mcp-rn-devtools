import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { installNetworkInterceptor } from '../interceptors/network-interceptor.js';
import { installConsoleInterceptor } from '../interceptors/console-interceptor.js';
import { installErrorInterceptor } from '../interceptors/error-interceptor.js';
import { WSClient } from './ws-client.js';

export function useDevtoolsClient(port: number, host?: string) {
  const client = useMemo(() => new WSClient(port, host), [port, host]);
  const connected = useSyncExternalStore(client.onConnectionChange, () => client.connected, () => false);

  useEffect(() => {
    const uninstallNetwork = installNetworkInterceptor(client);
    const uninstallConsole = installConsoleInterceptor(client);
    const uninstallErrors = installErrorInterceptor(client);
    client.connect();
    return () => {
      uninstallNetwork();
      uninstallConsole();
      uninstallErrors();
      client.disconnect();
    };
  }, [client]);

  return useMemo(() => ({ client, connected }), [client, connected]);
}
