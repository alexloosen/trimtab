import type { WorkflowStep } from '@trimtab/core';
import { isAgentId, isTenantId } from '@trimtab/core/domain';
import { apiBase, graph } from './workflow-template.ts';

export const workerSteps = {
  check: 'Check credential',
  claim: 'Claim ticket step',
  report: 'Report activity',
  propose: 'Propose action',
  outcome: 'Read outcome',
} as const;

export type WorkerStep = keyof typeof workerSteps;
type InputType = 'string' | 'number' | 'object';

const fields: Record<Exclude<WorkerStep, 'check'>, Record<string, InputType>> = {
  claim: { externalRef: 'string', title: 'string', step: 'string', requestRevision: 'number',
    execution: 'string', workflow: 'string', source: 'object' },
  report: { run: 'object', sequence: 'number', status: 'string', stage: 'string', reportedAgent: 'string' },
  propose: { run: 'object', proposalKey: 'string', type: 'string', target: 'object', payload: 'object', reason: 'string' },
  outcome: { actionId: 'string' },
};

const instructions: Record<WorkerStep, string> = {
  check: 'Run manually. Confirm the reporter before assigning this credential to the helpers. This check creates no work.',
  claim: 'Map execution and workflow from the parent IDs as strings. Use a stable ticket reference and a positive revision. Supply source only for known queue rules. Continue only on outcome = start with a run.',
  report: 'Pass the run from the claim. Start at sequence 2. Use running, waiting, succeeded, failed or cancelled. Report an agent only while it is actually working.',
  propose: 'Pass the run and a stable proposalKey per intended write. Keep the same inputs on retry. Trimtab handles delivery. Never run the original write as well.',
  outcome: 'Pass the id from Propose action. Wait and check again while pending. Require a matching actionId and executed status before reporting success.',
};

const uuid = (field: string) => `typeof ${field} === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(${field})`;

function validInput(kind: Exclude<WorkerStep, 'check'>) {
  if (kind === 'claim') return [
    "typeof $json.externalRef === 'string' && $json.externalRef.trim().length > 0 && $json.externalRef.trim() === $json.externalRef",
    "typeof $json.title === 'string' && $json.title.trim().length > 0",
    "typeof $json.step === 'string' && /^[a-z][a-z0-9._-]{0,63}$/.test($json.step) && !$json.step.startsWith('workflow.')",
    'Number.isInteger($json.requestRevision) && $json.requestRevision > 0 && $json.requestRevision <= 2147483647',
    "typeof $json.execution === 'string' && /^[0-9]{1,120}$/.test($json.execution)",
    "typeof $json.workflow === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test($json.workflow)",
  ].join(' && ');
  if (kind === 'outcome') return uuid('$json.actionId');
  const run = uuid('$json.run?.caseId') + ' && ' + uuid('$json.run?.externalRunId');
  return kind === 'report' ? run + ' && Number.isInteger($json.sequence) && $json.sequence >= 2'
    : run + " && typeof $json.proposalKey === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test($json.proposalKey)";
}

