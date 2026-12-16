import {
  actorOf,
  AGENT_ID_PATTERN_SOURCE,
  isRunActive,
  DELIVERY_STAGES,
  type ChangeStepControl,
  type DeliveryEvent,
  EXTERNAL_RUN_STATUSES,
  type ExternalRunReport,
  type StepClaimRequest,
  type StepSelection,
  type WorkerRequest, type WorkerReceipt, type SourceObservation,
  VERIFICATION_KINDS,
  VERIFICATION_STATUSES,
  type PullRequestReviewVerdict,
  type VerificationCheckItem,
  type VerificationDiffStats,
  type VerificationKind,
  type VerificationScreenshot,
  type VerificationStatus,
} from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { assertMayOpenCase, assertRunScope } from '../services/index.ts';
import { actorOfCaller, callerOf, humanOf, agentCallerOf, requireAgent, requireAgentOrRole, requireRole, servicesOf, visibleRepositories } from './auth.ts';
import { ID_PARAMS, UUID, type IdParams } from './schemas.ts';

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
  headSha?: string;
  verdict: PullRequestReviewVerdict;
  body?: string;
}

const SUBMIT_REVIEW_BODY = {
  type: 'object',
  required: ['verdict'],
  additionalProperties: false,
  properties: {
    headSha: { type: 'string', maxLength: 64 },
    verdict: { enum: ['comment', 'approve', 'changes_requested'] },
    body: { type: 'string', maxLength: 20000 },
  },
} as const;

interface RecordVerificationBody {
  externalRunId?: string;
  kind: VerificationKind;
  status: VerificationStatus;
  summary: string;
  headSha?: string | null;
  touchedPaths?: string[];
  checks?: VerificationCheckItem[];
  diffStats?: VerificationDiffStats | null;
  previewUrl?: string | null;
  screenshots?: VerificationScreenshot[];
}

