import React, { useEffect, useRef, type ReactNode } from 'react';
import { View } from 'react-native';
import { isDev } from './utils/dev-guard.js';
import { useDevtoolsClient } from './bridge/use-devtools-client.js';
import { connectNavigation } from './connectors/navigation-connector.js';
import { RNDevtoolsProfiler } from './connectors/profiler-connector.js';
import { connectStateManager, type StateStore } from './connectors/state-connector.js';
import { connectAsyncStorage, connectMMKV, type AsyncStorageLike, type MMKVLike } from './connectors/storage-connector.js';
import type { DevtoolsMiddleware } from './connectors/redux-middleware.js';
import { DevtoolsContext } from './context.js';
import { QAOverlay } from './qa/QAOverlay.js';
import { SDK_WS_PORT } from '@mcp-rn-devtools/shared';

interface NavigationContainerRef {
  getRootState: () => any;
  getCurrentRoute: () => { name: string; key: string; params?: Record<string, unknown> } | undefined;
  addListener: (event: string, callback: (...args: any[]) => void) => () => void;
}

export interface RNDevtoolsProviderProps {
  children: ReactNode;
  navigationRef?: React.RefObject<NavigationContainerRef | null>;
  /** WebSocket port on the dev machine. Default: 8098 */
  port?: number;
  /** Override the dev machine host. Auto-detected: `localhost` on iOS, `10.0.2.2` on Android emulator. */
  host?: string;
  /** Redux/Zustand stores for state inspection. Keys are store names. */
  stateManagers?: Record<string, StateStore>;
  /** AsyncStorage instance for storage reading */
  asyncStorage?: AsyncStorageLike;
  /** MMKV instance for storage reading */
  mmkv?: MMKVLike;
  /** Redux devtools middlewares to auto-connect. Created via createDevtoolsMiddleware(). */
  reduxMiddlewares?: DevtoolsMiddleware[];
  /** Mounts the QA capture overlay: a floating button to select elements and report issues. */
  qaOverlay?: boolean;
}

function DevtoolsProviderInner({
  children,
  navigationRef,
  port = SDK_WS_PORT,
  host,
  stateManagers,
  asyncStorage,
  mmkv,
  reduxMiddlewares,
  qaOverlay,
}: RNDevtoolsProviderProps) {
  const inspectedViewRef = useRef<View | null>(null);
  const context = useDevtoolsClient(port, host);
  const { client, connected } = context;

  useEffect(() => {
    if (!navigationRef || !connected) return;

    let disconnect: (() => void) | undefined;
    const tryConnect = () => {
      if (!navigationRef.current) return false;
      disconnect = connectNavigation(navigationRef.current, client);
      return true;
    };

    if (!tryConnect()) {
      const retry = setInterval(() => {
        if (tryConnect()) clearInterval(retry);
      }, 1000);
      return () => {
        clearInterval(retry);
        disconnect?.();
      };
    }
    return () => disconnect?.();
  }, [client, navigationRef, connected]);

  useEffect(() => {
    if (!stateManagers) return;
    const disconnectors = Object.entries(stateManagers).map(([name, store]) => connectStateManager(store, client, name));
    return () => disconnectors.forEach((disconnect) => disconnect());
  }, [client, stateManagers]);

  useEffect(() => {
    if (asyncStorage) return connectAsyncStorage(asyncStorage, client);
  }, [client, asyncStorage]);

  useEffect(() => {
    if (mmkv) return connectMMKV(mmkv, client);
  }, [client, mmkv]);

  useEffect(() => {
    if (!connected || !reduxMiddlewares?.length) return;
    for (const middleware of reduxMiddlewares) middleware._attachClient(client);
    return () => {
      for (const middleware of reduxMiddlewares) middleware._detachClient();
    };
  }, [client, connected, reduxMiddlewares]);

  const wrappedChildren = (
    <RNDevtoolsProfiler id="Root" client={client}>{children}</RNDevtoolsProfiler>
  );

  if (!qaOverlay) {
    return (
      <DevtoolsContext.Provider value={context}>
        {wrappedChildren}
      </DevtoolsContext.Provider>
    );
  }

  // The wrapper View scopes hit-testing to the app's subtree (the renderer
  // needs a real host instance) and keeps the overlay out of its own hit-tests.
  return (
    <DevtoolsContext.Provider value={context}>
      <View ref={inspectedViewRef} style={{ flex: 1 }} collapsable={false}>
        {wrappedChildren}
      </View>
      <QAOverlay inspectedViewRef={inspectedViewRef} />
    </DevtoolsContext.Provider>
  );
}

export function RNDevtoolsProvider(props: RNDevtoolsProviderProps) {
  if (!isDev()) {
    return <>{props.children}</>;
  }

  return <DevtoolsProviderInner {...props} />;
}
