import { setupClient } from './helpers/mcp.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SourceMapManager } from '../src/managers/sourcemap-manager.js';

// Minimal valid source map for testing
const MOCK_SOURCEMAP = JSON.stringify({
  version: 3,
  file: 'index.bundle',
  sources: ['src/App.tsx', 'src/hooks/useData.ts'],
  sourcesContent: [null, null],
  // This mapping maps line 1 col 0 → src/App.tsx line 1 col 0
  // and line 2 col 0 → src/hooks/useData.ts line 10 col 4
  mappings: 'AAAA;ACSK',
});

describe('SourceMapManager', () => {
  let manager: SourceMapManager;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    manager = new SourceMapManager(8081);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    manager.invalidate();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should fetch and parse source map from Metro', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () => MOCK_SOURCEMAP,
    });

    const location = await manager.resolve(1, 0);
    expect(location).not.toBeNull();
    expect(location!.source).toBe('src/App.tsx');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('should cache the source map', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => MOCK_SOURCEMAP,
    });

    await manager.resolve(1, 0);
    await manager.resolve(1, 0);

    // Should only fetch once due to caching
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should return null when Metro is not reachable', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));

    const location = await manager.resolve(1, 0);
    expect(location).toBeNull();
  });

  it('should try multiple hosts and paths', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));

    await manager.resolve(1, 0);

    // Should have tried multiple combinations
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it('should resolve line 2 to the second source file', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () => MOCK_SOURCEMAP,
    });

    const location = await manager.resolve(2, 0);
    expect(location).not.toBeNull();
    expect(location!.source).toBe('src/hooks/useData.ts');
  });

  it('should invalidate cache', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => MOCK_SOURCEMAP,
    });

    await manager.resolve(1, 0);
    manager.invalidate();
    await manager.resolve(1, 0);

    // Should fetch twice because cache was invalidated
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('should resolve multiple locations at once', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () => MOCK_SOURCEMAP,
    });

    const results = await manager.resolveMany([
      { line: 1, column: 0 },
      { line: 2, column: 0 },
    ]);

    expect(results).toHaveLength(2);
    expect(results[0]?.source).toBe('src/App.tsx');
    expect(results[1]?.source).toBe('src/hooks/useData.ts');
  });

  it('discards a late source map when switching Metro ports', async () => {
    let complete!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve; }));
    const previous = manager.resolve(1);
    manager.setMetroPort(8082);
    complete(new Response(MOCK_SOURCEMAP));
    expect(await previous).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response(MOCK_SOURCEMAP.replace('App.tsx', 'Second.tsx')));
    expect((await manager.resolve(1))?.source).toBe('src/Second.tsx');
    expect(fetchMock.mock.calls[1][0]).toContain(':8082/');
  });

  it('shares in-flight lazy bundle downloads and resolves Hermes frame URLs against local Metro', async () => {
    const bundle = 'http://10.0.2.2:9000/cart.bundle//&platform=android&sourcePaths=url-server';
    fetchMock.mockImplementation(async () => new Response(MOCK_SOURCEMAP));
    const [first, second] = await Promise.all([manager.resolveAtUrl(bundle, 1), manager.resolveAtUrl(bundle, 2)]);
    expect(first?.source).toBe('src/App.tsx');
    expect(second?.source).toBe('src/hooks/useData.ts');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8081/cart.map?platform=android&sourcePaths=absolute');
  });

  it('avoids using the main map for a missing lazy bundle', async () => {
    fetchMock.mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(new Response(MOCK_SOURCEMAP));
    expect(await manager.resolveAtUrl('http://localhost:8081/cart.bundle', 1)).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

it('uses the requested bundle URL and validates coordinates in the MCP tool', async () => {
  const { call, manager } = await setupClient();
  const bundle = 'http://localhost:8081/cart.bundle?platform=android';
  const resolve = vi.spyOn(manager.sourcemapManager, 'resolveAtUrl').mockResolvedValue({
    source: 'src/Cart.tsx', line: 12, column: 9, name: 'cart',
  });
  vi.spyOn(manager.sourcemapManager, 'resolve').mockResolvedValue(null);
  const result = await call('resolve_source_location', { line: 2, column: 4, bundle_url: bundle });
  expect(result.text).toContain('src/Cart.tsx');
  expect(resolve).toHaveBeenCalledWith(bundle, 2, 4);
  expect((await call('resolve_source_location', { line: 0 })).error).toBe(true);
  expect((await call('resolve_source_location', { line: 1, column: -1 })).error).toBe(true);
  expect((await call('resolve_source_location', { line: 1, bundle_url: 'file:///app.bundle' })).error).toBe(true);
});