const RECORD_VERIFICATION_BODY = {
  type: 'object',
  required: ['kind', 'status', 'summary'],
  additionalProperties: false,
  properties: {
    kind: { enum: VERIFICATION_KINDS },
    externalRunId: UUID,
    status: { enum: VERIFICATION_STATUSES },
    summary: { type: 'string', minLength: 1, maxLength: 2000 },
    headSha: { type: ['string', 'null'], pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' },
    touchedPaths: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 500 }, maxItems: 500 },
    checks: {
      type: 'array',
      maxItems: 50,
      items: {
        type: 'object',
        required: ['name', 'status'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          status: { enum: ['passed', 'failed', 'skipped'] },
          command: { type: ['string', 'null'], maxLength: 500 },
          durationMs: { type: ['number', 'null'], minimum: 0 },
          output: { type: ['string', 'null'], maxLength: 20000 },
        },
      },
    },
    diffStats: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['filesChanged', 'additions', 'deletions'],
          additionalProperties: false,
          properties: {
            filesChanged: { type: 'integer', minimum: 0 },
            additions: { type: 'integer', minimum: 0 },
            deletions: { type: 'integer', minimum: 0 },
          },
        },
      ],
    },
    previewUrl: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^https?://', maxLength: 2000 }] },
    screenshots: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        required: ['label'],
        additionalProperties: false,
        properties: {
          label: { type: 'string', minLength: 1, maxLength: 200 },
          url: { type: ['string', 'null'], maxLength: 2000 },
          dataUrl: { type: ['string', 'null'], maxLength: 400_000 },
        },
      },
    },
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
  repository?: string;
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
    repository: { type: 'string', minLength: 1, maxLength: 200 },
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
  const read = { onRequest: requireRole('auditor', 'case') };

  api.post<{ Params: IdParams }>('/cases/:id/ticket/check', {
    onRequest: requireRole('approver', 'case'), schema: { params: ID_PARAMS },
  }, request => servicesOf(request).tickets.refresh(request.params.id, actorOf(humanOf(request).user)));

  api.post<{ Params: IdParams; Body: { replyId: string; version: string } }>('/cases/:id/ticket/close', {
    onRequest: requireRole('approver', 'case'),
    schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['replyId', 'version'],
      properties: { replyId: { type: 'string', format: 'uuid' }, version: { type: 'string', pattern: '^v[0-9]{1,20}$' } },
    } },
  }, request => servicesOf(request).tickets.review(request.params.id, request.body.replyId, request.body.version, actorOf(humanOf(request).user)));

  api.post<{ Params: IdParams; Body: { actionId: string } }>('/cases/:id/reopen', {
    onRequest: requireRole('approver', 'case'),
    schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['actionId'],
      properties: { actionId: { type: 'string', format: 'uuid' } },
    } },
  }, request => servicesOf(request).tickets.reopen(request.params.id, request.body.actionId, actorOf(humanOf(request).user)));

  api.get<{ Params: IdParams }>('/cases/:id/history', { ...read, schema: { params: ID_PARAMS } },
    request => servicesOf(request).cases.history(request.params.id));

  api.post<{ Params: IdParams; Body: ChangeStepControl }>('/cases/:id/step-control', {
    onRequest: requireRole('approver', 'case'),
    schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['step', 'held', 'version', 'reason'],
      properties: {
        step: { type: 'string', pattern: '^[a-z][a-z0-9._-]{0,127}$' }, held: { type: 'boolean' },
        version: { type: 'integer', minimum: 0, maximum: 2147483646 },
        reason: { type: 'string', minLength: 1, maxLength: 500 },
      },
    } },
  }, request => servicesOf(request).cases.changeStepControl(request.params.id, request.body, actorOf(humanOf(request).user)));

  api.get<{ Params: IdParams }>('/cases/:id/external-runs', { ...read, schema: { params: ID_PARAMS } },
    request => servicesOf(request).cases.externalRuns(request.params.id));

  const counter = { type: 'integer', minimum: 1, maximum: 2147483647 };
  api.post<{ Params: { id: string; runId: string }; Body: { sequence: number; evidence: string } }>(
    '/cases/:id/external-runs/:runId/confirm-stopped', {
      onRequest: requireRole('admin', 'case'),
      schema: {
        params: { type: 'object', required: ['id', 'runId'], properties: { id: UUID, runId: UUID } },
        body: { type: 'object', additionalProperties: false, required: ['sequence', 'evidence'],
          properties: { sequence: counter, evidence: { type: 'string', minLength: 12, maxLength: 500 } } },
      },
    }, request => servicesOf(request).cases.confirmStopped(request.params.id, request.params.runId,
      request.body.sequence, request.body.evidence, actorOf(humanOf(request).user)),
  );
  const executionId = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
  const workflowId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' };
  api.get('/external-runs/capabilities', { onRequest: requireAgent('work') }, request => {
    const caller = agentCallerOf(request);
    return caller.services.cases.externalCapabilities(caller);
  });

  const step = { type: 'string', pattern: '^[a-z][a-z0-9._-]{0,63}$' };
  const label = { type: 'string', pattern: '^[\\p{L}\\p{N}][\\p{L}\\p{N} ._-]{0,63}$' };
  type Attempt = { id: string; runId: string };
  const attemptParams = { type: 'object', required: ['id', 'runId'], properties: { id: UUID, runId: UUID } };
  const attemptPath = '/cases/:id/external-runs/:runId';
  api.post<{ Params: Attempt; Body: WorkerRequest }>(attemptPath + '/commands', {
    onRequest: requireRole('approver', 'case'),
    schema: { params: attemptParams, body: { type: 'object', additionalProperties: false, required: ['kind', 'reason'],
      properties: { kind: { enum: ['stop', 'release_lock'] }, reason: { type: 'string', minLength: 1, maxLength: 500 },
        version: counter, holdVersion: counter },
      if: { properties: { kind: { const: 'release_lock' } } }, then: { required: ['version', 'holdVersion'] },
      else: { not: { anyOf: [{ required: ['version'] }, { required: ['holdVersion'] }] } },
    } },
  }, request => servicesOf(request).workerCommands.request(request.params.id, request.params.runId,
    request.body, actorOf(humanOf(request).user)));
  api.get<{ Params: Attempt }>(attemptPath + '/command', {
    onRequest: requireAgent('case'), schema: { params: attemptParams },
  }, request => servicesOf(request).workerCommands.read(request.params.id, request.params.runId, agentCallerOf(request)));
  api.post<{ Params: Attempt; Body: WorkerReceipt }>(attemptPath + '/receipt', {
    onRequest: requireAgent('case'),
    schema: { params: attemptParams, body: { type: 'object', additionalProperties: false, required: ['actionId', 'status'],
      properties: { actionId: UUID, status: { enum: ['acknowledged', 'confirmed', 'declined'] } },
    } },
  }, request => servicesOf(request).workerCommands.receive(request.params.id, request.params.runId, request.body, agentCallerOf(request)));
  api.post<{ Params: Attempt; Body: SourceObservation }>(attemptPath + '/source', {
    onRequest: requireAgent('case'),
    schema: { params: attemptParams, body: { type: 'object', additionalProperties: false, required: ['version', 'labels'],
      properties: { version: counter, labels: { type: 'array', uniqueItems: true, maxItems: 11, items: label } },
    } },
  }, request => servicesOf(request).workerCommands.observe(request.params.id, request.params.runId, request.body, agentCallerOf(request)));
  api.post<{ Body: StepSelection }>('/external-claims/select', {
    onRequest: requireAgent('work'),
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['step', 'candidates'],
      properties: {
        step,
        candidates: { type: 'array', minItems: 1, maxItems: 300, items: {
          type: 'object', additionalProperties: false, required: ['externalRef', 'requestRevision'],
          properties: { externalRef: { type: 'string', minLength: 1, maxLength: 300 }, requestRevision: counter },
        } },
      },
    } },
  }, request => {
    const caller = agentCallerOf(request);
    return caller.services.cases.selectStep(request.body, caller);
  });

  api.post<{ Params: IdParams; Body: StepClaimRequest }>('/cases/:id/external-claims', {
    onRequest: requireAgent('case'),
    schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['executionId', 'attempt', 'step', 'requestRevision'],
      properties: {
        executionId, attempt: counter, workflowId, requestRevision: counter,
        step,
        controls: { type: 'object', additionalProperties: false, minProperties: 1,
          properties: { stop: { const: true }, lockLabel: label } },
        source: {
          type: 'object', additionalProperties: false,
          required: ['scheduler', 'trigger', 'intervalMinutes', 'worker', 'queue', 'excludedLabels'],
          properties: {
            scheduler: label, worker: label, queue: label, requiredLabel: label,
            trigger: { enum: ['schedule', 'manual', 'unknown'] },
            intervalMinutes: { type: 'integer', minimum: 1, maximum: 10080 },
            excludedLabels: { type: 'array', maxItems: 10, uniqueItems: true, items: label },
          },
        },
      },
    } },
  }, async request => {
    const caller = agentCallerOf(request);
    return caller.services.cases.claimExternalStep(request.params.id, request.body, caller);
  });

  api.post<{ Params: IdParams; Body: ExternalRunReport }>('/cases/:id/external-runs', {
    onRequest: requireAgent('case'),
    schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['executionId', 'attempt', 'sequence', 'status'],
      properties: {
        executionId,
        externalRunId: UUID,
        attempt: counter,
        sequence: counter,
        handoff: { const: true },
        status: { enum: EXTERNAL_RUN_STATUSES },
        reportedAgent: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
        stage: { type: 'string', pattern: '^[\\p{L}\\p{N}][\\p{L}\\p{N} ._/-]{0,79}$' },
        skipReason: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,63}$' },
        details: {
          type: 'object', additionalProperties: false,
          properties: {
            workflowId,
            runtime: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' },
            model: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9./:_-]{0,127}$' },
            durationMs: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            costUsd: { type: 'number', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            summary: { type: 'string', minLength: 1, maxLength: 2000 },
          },
        },
      },
    } },
  }, async request => {
    const caller = agentCallerOf(request);
    return caller.services.cases.reportExternalRun(request.params.id, request.body, caller);
  });

  api.get<{ Params: IdParams }>('/cases/:id/delivery', { ...read, schema: { params: ID_PARAMS } },
    request => servicesOf(request).delivery.history(request.params.id));

  const digest = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' };
  api.post<{ Params: IdParams; Body: DeliveryEvent }>('/cases/:id/delivery', {
    onRequest: requireAgent('case'),
    schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['stage', 'repo', 'pr', 'commit', 'artifact', 'environment'],
      properties: {
        stage: { enum: DELIVERY_STAGES }, repo: { type: 'string', maxLength: 200 }, pr: { type: 'integer', minimum: 1 },
        commit: { type: 'string', pattern: '^[a-f0-9]{40}([a-f0-9]{24})?$' }, artifact: digest,
        environment: { type: 'string', maxLength: 60 }, restoredArtifact: digest, incidentId: UUID,
      },
    } },
  }, async request => {
    const { services, agent, run } = agentCallerOf(request);
    assertRunScope(run, request.params.id);
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '';
    return services.delivery.record(request.params.id, request.body, agent.id, token);
  });

  api.get('/cases', { onRequest: requireRole('auditor', 'work') }, async (request) => servicesOf(request).cases.list(visibleRepositories(request)));

  api.post<{ Body: OpenCaseBody; Querystring: { includeAssignment?: boolean } }>(
    '/cases',
    { onRequest: requireAgentOrRole('approver', 'work'), schema: { body: OPEN_CASE_BODY, querystring: { type: 'object', properties: { includeAssignment: { type: 'boolean' } } } } },
    async (request, reply) => {
      const caller = callerOf(request);
      if (caller.kind === 'agent') assertMayOpenCase(caller.run);
      const authorName = caller.kind === 'human' ? caller.user.displayName : null;
      const opened = await servicesOf(request).cases.open({ ...request.body, authorName, openedBy: actorOfCaller(caller) });
      const response = caller.kind === 'agent' && request.query.includeAssignment
        ? { ...opened.case, assignment: await caller.services.runs.externalAssignment(caller.agent.id) }
        : opened.case;
      return reply.code(opened.created ? 201 : 200).send(response);
    },
  );

  api.get<{ Params: IdParams }>('/cases/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.get(request.params.id),
  );

  api.patch<{ Params: IdParams; Body: UpdateCaseLinkBody }>(
    '/cases/:id',
    { onRequest: requireRole('approver', 'case'), schema: { params: ID_PARAMS, body: UPDATE_CASE_LINK_BODY } },
    async (request) => servicesOf(request).cases.updateLink(request.params.id, request.body, actorOf(humanOf(request).user)),
  );

  api.get<{ Params: IdParams }>('/cases/:id/artifacts', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.artifacts(request.params.id),
  );

  api.get<{ Params: IdParams; Querystring: { summary?: boolean; artifact?: string } }>('/cases/:id/verifications', {
    ...read, schema: { params: ID_PARAMS, querystring: {
      type: 'object', additionalProperties: false, properties: { summary: { type: 'boolean' }, artifact: UUID },
    } },
  }, async (request) =>
    servicesOf(request).verifications.ofCase(request.params.id, request.query),
  );

  api.post<{ Params: IdParams; Body: RecordVerificationBody }>(
    '/cases/:id/verifications',
    { onRequest: requireAgentOrRole('approver', 'case'), schema: { params: ID_PARAMS, body: RECORD_VERIFICATION_BODY } },
    async (request, reply) => {
      const caller = callerOf(request);
      if (caller.kind === 'agent') assertRunScope(caller.run, request.params.id);
      const recorded = await servicesOf(request).verifications.record({
        ...request.body,
        caseId: request.params.id,
        runId: caller.kind === 'agent' ? (caller.run?.id ?? null) : null,
        by: actorOfCaller(caller),
      });
      return reply.code(201).send(recorded);
    },
  );

  api.post<{ Params: IdParams; Body: RestartCaseBody }>(
    '/cases/:id/restart',
    { onRequest: requireRole('admin', 'case'), schema: { params: ID_PARAMS, body: RESTART_CASE_BODY } },
    async (request) => {
      const services = servicesOf(request);
      const actor = actorOf(humanOf(request).user);
      const caseId = request.params.id;
      const body = request.body ?? {};
      if (body.agentId) await services.projects.checkRun(caseId, body.agentId, body.repo);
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
    { onRequest: requireRole('admin', 'case'), schema: { params: ID_PARAMS } },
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
    servicesOf(request).actions.withReviewStatus(await servicesOf(request).cases.actionsOf(request.params.id)),
  );

  api.get<{ Params: IdParams }>('/cases/:id/messages', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).messages.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams; Body: AddNoteBody }>(
    '/cases/:id/notes',
    { onRequest: requireRole('approver', 'case'), schema: { params: ID_PARAMS, body: ADD_NOTE_BODY } },
    async (request, reply) => {
      const { user } = humanOf(request);
      const services = servicesOf(request);
      const actor = actorOf(user);
      const text = request.body.text.trim();
      if (request.body.startRole) await services.projects.checkRun(request.params.id, request.body.startRole, request.body.repo);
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

  api.get<{ Params: IdParams; Querystring: { patches?: boolean } }>('/pull-requests/:id/inspect', {
    onRequest: requireRole('auditor', 'pullRequest'), schema: { params: ID_PARAMS, querystring: { type: 'object', properties: { patches: { type: 'boolean' } } } },
  }, async (request) =>
    servicesOf(request).pullRequests.inspect(request.params.id, request.query.patches),
  );

  api.post<{ Params: IdParams; Body: SubmitReviewBody }>(
    '/pull-requests/:id/review',
    { onRequest: requireRole('approver', 'pullRequest'), schema: { params: ID_PARAMS, body: SUBMIT_REVIEW_BODY } },
    async (request, reply) => {
      const { user } = humanOf(request);
      const event = await servicesOf(request).pullRequests.submitReview(request.params.id, {
        headSha: request.body.headSha,
        verdict: request.body.verdict,
        body: request.body.body ?? '',
        by: { type: 'human', id: user.id },
      });
      return reply.code(201).send(event);
    },
  );

  api.post<{ Params: IdParams; Body: { method?: 'merge' | 'squash' | 'rebase' } }>(
    '/pull-requests/:id/merge-proposal',
    {
      onRequest: requireRole('approver', 'pullRequest'),
      schema: {
        params: ID_PARAMS,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            method: { enum: ['merge', 'squash', 'rebase'] },
          },
        },
      },
    },
    async (request, reply) => {
      const { user } = humanOf(request);
      const action = await servicesOf(request).pullRequests.proposeMerge(request.params.id, {
        method: request.body?.method,
        by: actorOf(user),
      });
      return reply.code(201).send(action);
    },
  );
};
