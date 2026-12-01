import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { FRAMEWORK, serverInstructions } from '@tracker/core';
import { bearer, hashKey } from '../keys.ts';
import { DynamoStore } from '../store/dynamo.ts';
import { VersionConflict, type Store } from '../store/store.ts';
import { TrackerService, UserError } from '../service.ts';
import { TOOLS } from './tools.ts';
import { ensureMigrated } from '../migrate.ts';

/**
 * MCP over Streamable HTTP, stateless: every POST carries one JSON-RPC message and gets a JSON
 * answer. No SSE stream and no session state, so it runs fine in Lambda behind API Gateway.
 */
const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = '2025-06-18';

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type Res = APIGatewayProxyStructuredResultV2;

const reply = (status: number, body?: unknown, headers: Record<string, string> = {}): Res => ({
  statusCode: status,
  headers: { 'content-type': 'application/json', ...headers },
  body: body === undefined ? '' : JSON.stringify(body),
});
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const err = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

let defaultStore: Store | undefined;

export function createHandler(getStore: () => Store) {
  return async (event: APIGatewayProxyEventV2): Promise<Res> => {
    const method = event.requestContext.http.method;
    if (method !== 'POST') return reply(405, err(null, -32000, 'Use POST. This server does not offer an SSE stream.'), { allow: 'POST' });

    const store = getStore();
    const key = bearer(event.headers);
    const found = key ? await store.findKeyByHash(hashKey(key)) : undefined;
    if (!found || found.revokedAt) {
      return reply(401, err(null, -32001, 'Missing or invalid key. Send "Authorization: Bearer <harness key>".'), { 'www-authenticate': 'Bearer' });
    }
    await ensureMigrated(store, found.trackerId);
    const now = new Date().toISOString();
    if (!found.lastSeen || Date.parse(now) - Date.parse(found.lastSeen) > 15 * 60_000) {
      await store.touchKey(found, now).catch(() => undefined);
    }

    let body: unknown;
    try {
      const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body ?? '';
      body = JSON.parse(raw);
    } catch {
      return reply(400, err(null, -32700, 'Parse error'));
    }

    // Changes are recorded as '<harness>:<person>', so the tracker shows whose key did what.
    const svc = new TrackerService(store, found.trackerId, found.user ? `${found.harnessId}:${found.user}` : found.harnessId);
    const handleOne = async (msg: Rpc): Promise<unknown | undefined> => {
      if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return msg?.id === undefined ? undefined : err(msg.id, -32600, 'Invalid request');
      if (msg.id === undefined) return undefined; // notification, e.g. notifications/initialized
      switch (msg.method) {
        case 'initialize': {
          const asked = msg.params?.protocolVersion as string | undefined;
          const v = await svc.view();
          return ok(msg.id, {
            protocolVersion: asked && SUPPORTED_VERSIONS.includes(asked) ? asked : LATEST,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'tracker', title: v.tracker.name, version: FRAMEWORK.version },
            instructions: serverInstructions(v.tracker.name),
          });
        }
        case 'ping': return ok(msg.id, {});
        case 'tools/list':
          return ok(msg.id, {
            tools: TOOLS.map((t) => ({
              name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
              annotations: { readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, openWorldHint: false },
            })),
          });
        case 'tools/call': {
          const name = msg.params?.name as string;
          const tool = TOOLS.find((t) => t.name === name);
          if (!tool) return err(msg.id, -32602, `Unknown tool ${name}`);
          try {
            const text = await tool.run(svc, (msg.params?.arguments as Record<string, unknown>) ?? {});
            return ok(msg.id, { content: [{ type: 'text', text }] });
          } catch (e) {
            if (e instanceof UserError || e instanceof VersionConflict) return ok(msg.id, { content: [{ type: 'text', text: e.message }], isError: true });
            console.error(e);
            return ok(msg.id, { content: [{ type: 'text', text: 'Something went wrong in the tracker. Try again, or tell the owner.' }], isError: true });
          }
        }
        default: return err(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    };

    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handleOne(m as Rpc)))).filter((x) => x !== undefined);
      return out.length ? reply(200, out) : reply(202);
    }
    const out = await handleOne(body as Rpc);
    return out === undefined ? reply(202) : reply(200, out);
  };
}

export const handler = createHandler(() => (defaultStore ??= DynamoStore.fromEnv()));
