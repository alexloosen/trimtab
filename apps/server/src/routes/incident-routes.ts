import { actorOf, hasRole, PermissionError, POSTMORTEM_SECTIONS, type PostmortemText } from '@trimtab/core';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, UUID, type IdParams } from './schemas.ts';

const UUID_LIST = { type: 'array', maxItems: 100, items: UUID } as const;

interface OpenIncidentBody {
  title: string;
  summary?: string;
  agentId?: string;
  caseIds?: string[];
  actionIds?: string[];
  runIds?: string[];
  pauseAgent?: boolean;
}

const OPEN_INCIDENT_BODY = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    summary: { type: 'string', maxLength: 10000 },
    agentId: { type: 'string', minLength: 1, maxLength: 100 },
    caseIds: UUID_LIST,
    actionIds: UUID_LIST,
    runIds: UUID_LIST,
    pauseAgent: { type: 'boolean' },
  },
} as const;

const NOTE_BODY = {
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: { text: { type: 'string', minLength: 1, maxLength: 10000 } },
} as const;

const RESOLVE_BODY = {
  type: 'object',
  required: ['resolution'],
  additionalProperties: false,
  properties: { resolution: { type: 'string', minLength: 1, maxLength: 10000 }, release: { type: 'boolean' } },
} as const;

const POSTMORTEM_BODY = {
  type: 'object',
  required: POSTMORTEM_SECTIONS.map(({ key }) => key),
  additionalProperties: false,
  properties: Object.fromEntries(POSTMORTEM_SECTIONS.map(({ key }) => [key, { type: 'string', maxLength: 10000 }])),
} as const;

const POLICY_CHANGE_BODY = {
  type: 'object',
  required: ['source', 'summary'],
  additionalProperties: false,
  properties: {
    replaces: { type: 'integer', minimum: 1 },
    source: { type: 'string', minLength: 1, maxLength: 200_000 },
    summary: { type: 'string', minLength: 1, maxLength: 2000 },
  },
} as const;

const LIST_QUERY = { type: 'object', additionalProperties: false, properties: { unresolved: { type: 'boolean' } } } as const;

/**
 * Incidents (ADR 0015): everyone logged in reads them; approvers open, note, contain and resolve
 * them, and write their postmortems; admins propose policy changes from them (ADR 0019).
 */
export const incidentRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };
  const approver = { onRequest: requireRole('approver') };
  const by = (request: FastifyRequest) => actorOf(humanOf(request).user);

  api.get<{ Querystring: { unresolved?: boolean } }>('/incidents', { ...read, schema: { querystring: LIST_QUERY } }, async (request) =>
    servicesOf(request).incidents.list(request.query),
  );

  api.get<{ Params: IdParams }>('/incidents/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).incidents.get(request.params.id),
  );

  api.post<{ Body: OpenIncidentBody }>('/incidents', { ...approver, schema: { body: OPEN_INCIDENT_BODY } }, async (request, reply) => {
    const opened = await servicesOf(request).incidents.open({ ...request.body, by: by(request) });
    return reply.code(201).send(opened);
  });

  api.post<{ Params: IdParams; Body: { text: string } }>(
    '/incidents/:id/notes',
    { ...approver, schema: { params: ID_PARAMS, body: NOTE_BODY } },
    async (request) => servicesOf(request).incidents.note(request.params.id, request.body.text, by(request)),
  );

  api.post<{ Params: IdParams }>('/incidents/:id/contain', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).incidents.contain(request.params.id, by(request)),
  );

  api.post<{ Params: IdParams; Body: { resolution: string; release?: boolean } }>(
    '/incidents/:id/resolve',
    { ...approver, schema: { params: ID_PARAMS, body: RESOLVE_BODY } },
    async (request) => {
      const { user } = humanOf(request);
      const release = request.body.release === true;
      // Lifting a halt is an admin's call, also from an incident (ADR 0014).
      if (release && (await servicesOf(request).incidents.get(request.params.id)).switch?.kind === 'halt' && !hasRole(user.role, 'admin')) {
        throw new PermissionError('Lifting a halt needs the admin role; resolve without releasing it, or ask an admin');
      }
      return servicesOf(request).incidents.resolve(request.params.id, request.body.resolution, release, by(request));
    },
  );

  api.get<{ Params: IdParams }>('/incidents/:id/postmortem/draft', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).incidents.postmortemDraft(request.params.id),
  );

  api.post<{ Params: IdParams; Body: PostmortemText }>(
    '/incidents/:id/postmortem',
    { ...approver, schema: { params: ID_PARAMS, body: POSTMORTEM_BODY } },
    async (request) => servicesOf(request).incidents.writePostmortem(request.params.id, request.body, by(request)),
  );

  api.get<{ Params: IdParams }>('/incidents/:id/postmortem.md', { ...read, schema: { params: ID_PARAMS } }, async (request, reply) => {
    const { reference, markdown } = await servicesOf(request).incidents.postmortemMarkdown(request.params.id);
    return reply
      .type('text/markdown; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="postmortem-${reference}.md"`)
      .send(markdown);
  });

  api.post<{ Params: IdParams; Body: { source: string; summary: string; replaces?: number } }>(
    '/incidents/:id/policy-changes',
    { onRequest: requireRole('admin'), schema: { params: ID_PARAMS, body: POLICY_CHANGE_BODY } },
    async (request, reply) => reply.code(201).send(await servicesOf(request).incidents.proposePolicyChange(request.params.id, request.body, by(request))),
  );
};
