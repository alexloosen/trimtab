import { actorOf, AGENT_ID_PATTERN_SOURCE, isRunActive, type PullRequestReviewVerdict } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { assertMayOpenCase } from '../services/index.ts';
import { actorOfCaller, callerOf, humanOf, requireAgentOrRole, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

interface AddNoteBody {
  text: string;
  startRole?: string;
  repo?: string;
}

const ADD_NOTE_BODY = {
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1, maxLength: 20000 },
    startRole: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
    repo: { type: 'string', minLength: 1, maxLength: 200 },
  },
} as const;

interface RestartCaseBody {
  agentId?: string;
  task?: string;
  repo?: string;
  clearQueued?: boolean;
}

const RESTART_CASE_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    agentId: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
    task: { type: 'string', minLength: 1, maxLength: 20000 },
    repo: { type: 'string', minLength: 1, maxLength: 200 },
    clearQueued: { type: 'boolean' },
  },
} as const;
interface SubmitReviewBody {
  verdict: PullRequestReviewVerdict;
  body?: string;
}

const SUBMIT_REVIEW_BODY = {
  type: 'object',
  required: ['verdict'],
  additionalProperties: false,
  properties: {
    verdict: { enum: ['comment', 'approve', 'changes_requested'] },
    body: { type: 'string', maxLength: 20000 },
  },
} as const;

interface UpdateCaseLinkBody {
  externalRef?: string | null;
  url?: string | null;
}

const UPDATE_CASE_LINK_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    externalRef: { type: ['string', 'null'], maxLength: 300 },
    url: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 0 }, { type: 'string', pattern: '^https?://', maxLength: 2000 }] },
  },
} as const;

interface OpenCaseBody {
  title: string;
  source?: string;
  externalRef?: string;
  url?: string;
  description?: string;
}

const OPEN_CASE_BODY = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 500 },
    source: { type: 'string', minLength: 1, maxLength: 200 },
    externalRef: { type: 'string', minLength: 1, maxLength: 300 },
    // Shown as a link in the console, so only web addresses.
    url: { type: 'string', pattern: '^https?://', maxLength: 2000 },
    description: { type: 'string', maxLength: 20000 },
  },
} as const;

/**
 * Cases are opened by agents (e.g. intake on a new mail) or by approvers; everyone logged in can read
 * them. With an external reference, opening is idempotent: the case that has it comes back with 200.
 */
export const caseRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/cases', read, async (request) => servicesOf(request).cases.list());

  api.post<{ Body: OpenCaseBody }>(
    '/cases',
    { onRequest: requireAgentOrRole('approver'), schema: { body: OPEN_CASE_BODY } },
    async (request, reply) => {
      const caller = callerOf(request);
      if (caller.kind === 'agent') assertMayOpenCase(caller.run);
      const authorName = caller.kind === 'human' ? caller.user.displayName : null;
      const opened = await servicesOf(request).cases.open({ ...request.body, authorName, openedBy: actorOfCaller(caller) });
      return reply.code(opened.created ? 201 : 200).send(opened.case);
    },
  );

  api.get<{ Params: IdParams }>('/cases/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.get(request.params.id),
  );

  api.patch<{ Params: IdParams; Body: UpdateCaseLinkBody }>(
    '/cases/:id',
    { onRequest: requireRole('approver'), schema: { params: ID_PARAMS, body: UPDATE_CASE_LINK_BODY } },
    async (request) => servicesOf(request).cases.updateLink(request.params.id, request.body, actorOf(humanOf(request).user)),
  );

  api.get<{ Params: IdParams }>('/cases/:id/artifacts', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.artifacts(request.params.id),
  );

  api.post<{ Params: IdParams; Body: RestartCaseBody }>(
    '/cases/:id/restart',
    { onRequest: requireRole('admin'), schema: { params: ID_PARAMS, body: RESTART_CASE_BODY } },
    async (request) => {
      const services = servicesOf(request);
      const actor = actorOf(humanOf(request).user);
      const caseId = request.params.id;
      const body = request.body ?? {};
      const existingRuns = await services.runs.ofCase(caseId);
      for (const run of existingRuns) {
        if (isRunActive(run.status)) await services.runs.cancel(run.id, actor);
      }
      const restarted = await services.cases.restart(caseId, actor, { clearQueued: body.clearQueued });
      let startedRun = null;
      if (body.agentId) {
        const messages = await services.messages.ofCase(caseId);
        const lastRun = existingRuns.at(-1);
        const task = body.task?.trim() || lastRun?.task || messages[0]?.text || restarted.case.title;
        startedRun = await services.runs.start({
          caseId,
          agentId: body.agentId,
          task,
          ...(body.repo ? { repo: body.repo } : lastRun?.workspace?.repo ? { repo: lastRun.workspace.repo } : {}),
          by: actor,
        });
      }
      return { ...restarted, run: startedRun };
    },
  );

  api.delete<{ Params: IdParams }>(
    '/cases/:id',
    { onRequest: requireRole('admin'), schema: { params: ID_PARAMS } },
    async (request) => {
      const services = servicesOf(request);
      const actor = actorOf(humanOf(request).user);
      const caseId = request.params.id;
      const existingRuns = await services.runs.ofCase(caseId);
      for (const run of existingRuns) {
        if (isRunActive(run.status)) await services.runs.cancel(run.id, actor);
      }
      const deleted = await services.cases.delete(caseId, actor);
      return { deleted: true, ...deleted };
    },
  );

  api.get<{ Params: IdParams }>('/cases/:id/actions', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.actionsOf(request.params.id),
  );

  api.get<{ Params: IdParams }>('/cases/:id/messages', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).messages.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams; Body: AddNoteBody }>(
    '/cases/:id/notes',
    { onRequest: requireRole('approver'), schema: { params: ID_PARAMS, body: ADD_NOTE_BODY } },
    async (request, reply) => {
      const { user } = humanOf(request);
      const services = servicesOf(request);
      const actor = actorOf(user);
      const text = request.body.text.trim();
      const message = await services.messages.addSteeringNote(request.params.id, text, user.displayName, actor);
      let run = null;
      if (request.body.startRole) {
        run = await services.runs.start({
          caseId: request.params.id,
          agentId: request.body.startRole,
          task: text,
          ...(request.body.repo ? { repo: request.body.repo } : {}),
          by: actor,
        });
      }
      return reply.code(201).send({ message, run });
    },
  );

  api.get<{ Params: IdParams }>('/cases/:id/pull-requests', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pullRequests.ofCase(request.params.id),
  );

  api.get<{ Params: IdParams }>('/pull-requests/:id/inspect', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pullRequests.inspect(request.params.id),
  );

  api.post<{ Params: IdParams; Body: SubmitReviewBody }>(
    '/pull-requests/:id/review',
    { onRequest: requireRole('approver'), schema: { params: ID_PARAMS, body: SUBMIT_REVIEW_BODY } },
    async (request, reply) => {
      const { user } = humanOf(request);
      const event = await servicesOf(request).pullRequests.submitReview(request.params.id, {
        verdict: request.body.verdict,
        body: request.body.body ?? '',
        by: { type: 'human', id: user.id },
      });
      return reply.code(201).send(event);
    },
  );
};
