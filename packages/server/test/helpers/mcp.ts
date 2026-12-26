import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { onTestFinished } from 'vitest';
import { createStackFactory } from './stack.js';
import { startFakeMetro, startFakeHermes, fuseboxTarget, type FakeHermesOptions } from './fake-rn.js';

export async function setupClient(options: FakeHermesOptions = {}) {
  const factory = createStackFactory();
  const hermes = await startFakeHermes(options);
  const metro = await startFakeMetro([fuseboxTarget('main', hermes.url)]);
  const stack = await factory.make({ metroPort: metro.port, sdkPort: 0 });
  const client = new Client({ name: 'tests', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  onTestFinished(async () => {
    await client.close();
    factory.cleanup();
    await metro.close();
    await hermes.close();
  });
  await stack.mcpServer.connect(remote);
  await client.connect(local);
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const [entry] = result.content as Array<{ text: string }>;
    return { text: entry.text, error: !!result.isError };
  }
  return { call, metro, hermes, manager: stack.connectionManager, stack };
}
