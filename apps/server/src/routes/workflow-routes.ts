import { actorOf, ACTION_TYPE_PATTERN_SOURCE, AGENT_ID_PATTERN_SOURCE, WORKFLOW_EVENTS,
  type StepSelectionInput, type WorkflowMapping } from '@trimtab/core';
import type { StepStart } from '../services/workflow-step-service.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { WorkflowReport, WorkflowStart } from '../services/workflow-service.ts';
import { agentCallerOf, humanOf, requireAgent, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, UUID, type IdParams } from './schemas.ts';

const field = { type: 'string', minLength: 1, maxLength: 48 };
const label = { type: 'string', minLength: 1, maxLength: 80 };
const n8nId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' };
const counter = { type: 'integer', minimum: 1, maximum: 2147483647 };
const selection = {
  type: 'object', additionalProperties: false, required: ['workflowId', 'revision', 'nodeId', 'step', 'reporterId', 'mode'],
  properties: {
    workflowId: n8nId, nodeId: n8nId, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    step: { type: 'string', pattern: '^[a-z][a-z0-9._-]{0,63}$' }, reporterId: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
    mode: { enum: ['observe', 'control', 'govern'] }, actionType: { type: 'string', pattern: ACTION_TYPE_PATTERN_SOURCE, maxLength: 100 },
  },
};
const mapping = {
  type: 'object', additionalProperties: false, required: ['name', 'reporterId', 'reference', 'title', 'fields'],
  properties: {
    name: label, reporterId: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE }, reference: field, title: field, source: field,
    fields: { type: 'array', uniqueItems: true, maxItems: 8, items: field },
    write: {
      type: 'object', additionalProperties: false, required: ['step', 'amount', 'revision', 'threshold', 'timeoutMinutes'],
      properties: { step: label, amount: field, revision: field, threshold: { type: 'number', minimum: 0, maximum: 1e12 },
        timeoutMinutes: { type: 'integer', minimum: 1, maximum: 10080 } },
    },
  },
};

export const workflowRoutes: FastifyPluginAsync = async api => {
  const admin = { onRequest: requireRole('admin') };
  const reporter = { onRequest: requireAgent() };
  const params = ID_PARAMS;
  const worker = { onRequest: requireAgent('work') };
  api.get('/workflow-steps', admin, request => servicesOf(request).workflowSteps.overview());
  api.post('/workflow-steps/discover', admin, request => servicesOf(request).workflowSteps.discover());
  api.post<{ Body: StepSelectionInput }>('/workflow-steps', { ...admin, schema: { body: selection } }, request =>
    servicesOf(request).workflowSteps.select(request.body, actorOf(humanOf(request).user)));
  for (const operation of ['activate', 'disconnect'] as const) {
    api.post<{ Params: IdParams; Body: { version: number } }>('/workflow-steps/:id/' + operation, {
      ...admin, schema: { params, body: {
        type: 'object', additionalProperties: false, required: ['version'], properties: { version: counter },
      } },
    }, request => servicesOf(request).workflowSteps[operation](request.params.id, request.body.version, actorOf(humanOf(request).user)));
  }
  api.post<{ Params: IdParams }>('/workflow-steps/:id/probe', { ...worker, schema: { params } }, request =>
    servicesOf(request).workflowSteps.probe(request.params.id, agentCallerOf(request)));
  api.post<{ Params: IdParams; Body: StepStart }>('/workflow-steps/:id/start', {
    ...worker, schema: { params, body: {
      type: 'object', additionalProperties: false, required: ['workflow', 'execution', 'externalRef', 'title'],
      properties: { execution: { type: 'string', pattern: '^[0-9]{1,30}$' }, workflow: n8nId, requestRevision: counter,
        externalRef: { type: 'string', minLength: 1, maxLength: 300 }, title: { type: 'string', minLength: 1, maxLength: 500 } },
    } },
  }, request => servicesOf(request).workflowSteps.start(request.params.id, request.body, agentCallerOf(request)));
  api.get('/workflows', admin, request => servicesOf(request).workflows.list());
  api.post<{ Body: WorkflowMapping }>('/workflows', { ...admin, schema: { body: mapping } }, request =>
    servicesOf(request).workflows.create(request.body, actorOf(humanOf(request).user)));
  for (const operation of ['disconnect', 'reconnect']) {
    api.post<{ Params: IdParams }>('/workflows/:id/' + operation, { ...admin, schema: { params } }, request =>
      servicesOf(request).workflows.disconnect(request.params.id, actorOf(humanOf(request).user), operation === 'reconnect'));
  }
  api.post<{ Params: IdParams }>('/workflows/:id/enable', { ...admin, schema: { params } }, request =>
    servicesOf(request).workflows.enable(request.params.id, actorOf(humanOf(request).user)));
  api.post<{ Params: IdParams; Body: NonNullable<WorkflowMapping['write']> }>('/workflows/:id/add-approval',
    { ...admin, schema: { params, body: mapping.properties.write } }, request =>
      servicesOf(request).workflows.addApproval(request.params.id, request.body, actorOf(humanOf(request).user)));
  api.post<{ Params: IdParams }>('/workflows/:id/probe', { ...reporter, schema: { params } }, request =>
    servicesOf(request).workflows.probe(request.params.id, agentCallerOf(request)));
  api.post<{ Params: IdParams; Body: WorkflowStart }>('/workflows/:id/start', {
    ...reporter, schema: { params, body: {
      type: 'object', additionalProperties: false, required: ['execution', 'workflow', 'data'],
      properties: { execution: { type: 'string', pattern: '^[0-9]{1,30}$' },
        workflow: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' }, data: { type: 'object', maxProperties: 13 } },
    } },
  }, request => servicesOf(request).workflows.start(request.params.id, request.body, agentCallerOf(request)));
  api.post<{ Params: IdParams; Body: WorkflowReport }>('/workflows/:id/report', {
    ...reporter, schema: { params, body: {
      type: 'object', additionalProperties: false, required: ['runId', 'event', 'sequence'],
      properties: { runId: UUID, event: { enum: WORKFLOW_EVENTS }, sequence: { type: 'integer', minimum: 2, maximum: 2147483647 } },
    } },
  }, request => servicesOf(request).workflows.report(request.params.id, request.body, agentCallerOf(request)));
  api.post<{ Params: IdParams; Body: { runId: string } }>('/workflows/:id/propose', {
    ...reporter, schema: { params, body: { type: 'object', additionalProperties: false, required: ['runId'], properties: { runId: UUID } } },
  }, request => servicesOf(request).workflows.propose(request.params.id, request.body.runId, agentCallerOf(request)));
  api.post<{ Params: IdParams }>('/actions/:id/test-receipt', { ...reporter, schema: { params } }, request =>
    servicesOf(request).workflows.receipt(request.params.id, agentCallerOf(request)));
};
