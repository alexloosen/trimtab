import { actorOf, AGENT_ID_PATTERN_SOURCE, WORKFLOW_EVENTS, type WorkflowMapping } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { WorkflowReport, WorkflowStart } from '../services/workflow-service.ts';
import { agentCallerOf, humanOf, requireAgent, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, UUID, type IdParams } from './schemas.ts';

const field = { type: 'string', minLength: 1, maxLength: 48 };
const label = { type: 'string', minLength: 1, maxLength: 80 };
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
