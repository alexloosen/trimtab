import {
  actorOf,
  AuthenticationError,
  hasRole,
  PermissionError,
  type Actor,
  type Agent,
  type AgentRun,
  type Role,
  type User,
} from '@trimtab/core';
import type { FastifyRequest } from 'fastify';
import type { Services } from '../services/index.ts';

/**
 * Who is calling: an agent with its bearer token, or a human with a session cookie.
 * Every route declares which callers it accepts with one of the guards below.
 */
export type Caller = { kind: 'agent'; agent: Agent; run: AgentRun | null } | { kind: 'human'; user: User; sessionToken: string };

export const SESSION_COOKIE = 'trimtab_session';

/**
 * Browsers only send this header from our own scripts (a cross-site form can't set it), so requiring
 * it on state-changing requests from humans protects against CSRF in addition to SameSite cookies.
 */
export const CSRF_HEADER = 'x-trimtab-request';

const BEARER = /^Bearer\s+(\S+)$/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const callers = new WeakMap<FastifyRequest, Caller>();

/**
 * onRequest hook for every API route: identifies the caller without deciding anything yet.
 * A presented agent token must be valid (401/403 otherwise); an invalid or expired session cookie
 * just means "not logged in", so the login page keeps working.
 */
export function identifyCaller(services: Pick<Services, 'agents' | 'auth'>) {
  return async (request: FastifyRequest) => {
    const authorization = request.headers.authorization;
    if (authorization !== undefined) {
      const match = BEARER.exec(authorization);
      if (!match) throw new AuthenticationError('Unsupported Authorization header: send "Bearer <agent token>"');
      callers.set(request, { kind: 'agent', ...(await services.agents.authenticate(match[1]!)) });
      return;
    }
    const sessionToken = request.cookies[SESSION_COOKIE];
    if (sessionToken) {
      const user = await services.auth.sessionUser(sessionToken);
      if (user) callers.set(request, { kind: 'human', user, sessionToken });
    }
  };
}

function checkHuman(request: FastifyRequest, role: Role): void {
  const caller = callers.get(request);
  if (!caller || caller.kind !== 'human') throw new AuthenticationError('Log in to do this');
  if (!hasRole(caller.user.role, role)) throw new PermissionError(`This needs the ${role} role; ${caller.user.id} is ${caller.user.role}`);
  if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] === undefined) {
    throw new PermissionError(`Missing ${CSRF_HEADER} header`);
  }
}

/** Route guard: humans with at least this role. */
export function requireRole(role: Role) {
  return async (request: FastifyRequest) => checkHuman(request, role);
}

/** Route guard: agents only. */
export function requireAgent() {
  return async (request: FastifyRequest) => {
    if (callers.get(request)?.kind !== 'agent') throw new AuthenticationError('Agent token missing: send "Authorization: Bearer <token>"');
  };
}

/** Route guard: any agent, or humans with at least this role. */
export function requireAgentOrRole(role: Role) {
  return async (request: FastifyRequest) => {
    if (callers.get(request)?.kind === 'agent') return;
    checkHuman(request, role);
  };
}

/** The caller of a guarded route. */
export function callerOf(request: FastifyRequest): Caller {
  const caller = callers.get(request);
  if (!caller) throw new Error('callerOf() called on a route without a guard');
  return caller;
}

export function agentOf(request: FastifyRequest): Agent {
  return agentCallerOf(request).agent;
}

/** The agent of an agent-only route, with the run its token belongs to (null for registered tokens). */
export function agentCallerOf(request: FastifyRequest): { agent: Agent; run: AgentRun | null } {
  const caller = callerOf(request);
  if (caller.kind !== 'agent') throw new Error('agentCallerOf() called on a route that is not agent-only');
  return caller;
}

export function humanOf(request: FastifyRequest): { user: User; sessionToken: string } {
  const caller = callerOf(request);
  if (caller.kind !== 'human') throw new Error('humanOf() called on a route that is not human-only');
  return caller;
}

/** The actor to record in the audit log for whoever is calling. */
export function actorOfCaller(caller: Caller): Actor {
  return caller.kind === 'agent' ? { type: 'agent', id: caller.agent.id } : actorOf(caller.user);
}
