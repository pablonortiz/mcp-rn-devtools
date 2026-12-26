import { SourceMapConsumer, type RawSourceMap } from 'source-map';
import { logger } from '../utils/logger.js';

export interface SourceLocation {
  source: string;
  line: number;
  column: number;
  name: string | null;
}

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 20_000;

interface Download {
  controller: AbortController;
  result: Promise<SourceMapConsumer | null>;
}

function originalPosition(consumer: SourceMapConsumer | null, line: number, column: number) {
  const position = consumer?.originalPositionFor({ line, column });
  if (!position?.source) return null;
  return { source: position.source, line: position.line ?? 0, column: position.column ?? 0, name: position.name };
}

export class SourceMapManager {
  private cache = new Map<string, { consumer: SourceMapConsumer; loadedAt: number }>();
  private downloads = new Map<string, Download>();

  constructor(private metroPort: number) {}

  setMetroPort(metroPort: number): void {
    if (metroPort === this.metroPort) return;
    this.metroPort = metroPort;
    this.invalidate();
  }

  /** A lazy bundle has independent coordinates, so its frames need its own map. */
  async resolveAtUrl(bundleUrl: string, line: number, column: number = 0): Promise<SourceLocation | null> {
    const url = this.mapUrlFor(bundleUrl);
    return url ? originalPosition(await this.getConsumer(url), line, column) : null;
  }

  async resolve(line: number, column: number = 0): Promise<SourceLocation | null> {
    return originalPosition(await this.getConsumer(), line, column);
  }

  async resolveMany(locations: Array<{ line: number; column?: number }>): Promise<Array<SourceLocation | null>> {
    const consumer = await this.getConsumer();
    return locations.map(({ line, column }) => originalPosition(consumer, line, column ?? 0));
  }

  async getProjectRoot(bundleUrl?: string): Promise<string | null> {
    const url = bundleUrl ? this.mapUrlFor(bundleUrl) : this.cache.keys().next().value;
    if (url === null) return null;
    const consumer = await this.getConsumer(url);
    if (!consumer) return null;
    // The concrete consumers expose sources, but the base type omits it.
    return commonSourceRoot((consumer as unknown as { sources?: string[] }).sources ?? []);
  }

  invalidate(): void {
    for (const { controller } of this.downloads.values()) controller.abort();
    this.downloads.clear();
    for (const { consumer } of this.cache.values()) consumer.destroy();
    this.cache.clear();
  }

  private getConsumer(url = ''): Promise<SourceMapConsumer | null> {
    const cached = this.cache.get(url);
    if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) return Promise.resolve(cached.consumer);
    const pending = this.downloads.get(url);
    if (pending) return pending.result;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const result = this.loadMap(url, controller.signal).finally(() => {
      clearTimeout(timeout);
      if (this.downloads.get(url)?.controller === controller) this.downloads.delete(url);
    });
    this.downloads.set(url, { controller, result });
    return result;
  }

  private async loadMap(url: string, signal: AbortSignal): Promise<SourceMapConsumer | null> {
    for (const candidate of url ? [url] : this.defaultUrls()) {
      if (signal.aborted) return null;
      try {
        const response = await fetch(candidate, { signal, redirect: 'error' });
        if (!response.ok || signal.aborted) continue;
        const map = JSON.parse(await response.text()) as RawSourceMap;
        if (!map.mappings || signal.aborted) continue;
        const consumer = await new SourceMapConsumer(map);
        if (signal.aborted) {
          consumer.destroy();
          return null;
        }
        this.cache.get(url)?.consumer.destroy();
        this.cache.set(url, { consumer, loadedAt: Date.now() });
        return consumer;
      } catch (error) {
        if (!signal.aborted) logger.debug('Source map unavailable', (error as Error).message);
      }
    }
    return null;
  }

  private defaultUrls(): string[] {
    const paths = [
      '/index.map?platform=ios&dev=true&minify=false',
      '/index.map?platform=android&dev=true&minify=false',
      '/index.map?dev=true',
    ];
    return ['localhost', '127.0.0.1'].flatMap((host) =>
      paths.map((path) => `http://${host}:${this.metroPort}${path}`));
  }

  private mapUrlFor(bundleUrl: string): string | null {
    try {
      // Hermes frames can use index.bundle//&platform=... in place of a query string.
      const url = new URL(bundleUrl.replace(/\.bundle\/\/&/, '.bundle?'));
      if (!['http:', 'https:'].includes(url.protocol) || !url.pathname.endsWith('.bundle')) return null;
      url.hostname = 'localhost';
      url.port = String(this.metroPort);
      url.username = url.password = url.hash = '';
      url.pathname = url.pathname.replace(/\.bundle$/, '.map');
      url.searchParams.set('sourcePaths', 'absolute');
      return url.toString();
    } catch {
      return null;
    }
  }
}

/** Longest directory prefix shared by the project's own sources (absolute Metro paths). */
export function commonSourceRoot(sources: string[]): string | null {
  const own = sources.filter(
    (source) => source.startsWith('/') && !source.includes('/node_modules/') && !source.includes('__prelude__'),
  );
  if (own.length === 0) return null;

  let prefix = own[0].split('/').slice(0, -1);
  for (const source of own.slice(1)) {
    const parts = source.split('/');
    let shared = 0;
    while (shared < prefix.length && shared < parts.length && prefix[shared] === parts[shared]) shared++;
    prefix = prefix.slice(0, shared);
    if (prefix.length <= 1) return null;
  }
  return prefix.join('/') || null;
}
