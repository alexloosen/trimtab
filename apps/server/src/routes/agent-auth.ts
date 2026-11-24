import { AuthenticationError, type Agent } from '@trimtab/core';
import type { FastifyRequest } from 'fastify';
import type { AgentService } from '../services/index.ts';

const BEARER = /^Bearer\s+(\S+)$/i;

/** The agent behind a request authenticated with requireAgent; set by its hook. */
const authenticatedAgents = new WeakMap<FastifyRequest, Agent>();

/**
 * onRequest hook for routes only agents may call. The agent's identity comes from its bearer token,
 * never from the request body.
 */
export function requireAgent(agents: AgentService) {
  return async (request: FastifyRequest) => {
    const match = BEARER.exec(request.headers.authorization ?? '');
    if (!match) throw new AuthenticationError('Agent token missing: send "Authorization: Bearer <token>"');
    authenticatedAgents.set(request, await agents.authenticate(match[1]!));
  };
}

/** The authenticated agent; only valid inside a route guarded by requireAgent. */
export function agentOf(request: FastifyRequest): Agent {
  const agent = authenticatedAgents.get(request);
  if (!agent) throw new Error('agentOf() called on a route without requireAgent');
  return agent;
}
