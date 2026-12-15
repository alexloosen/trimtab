import {
  actorOf,
  AuthenticationError,
  DEFAULT_TENANT_ID,
  hasRole,
  isTenantId,
  NotFoundError,
  PermissionError,
  ValidationError,
  type Actor,
  type Agent,
  type AgentRun,
  type Role,
  type User,
} from '@trimtab/core';
import type { FastifyRequest } from 'fastify';
import type { Services } from '../services/index.ts';
import type { Boundary } from '../services/project-access.ts';
import { tenantOfToken } from '../services/secrets.ts';
import type { TenantServices } from '../tenant-services.ts';

/**
 * Who is calling: an agent with its bearer token, or a human with a session cookie, together with
 * the tenant they belong to and that tenant's services (ADR 0022). Every route declares which
 * callers it accepts with one of the guards below.
 */
export type Caller = { services: Services } & (
  | { kind: 'agent'; agent: Agent; run: AgentRun | null }
  | { kind: 'human'; user: User; sessionToken: string }
);

/** The default tenant's session cookie; each other tenant has its own (see sessionCookieOf). */
export const SESSION_COOKIE = 'trimtab_session';

/** Which tenant a browser request works in; the console sends it, the default tenant otherwise. */
export const TENANT_HEADER = 'x-trimtab-tenant';

/**
 * One session cookie per tenant, so a person logged in to several tenants switches between them
 * without logging in again (ADR 0022).
 */
export function sessionCookieOf(tenantId: string): string {
  return tenantId === DEFAULT_TENANT_ID ? SESSION_COOKIE : `${SESSION_COOKIE}.${tenantId}`;
}

/** The tenant a browser request names in its header; ValidationError for a malformed one. */
export function requestedTenant(request: FastifyRequest): string {
  const header = request.headers[TENANT_HEADER];
  if (header === undefined || header === '') return DEFAULT_TENANT_ID;
  if (typeof header !== 'string' || !isTenantId(header)) throw new ValidationError(`${TENANT_HEADER} must name a tenant`);
  return header;
}

/**
 * Browsers only send this header from our own scripts (a cross-site form can't set it), so requiring
 * it on state-changing requests from humans protects against CSRF in addition to SameSite cookies.
 */
export const CSRF_HEADER = 'x-trimtab-request';

const BEARER = /^Bearer\s+(\S+)$/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const callers = new WeakMap<FastifyRequest, Caller>();

/** The tenant's services, or null for a tenant the installation doesn't have. */
async function servicesOrNull(tenants: TenantServices, tenantId: string): Promise<Services | null> {
  try {
    return await tenants.get(tenantId);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

/**
 * onRequest hook for every API route: identifies the caller and their tenant without deciding
 * anything yet. An agent's token names its tenant; a browser names it in a header and sends that
 * tenant's session cookie. A presented agent token must be valid (401/403 otherwise); an invalid or
 * expired session, or an unknown tenant, just means "not logged in", so the login page keeps working.
 */
export function identifyCaller(tenants: TenantServices) {
  return async (request: FastifyRequest) => {
    const authorization = request.headers.authorization;
    const expectedWorker = request.headers['x-trimtab-worker'];
    if (authorization !== undefined) {
      const match = BEARER.exec(authorization);
      if (!match) throw new AuthenticationError('Unsupported Authorization header: send "Bearer <agent token>"');
      const token = match[1]!;
      const tenantId = tenantOfToken(token);
      const services = tenantId === null ? null : await servicesOrNull(tenants, tenantId);
      if (!services) throw new AuthenticationError('Invalid agent token');
      const identity = await services.agents.authenticate(token);
      // An exported helper can refuse a credential selected by mistake. Only the token grants access.
      if (expectedWorker !== undefined && (identity.run || expectedWorker !== tenantId + '/' + identity.agent.id)) {
        throw new PermissionError('The selected credential does not match the expected tenant and reporting agent.');
      }
      callers.set(request, { kind: 'agent', services, ...identity });
      return;
    }
    if (expectedWorker !== undefined) throw new AuthenticationError('A worker check requires an agent token.');
    const tenantId = requestedTenant(request);
    const sessionToken = request.cookies[sessionCookieOf(tenantId)];
    if (!sessionToken || tenantOfToken(sessionToken) !== tenantId) return;
    const services = await servicesOrNull(tenants, tenantId);
    const user = services ? await services.auth.sessionUser(sessionToken) : null;
    if (services && user) callers.set(request, { kind: 'human', services, user, sessionToken });
  };
}

/** The services of the caller's tenant, for a guarded route. */
export function servicesOf(request: FastifyRequest): Services {
  return callerOf(request).services;
}

function checkHuman(request: FastifyRequest, role: Role): void {
  const caller = callers.get(request);
  if (!caller || caller.kind !== 'human') throw new AuthenticationError('Log in to do this');
  if (!hasRole(caller.user.role, role)) throw new PermissionError(`This needs the ${role} role; ${caller.user.id} is ${caller.user.role}`);
  if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] === undefined) {
    throw new PermissionError(`Missing ${CSRF_HEADER} header`);
  }
}

/** Unclassified endpoints, including exports and administrative tools, require tenant-wide access. */
async function checkBoundary(request: FastifyRequest, role: Role, boundary: Boundary) {
  const caller = callerOf(request);
  const id = (request.params as { id?: string }).id;
  await caller.services.projects.authorize(caller, role, boundary, id);
}

export function visibleRepositories(request: FastifyRequest) {
  const caller = callerOf(request);
  return caller.services.projects.repositories(caller);
}

/** Route guard: humans with at least this role. */
export function requireRole(role: Role, boundary: Boundary = 'tenant') {
  return async (request: FastifyRequest) => {
    checkHuman(request, role);
    await checkBoundary(request, role, boundary);
  };
}

/** Route guard: agents only. */
export function requireAgent(boundary: Boundary = 'tenant') {
  return async (request: FastifyRequest) => {
    if (callers.get(request)?.kind !== 'agent') throw new AuthenticationError('Agent token missing: send "Authorization: Bearer <token>"');
    await checkBoundary(request, 'auditor', boundary);
  };
}

/** Route guard: any agent, or humans with at least this role. */
export function requireAgentOrRole(role: Role, boundary: Boundary = 'tenant') {
  return async (request: FastifyRequest) => {
    if (callers.get(request)?.kind !== 'agent') checkHuman(request, role);
    await checkBoundary(request, role, boundary);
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
export function agentCallerOf(request: FastifyRequest): { agent: Agent; run: AgentRun | null; services: Services } {
  const caller = callerOf(request);
  if (caller.kind !== 'agent') throw new Error('agentCallerOf() called on a route that is not agent-only');
  return caller;
}

export function humanOf(request: FastifyRequest): { user: User; sessionToken: string; services: Services } {
  const caller = callerOf(request);
  if (caller.kind !== 'human') throw new Error('humanOf() called on a route that is not human-only');
  return caller;
}

/** The actor to record in the audit log for whoever is calling. */
export function actorOfCaller(caller: Caller): Actor {
  return caller.kind === 'agent' ? { type: 'agent', id: caller.agent.id } : actorOf(caller.user);
}
