import { z } from 'zod';
import type { ToolRegistrar } from './registrar.js';
import type { ConnectionManager } from '../managers/connection-manager.js';
import { evaluateByValue } from '../cdp/evaluate.js';
import { redactText } from '../utils/redact.js';

function moduleQuery(search: string, offset: number, limit: number, includeExports: boolean): string {
  return `(function() {
    var metro = globalThis.__r;
    if (!metro || typeof metro.getModules !== 'function') return null;
    var modules = metro.getModules();
    if (!modules || typeof modules.forEach !== 'function') return null;
    var needle = ${JSON.stringify(search.toLowerCase())};
    var total = 0, lines = [];
    modules.forEach(function(record, id) {
      var name = record && record.verboseName;
      if (typeof name !== 'string' || name.toLowerCase().indexOf(needle) === -1) return;
      if (total++ < ${offset} || lines.length >= ${limit}) return;
      var line = String(id) + ' ' + name;
      if (!record.isInitialized) line += ' (uninitialized)';
      else if (${includeExports}) {
        try {
          var exported = record.publicModule && record.publicModule.exports;
          var keys = exported && (typeof exported === 'object' || typeof exported === 'function')
            ? Object.keys(exported) : [];
          line += ' — ' + (keys.slice(0, 30).join(', ') || typeof exported);
          if (keys.length > 30) line += ' … +' + (keys.length - 30);
        } catch (error) { line += ' (exports unavailable)'; }
      }
      lines.push(line);
    });
    return JSON.stringify({ total: total, lines: lines });
  })()`;
}

export function registerFindModules(server: ToolRegistrar, manager: ConnectionManager): void {
  server.tool(
    'find_modules',
    'Search Metro development module names for IDs and paths before evaluate_js. Never loads a module or reads individual export values.',
    {
      search: z.string().trim().min(1).describe('Case-insensitive substring of the module path'),
      include_exports: z.boolean().default(false).describe('List up to 30 enumerable export names per initialized module'),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().nonnegative().default(0),
    },
    { readOnlyHint: true },
    async ({ search, offset, limit, include_exports }) => {
      if (!manager.connected) return text('CDP disconnected. Run health_check.');
      const raw = await evaluateByValue(manager.cdp, moduleQuery(search, offset, limit, include_exports));
      if (typeof raw !== 'string') return text('Metro registry unavailable. Use a development bundle with __r.getModules().');
      const { total, lines }: { total: number; lines: string[] } = JSON.parse(raw);
      if (!total) return text('No modules matched. Try a shorter path or check that Metro includes verbose names.');
      if (!lines.length) return text(`Offset outside ${total} matches. Retry with offset=0.`);
      const end = offset + lines.length;
      const next = end < total ? ` (next offset=${end})` : '';
      return text(`Modules ${offset + 1}–${end} of ${total}${next}\n${lines.join('\n')}`);
    },
  );
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: redactText(message) }] };
}
