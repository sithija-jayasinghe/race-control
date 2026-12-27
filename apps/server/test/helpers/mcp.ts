import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

export type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string } };
export type ToolResult = { content: { text: string }[]; isError?: boolean };

const CURRENT = '2026-07-28';
export const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

/** One MCP message the way current clients send it: every request carries its version and client. */
export function mcpCurrent(app: FastifyInstance, token: string, method: string, params: Record<string, unknown> = {}, client = 'test') {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': CURRENT,
    'io.modelcontextprotocol/clientInfo': { name: client, version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  return app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      ...MCP_HEADERS,
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': CURRENT,
      'mcp-method': method,
      ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
    },
    payload: { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } },
  });
}

/** One message the way clients from 2025 send it, after `initialize`. */
export function mcpOlder(app: FastifyInstance, token: string, method: string, params: Record<string, unknown> = {}, userAgent = 'test') {
  return app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { ...MCP_HEADERS, authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-06-18', 'user-agent': userAgent },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
}

/** The JSON-RPC message in a reply, which older clients may get as a one-event stream. */
export function mcpMessage(response: LightMyRequestResponse): Rpc {
  const isStream = String(response.headers['content-type']).startsWith('text/event-stream');
  return JSON.parse(isStream ? /^data: (.*)$/m.exec(response.body)![1]! : response.body) as Rpc;
}

/** Calls a tool and returns what the agent reads. */
export async function callTool(app: FastifyInstance, token: string, name: string, args: Record<string, unknown>, client?: string) {
  const { result } = mcpMessage(await mcpCurrent(app, token, 'tools/call', { name, arguments: args }, client));
  const { content, isError } = result as unknown as ToolResult;
  return { text: content[0]!.text, isError: isError ?? false };
}
