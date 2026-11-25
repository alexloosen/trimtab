import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { createMcpServer, type McpOptions } from '../mcp/mcp-server.ts';
import type { Services } from '../services/index.ts';
import { agentCallerOf, identifyCaller, requireAgent } from './auth.ts';

export interface McpRoutesOptions {
  services: Services;
  mcp: McpOptions;
}

/**
 * POST /mcp: Streamable HTTP in stateless mode. Every request authenticates the agent's token again
 * and gets its own server and transport, so pausing an agent or rotating its token takes effect at
 * once, and nothing has to be kept between requests.
 */
export const mcpRoutes: FastifyPluginAsync<McpRoutesOptions> = async (app, { services, mcp }) => {
  app.addHook('onRequest', identifyCaller(services));

  app.post('/mcp', { onRequest: requireAgent() }, async (request, reply) => {
    const { agent, run } = agentCallerOf(request);
    const server = createMcpServer(services, await services.policy.current(), agent, run, mcp);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  // Stateless mode has no server-initiated stream (GET) and no session to end (DELETE).
  const notAllowed = async (_request: FastifyRequest, reply: FastifyReply) => reply.code(405).header('allow', 'POST').send({ error: 'Use POST' });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
};
