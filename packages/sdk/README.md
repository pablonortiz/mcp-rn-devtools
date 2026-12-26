# mcp-rn-devtools-sdk

**Optional enhancer** for [mcp-rn-devtools](https://www.npmjs.com/package/mcp-rn-devtools).

> **You probably don't need this package.** The MCP server works zero-config: it discovers Redux stores, reads AsyncStorage, records dispatched actions, and inspects React Navigation by injecting a runtime agent over CDP — with no changes to your app. Install this SDK only for what the agent can't reach:

- **QA capture overlay** — select and annotate a view for a compatible extension such as [tapfix](https://www.npmjs.com/package/tapfix)
- **Zustand / custom stores** — stores living in closures aren't discoverable from outside
- **MMKV** — pass your instance for key/value reading
- **Per-component render profiling** — `<RNDevtoolsProfiler>` wrapper
- **Navigation timing** — elapsed time between route changes, including time on the previous screen
- **A second capture channel** for logs/errors/network that survives CDP drops

## Installation

```bash
npm install mcp-rn-devtools-sdk --save-dev
```

## Usage

```tsx
import { RNDevtoolsProvider } from 'mcp-rn-devtools-sdk';

// Wrap your app
<RNDevtoolsProvider>
  <App />
</RNDevtoolsProvider>
```

### QA capture overlay

```tsx
<RNDevtoolsProvider qaOverlay>
  <App />
</RNDevtoolsProvider>
```

A draggable **QA** button appears in development. Tap it, select a view, adjust the selected level in the hierarchy and add a note. The overlay sends the report over the SDK channel. Queueing, screenshots and `qa_*` tools require an extension that handles these messages, such as tapfix.

The SDK masks values under sensitive prop names and the text of `secureTextEntry` fields before sending the report. Review your note and any screenshots independently. Server-side redaction settings do not affect this step.

### With Zustand / custom stores

```tsx
const useAuthStore = create((set) => ({ /* ... */ }));

<RNDevtoolsProvider stateManagers={{ auth: useAuthStore }}>
  <App />
</RNDevtoolsProvider>
```

The SDK serializes snapshots only on request. Use `get_app_state({"name":"auth","paths":["user.id","isLoggedIn"]})` to read multiple fields together.

### With MMKV

Pass the same storage instance your app uses. It must expose `getAllKeys()` and `getString(key)`.

```tsx
import { storage } from './storage';

<RNDevtoolsProvider mmkv={storage}>
  <App />
</RNDevtoolsProvider>
```

### With React Navigation (richer channel)

```tsx
import { RNDevtoolsProvider } from 'mcp-rn-devtools-sdk';
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';

export default function Root() {
  const navigationRef = useNavigationContainerRef();

  return (
    <RNDevtoolsProvider navigationRef={navigationRef}>
      <NavigationContainer ref={navigationRef}>
        <App />
      </NavigationContainer>
    </RNDevtoolsProvider>
  );
}
```

Use matching SDK and server builds to correlate navigation replies with individual requests during rapid transitions. The server also accepts legacy replies without request IDs.

### Connection and render profiling

The provider reads the dev machine host from the bundle URL (`SourceCode.scriptURL`). Override it with `host` if needed. Its `port` must match the server's `SDK_PORT` (default 8098). For two devices running the same app, use different ports for each pair.

The provider profiles the root and keeps the app mounted when the socket reconnects. To inspect a subtree, import `RNDevtoolsProfiler` and wrap it inside the provider.

```tsx
<RNDevtoolsProvider>
  <RNDevtoolsProfiler id="Cart">
    <Cart />
  </RNDevtoolsProfiler>
</RNDevtoolsProvider>
```

## Production Safety

When `__DEV__` is false, the provider renders only its children. It does not connect or install interceptors.

## License

MIT
