import { AuthenticationError, DEFAULT_TENANT_ID, isTenantId, NotFoundError } from '@trimtab/core';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { TENANT_HEADER } from './auth.ts';
import type { TenantServices } from '../tenant-services.ts';
import type { Services } from '../services/index.ts';

export interface ChatRoutesOptions {
  tenants: TenantServices;
}

async function resolveTenantServices(tenants: TenantServices, tenantParam: string | undefined, request: FastifyRequest): Promise<Services> {
  const header = request.headers[TENANT_HEADER];
  const raw = tenantParam ?? (typeof header === 'string' && header.trim() ? header : DEFAULT_TENANT_ID);
  const tenantId = raw.trim().toLowerCase();
  if (!isTenantId(tenantId)) throw new AuthenticationError('Invalid signature');
  try {
    return await tenants.get(tenantId);
  } catch (error) {
    if (error instanceof NotFoundError) throw new AuthenticationError('Invalid signature');
    throw error;
  }
}

function headerValue(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined;
}

/**
 * Signed inbound interactive approval webhooks for Slack and Microsoft Teams (Phase 9.2).
 * These routes authenticate requests via per-tenant HMAC signatures (not session cookies),
 * so raw request bodies are preserved byte-for-byte inside this plugin scope.
 */
export const chatRoutes: FastifyPluginAsync<ChatRoutesOptions> = async (api, { tenants }) => {
  api.removeContentTypeParser('application/json');
  api.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    done(null, typeof body === 'string' ? body : body.toString('utf8'));
  });
  api.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, typeof body === 'string' ? body : body.toString('utf8'));
  });

  const handleSlack = async (request: FastifyRequest<{ Params?: { tenant?: string } }>) => {
    const services = await resolveTenantServices(tenants, request.params?.tenant, request);
    const rawBody = typeof request.body === 'string' ? request.body : '';
    return services.chatApprovals.handleSlackInteraction({
      rawBody,
      contentType: headerValue(request, 'content-type') ?? '',
      timestamp: headerValue(request, 'x-slack-request-timestamp'),
      signature: headerValue(request, 'x-slack-signature'),
    });
  };

  const handleTeams = async (request: FastifyRequest<{ Params?: { tenant?: string } }>) => {
    const services = await resolveTenantServices(tenants, request.params?.tenant, request);
    const rawBody = typeof request.body === 'string' ? request.body : '';
    return services.chatApprovals.handleTeamsInteraction({
      rawBody,
      timestamp: headerValue(request, 'x-trimtab-teams-timestamp'),
      signature: headerValue(request, 'x-trimtab-teams-signature'),
    });
  };

  api.post('/integrations/slack/interact', handleSlack);
  for (const channel of ['slack', 'teams'] as const) {
    const link = async (request: FastifyRequest<{ Params?: { tenant?: string } }>) => {
      const services = await resolveTenantServices(tenants, request.params?.tenant, request);
      const slack = channel === 'slack';
      return services.chatApprovals.proveLink(channel, typeof request.body === 'string' ? request.body : '',
        headerValue(request, slack ? 'x-slack-request-timestamp' : 'x-trimtab-teams-timestamp'),
        headerValue(request, slack ? 'x-slack-signature' : 'x-trimtab-teams-signature'));
    };
    api.post('/integrations/' + channel + '/link', link);
    api.post<{ Params: { tenant: string } }>('/integrations/:tenant/' + channel + '/link', link);
  }
  api.post<{ Params: { tenant: string } }>('/integrations/:tenant/slack/interact', handleSlack);
  api.post('/integrations/teams/interact', handleTeams);
  api.post<{ Params: { tenant: string } }>('/integrations/:tenant/teams/interact', handleTeams);
};