/** Each child receives selected inputs from a parent. Never substitute the child execution ID for the parent. */
export function workerTemplate(kind: WorkerStep, address: string, tenant: string, reporter: string) {
  if (!isTenantId(tenant) || !isAgentId(reporter)) throw new Error('Choose a tenant and reporting agent.');
  const api = apiBase(address);
  const identity = tenant + '/' + reporter;
  const { node, link, http, branch, flow } = graph('Trimtab · ' + workerSteps[kind] + ' · ' + identity, identity);
  const inputs = 'Worker inputs';
  const input = "$('Worker inputs').first().json";
  const fail = (label: string, x: number, message: string) =>
    node(label, 'stopAndError', 1, x, 1, { errorType: 'errorMessage', errorMessage: message });
  node('Instructions', 'stickyNote', 1, 0, -1, { width: 670, height: 185, content:
    '### ' + identity + '\nUse the same Header Auth credential on every HTTP node. One item per call. ' + instructions[kind] });
  const check = http('Verify worker', 2, 0, api + '/external-runs/capabilities', undefined, 'GET');
  if (kind === 'check') {
    link(node('Run manually', 'manualTrigger', 1, 0, 0, {}), check);
  } else {
    const trigger = node(inputs, 'executeWorkflowTrigger', 1.1, 0, 0, {
      inputSource: 'workflowInputs',
      workflowInputs: { values: Object.entries(fields[kind]).map(([name, type]) => ({ name, type })) },
    });
    const guard = branch('One valid item?', 1, 0, '$input.all().length === 1 && ' + validInput(kind));
    link(trigger, guard);
    link(guard, check);
    link(guard, fail('Invalid inputs', 2, 'Check the parent mapping and send exactly one item.'), 1);
  }
  const verified = branch('Worker matches?', 3, 0,
    `$json.version === 2 && $json.stepClaims === 1 && $json.proposalKeys === 1 && $json.reporterId === ${JSON.stringify(reporter)}`);
  link(check, verified);
  link(verified, fail('Check setup', 4, 'Check the Trimtab version and the selected agent credential.'), 1);
  const run = input + '.run';
  switch (kind) {
    case 'check':
      link(verified, node('Credential verified', 'noOp', 1, 4, 0, {}));
      break;
    case 'claim': {
      const open = http('Find or open ticket', 4, 0, api + '/cases',
        `{externalRef: ${input}.externalRef, title: ${input}.title, source: 'n8n'}`);
      const execution = `'n8n:' + ${input}.execution`;
      const claim = http('Request grant', 5, 0, '=' + api + '/cases/{{ $json.id }}/external-claims',
        `{step: ${input}.step, requestRevision: ${input}.requestRevision, attempt: 1, executionId: ${execution},
          workflowId: ${input}.workflow, source: ${input}.source?.scheduler ? ${input}.source : undefined}`);
      const result = node('Return grant', 'set', 3.4, 6, 0, { mode: 'raw', options: {},
        jsonOutput: `={{ JSON.stringify($json.outcome === 'start' && $json.externalRunId ?
          {outcome: 'start', run: {caseId: $('Find or open ticket').first().json.id, externalRunId: $json.externalRunId,
            executionId: ${execution}, workflowId: ${input}.workflow} } :
          {outcome: ['already_running','already_completed'].includes($json.outcome) ? $json.outcome : 'needs_reconciliation'}) }}` });
      link(verified, open);
      link(open, claim);
      link(claim, result);
      break;
    }
    case 'report':
      link(verified, http('Report activity', 4, 0, `=${api}/cases/{{ ${run}.caseId }}/external-runs`,
        `{executionId: ${run}.executionId, externalRunId: ${run}.externalRunId, details: {workflowId: ${run}.workflowId},
          attempt: 1, sequence: ${input}.sequence, status: ${input}.status, stage: ${input}.stage,
          reportedAgent: ${input}.reportedAgent || undefined}`));
      break;
    case 'propose':
      link(verified, http('Propose action', 4, 0, api + '/actions',
        `{caseId: ${run}.caseId, externalRunId: ${run}.externalRunId, proposalKey: ${input}.proposalKey,
          type: ${input}.type, target: ${input}.target, payload: ${input}.payload, reason: ${input}.reason}`));
      break;
    case 'outcome':
      link(verified, http('Read outcome', 4, 0, `=${api}/actions/{{ ${input}.actionId }}/outcome`, undefined, 'GET'));
      break;
  }
  return flow;
}

type SelectedStep = Pick<WorkflowStep, 'id' | 'workflowId' | 'step' | 'reporterId' | 'mode'>;

/** Only this entry point varies by mapping. Reporting and action helpers accept the same run as a normal claim. */
export function stepTemplate(step: SelectedStep, address: string, tenant: string, check: boolean) {
  if (!isTenantId(tenant) || !isAgentId(step.reporterId) || !/^[a-f0-9-]{36}$/.test(step.id) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(step.workflowId) || !/^[a-z][a-z0-9._-]{0,63}$/.test(step.step)) {
    throw new Error('Choose a valid workflow connection.');
  }
  const endpoint = apiBase(address) + '/workflow-steps/' + step.id;
  const identity = tenant + '/' + step.reporterId;
  const { node, link, http, branch, flow } = graph('Trimtab · ' + (check ? 'Check ' : '') + step.step + ' · ' + identity, identity);
  const observe = step.mode === 'observe';
  const instruction = check ? 'Run manually after wiring the parent. Activate in Trimtab after verification.'
    : observe ? 'Record one observation. This never grants permission to start a worker.'
    : 'Continue only on outcome = start with a run. Reuse that run for reports. Send governed writes through Trimtab only.';
  node('Instructions', 'stickyNote', 1, 0, -1, { width: 670, height: 185, content:
    '### ' + identity + ' · ' + step.step + '\nUse the assigned Header Auth credential. ' + instruction });
  if (check) {
    link(node('Run manually', 'manualTrigger', 1, 0, 0, {}), http('Verify step', 1, 0, endpoint + '/probe'));
  } else {
    const names = ['externalRef', 'title', 'workflow', 'execution', ...(observe ? [] : ['requestRevision'])];
    const trigger = node('Parent inputs', 'executeWorkflowTrigger', 1.1, 0, 0, {
      inputSource: 'workflowInputs',
      workflowInputs: { values: names.map(name => ({ name, type: name === 'requestRevision' ? 'number' : 'string' })) },
    });
    const valid = branch('Selected parent?', 1, 0, '$input.all().length === 1 && $json.workflow === ' + JSON.stringify(step.workflowId));
    link(trigger, valid);
    link(valid, node('Check parent', 'stopAndError', 1, 2, 1, {
      errorType: 'errorMessage', errorMessage: 'Pass one ticket and the selected parent workflow ID.',
    }), 1);
    link(valid, http(observe ? 'Record observation' : 'Request grant', 2, 0, endpoint + '/start',
      '{' + names.map(name => name + ': $json.' + name).join(', ') + '}'));
  }
  return flow;
}
