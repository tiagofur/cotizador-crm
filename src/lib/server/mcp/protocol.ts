/* Stateless JSON-RPC 2.0 handler for Streamable HTTP MCP endpoint (#63). */
import { executeMcpTool, listMcpTools, type McpToolContext } from '@/lib/server/mcp/tools';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export async function handleMcpRpc(
  body: JsonRpcRequest,
  ctx: McpToolContext
): Promise<JsonRpcResponse | null> {
  const id = body.id ?? null;
  const method = body.method ?? '';

  // Notifications have no id and do not expect a JSON-RPC response body
  if (method.startsWith('notifications/')) {
    return null;
  }

  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'nahu-cocinas-mcp',
            version: '1.0.0',
          },
        },
      };

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: listMcpTools() },
      };

    case 'tools/call': {
      const name = typeof body.params?.name === 'string' ? body.params.name : '';
      const args =
        body.params?.arguments && typeof body.params.arguments === 'object'
          ? (body.params.arguments as Record<string, unknown>)
          : {};
      if (!name) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Falta params.name en tools/call' },
        };
      }
      const res = await executeMcpTool(name, args, ctx);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: res.text }],
          isError: res.isError,
        },
      };
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Método no soportado: ${method}` },
      };
  }
}
