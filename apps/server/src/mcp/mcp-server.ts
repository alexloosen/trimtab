import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  NotFoundError,
  ValidationError,
  VERIFICATION_KINDS,
  VERIFICATION_STATUSES,
  type Action,
  type Agent,
  type AgentRun,
  type JsonObject,
  type VerificationCheckItem,
  type VerificationDiffStats,
  type VerificationKind,
  type VerificationScreenshot,
  type VerificationStatus,
} from '@trimtab/core';
import type { ActionTypeSpec } from '@trimtab/connectors';
import { evaluate, isGranted, matchesActionType, type Policy } from '@trimtab/policy';
import { assertMayOpenCase, assertRunScope, type Services } from '../services/index.ts';

export interface McpOptions {
  /**
   * After proposing an action the policy approves on its own, wait this long for the executor,
   * so the agent gets the result in the same call. 0 returns at once.
   */
  executionWaitMs: number;
}

export const DEFAULT_MCP_OPTIONS: McpOptions = { executionWaitMs: 5000 };

const UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const POLL_MS = 200;

/** `mail.send` → `mail_send`: tool names may not contain dots in every client. */
export function toolNameFor(actionType: string): string {
  return actionType.replaceAll('.', '_');
}

/** " Only for branch agent/*." when the agent's capabilities restrict the target, else "". */
function targetLimits(policy: Policy, agent: Agent, type: string): string {
  const grants = policy.agents?.[agent.id]?.may.filter((c) => matchesActionType(c.match, type)) ?? [];
  if (grants.length === 0 || grants.some((c) => Object.keys(c.target).length === 0)) return '';
  const options = grants.map((c) => Object.entries(c.target).map(([field, pattern]) => `${field} ${pattern}`).join(', '));
  return ` You may use it only for ${options.join(' or ')}.`;
}

function actionTool(spec: ActionTypeSpec, services: Services, policy: Policy, agent: Agent): Tool {
  // Rated for this agent, so rules for it apply; without a target, rules for some targets don't, so
  // the description says what happens in general. Only granted tools are offered (see below).
  const rating = evaluate(policy, { type: spec.type, agentId: agent.id, reversible: services.actions.reversible(spec.type) });
  const handling =
    rating.decision === 'allow'
      ? 'runs at once'
      : rating.decision === 'queue'
        ? 'waits for a human to approve it'
        : 'is refused by the current policy';
  return {
    name: toolNameFor(spec.type),
    description:
      `${spec.description} Proposes the action "${spec.type}" to Trimtab. ` +
      `Policy: ${rating.tier}, ${handling} (${rating.reason}).${targetLimits(policy, agent, spec.type)} ` +
      'Every call is recorded in the audit log under your agent id.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['caseId', 'reason', 'target', 'payload'],
      properties: {
        caseId: { type: 'string', pattern: UUID_PATTERN, description: 'The case this action belongs to (see open_case).' },
        reason: { type: 'string', minLength: 1, maxLength: 4000, description: 'Why you want to do this. A human reads it before approving.' },
        target: spec.target,
        payload: spec.payload,
        compensation: { type: 'object', description: 'How to undo the action, if it can be undone.' },
      },
    },
  };
}

const STATUS_TOOLS: Tool[] = [
  {
    name: 'open_case',
    description: 'Open a case for a new request (e.g. a customer email). Every action belongs to a case.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['title'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 500 },
        source: { type: 'string', minLength: 1, maxLength: 200, description: 'Where the request came from, e.g. "mail".' },
        externalRef: {
          type: 'string',
          minLength: 1,
          maxLength: 300,
          description: 'What the case stands for elsewhere, e.g. "clickup:86c1abcd". If a case has it already, that case is returned instead of a new one.',
        },
        url: { type: 'string', pattern: '^https?://', maxLength: 2000, description: 'Where people find it, e.g. the ticket page.' },
        description: { type: 'string', maxLength: 20000, description: 'Optional initial task brief stored as the first message on the case.' },
      },
    },
  },
  {
    name: 'action_status',
    description: 'Check one of your actions: whether it is waiting for approval, approved, executed (with the result), rejected or failed.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['actionId'],
      properties: { actionId: { type: 'string', pattern: UUID_PATTERN } },
    },
  },
  {
    name: 'case_messages',
    description:
      "Read a case's conversation: every email the customer sent and every reply, oldest first, with sender, date and text. " +
      'Read it before writing to the customer.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['caseId'],
      properties: { caseId: { type: 'string', pattern: UUID_PATTERN } },
    },
  },
  {
    name: 'case_pull_requests',
    description:
      "Read a case's pull requests and what happened to them on GitHub: comments, reviews (with their verdict), merge or close, oldest first. " +
      'Read it before answering review feedback.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['caseId'],
      properties: { caseId: { type: 'string', pattern: UUID_PATTERN } },
    },
  },
  {
    name: 'case_actions',
    description: 'List all actions of a case, by every agent, with their status. Use it to see what has happened so far.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['caseId'],
      properties: { caseId: { type: 'string', pattern: UUID_PATTERN } },
    },
  },
  {
    name: 'report_verification',
    description:
      'Attach structured verification evidence (test/lint/typecheck results, diff stats, touched paths, preview URL, or UI screenshots) to the case so reviewers and policy rules can verify your work.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['caseId', 'kind', 'status', 'summary'],
      properties: {
        caseId: { type: 'string', pattern: UUID_PATTERN },
        kind: { type: 'string', enum: [...VERIFICATION_KINDS] },
        status: { type: 'string', enum: [...VERIFICATION_STATUSES] },
        summary: { type: 'string', minLength: 1, maxLength: 2000 },
        headSha: { type: 'string', pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' },
        touchedPaths: { type: 'array', items: { type: 'string' }, maxItems: 500 },
        checks: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            required: ['name', 'status'],
            properties: {
              name: { type: 'string' },
              status: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
              command: { type: 'string' },
              durationMs: { type: 'number' },
              output: { type: 'string' },
            },
          },
        },
        diffStats: {
          type: 'object',
          required: ['filesChanged', 'additions', 'deletions'],
          properties: {
            filesChanged: { type: 'integer', minimum: 0 },
            additions: { type: 'integer', minimum: 0 },
            deletions: { type: 'integer', minimum: 0 },
          },
        },
        previewUrl: { type: 'string', pattern: '^https?://', maxLength: 2000 },
        screenshots: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            required: ['label'],
            properties: {
              label: { type: 'string' },
              url: { type: 'string' },
              dataUrl: { type: 'string' },
            },
          },
        },
      },
    },
  },
];

const GIT_COMMIT_TOOL: Tool = {
  name: 'git_commit',
  description:
    'Stage and commit changes in your local workspace branch and return the full commit SHA. ' +
    'Use this instead of writing to `.git` directly in sandboxed runs. Nothing leaves the machine until you propose `git_push`.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['caseId', 'message'],
    properties: {
      caseId: { type: 'string', pattern: UUID_PATTERN, description: 'The case this commit belongs to.' },
      message: { type: 'string', minLength: 1, maxLength: 4000, description: 'Concise commit message explaining what and why.' },
      paths: {
        type: 'array',
        maxItems: 500,
        items: { type: 'string', minLength: 1, maxLength: 500 },
        description: 'Optional relative paths to stage; omit to stage all workspace changes.',
      },
    },
  },
};

/** What an agent needs to know about an action, without the bookkeeping fields. */
function summarize(action: Action): JsonObject {
  return {
    id: action.id,
    revision: action.revision,
    type: action.type,
    agentId: action.agentId,
    status: action.status,
    riskTier: action.riskTier,
    riskReason: action.riskReason,
    target: action.target,
    payload: action.payload,
    decidedBy: action.decision ? `${action.decision.by.type}:${action.decision.by.id}` : null,
    decisionComment: action.decision?.comment ?? null,
    // A person's amendment: what the agent proposed and what is now carried out instead.
    amendment: action.amendment
      ? {
          by: `${action.amendment.by.type}:${action.amendment.by.id}`,
          comment: action.amendment.comment,
          proposed: action.amendment.original,
          amended: { target: action.target, payload: action.payload },
        }
      : null,
    result: action.execution?.result ?? null,
    error: action.execution?.error ?? null,
  };
}

/** Human- and agent-readable summary block for one action in `case_actions`. */
function formatActionLine(a: Action): string {
  const parts = [`- ${a.type} by ${a.agentId}: ${a.status}${a.riskTier ? ` (${a.riskTier})` : ''} [${a.id}]`];
  if (a.decision?.comment) {
    parts.push(`  Decision comment (${a.decision.by.id}): ${a.decision.comment}`);
  }
  if (a.type === 'plan.propose') {
    parts.push(`  Plan revision: ${a.revision}`);
    if (typeof a.payload.summary === 'string') parts.push(`  Summary: ${a.payload.summary}`);
    if (typeof a.payload.plan === 'string') parts.push(`  Plan:\n${a.payload.plan}`);
    if (Array.isArray(a.payload.plannedPaths) && a.payload.plannedPaths.length > 0) {
      parts.push(`  Planned paths: ${a.payload.plannedPaths.map(String).join(', ')}`);
    }
    if (Array.isArray(a.payload.tasks) && a.payload.tasks.length > 0) {
      parts.push(`  Tasks:\n${a.payload.tasks.map((item, i) => `  ${i + 1}. ${String(item)}`).join('\n')}`);
    }
    if (Array.isArray(a.payload.acceptanceCriteria) && a.payload.acceptanceCriteria.length > 0) {
      parts.push(
        `  Acceptance criteria:\n${a.payload.acceptanceCriteria.map((item, i) => `  ${i + 1}. ${String(item)}`).join('\n')}`,
      );
    }
    if (Array.isArray(a.payload.assumptions) && a.payload.assumptions.length > 0) {
      parts.push(`  Assumptions:\n${a.payload.assumptions.map((item) => `  - ${String(item)}`).join('\n')}`);
    }
    if (Array.isArray(a.payload.outOfScope) && a.payload.outOfScope.length > 0) {
      parts.push(`  Out of scope:\n${a.payload.outOfScope.map((item) => `  - ${String(item)}`).join('\n')}`);
    }
    if (Array.isArray(a.payload.guidelineChecks) && a.payload.guidelineChecks.length > 0) {
      const lines = a.payload.guidelineChecks
        .filter((item): item is JsonObject => typeof item === 'object' && item !== null && !Array.isArray(item))
        .map((item) => {
          const note = typeof item.note === 'string' && item.note.trim() ? ` — ${item.note.trim()}` : '';
          return `  - [${String(item.status ?? 'na')}] ${String(item.guideline ?? '')}${note}`;
        });
      if (lines.length > 0) parts.push(`  Guideline checks:\n${lines.join('\n')}`);
    }
  } else if (a.type === 'plan.review') {
    if (typeof a.payload.verdict === 'string') parts.push(`  Verdict: ${a.payload.verdict}`);
    if (typeof a.payload.summary === 'string') parts.push(`  Summary: ${a.payload.summary}`);
    if (Array.isArray(a.payload.findings) && a.payload.findings.length > 0) {
      parts.push(`  Findings:\n${a.payload.findings.map((item) => `  - ${String(item)}`).join('\n')}`);
    }
  } else if (a.type === 'ticket.create' || a.type === 'pr.open') {
    if (typeof a.payload.title === 'string') parts.push(`  Title: ${a.payload.title}`);
    if (typeof a.payload.body === 'string' && a.payload.body.trim()) parts.push(`  Body: ${a.payload.body}`);
  } else if (a.type === 'ticket.comment' || a.type === 'issue.comment' || a.type === 'pr.comment') {
    if (typeof a.payload.body === 'string' && a.payload.body.trim()) parts.push(`  Body: ${a.payload.body}`);
  }
  if (typeof a.execution?.result?.summary === 'string') {
    parts.push(`  Result: ${a.execution.result.summary}`);
  }
  if (a.execution?.error) {
    parts.push(`  Error: ${a.execution.error}`);
  }
  return parts.join('\n');
}

/** " A person (approver) changed it before deciding: …" when the action was amended. */
function amendmentNote(action: Action): string {
  if (!action.amendment) return '';
  const comment = action.amendment.comment ? ` (“${action.amendment.comment}”)` : '';
  return ` ${action.amendment.by.id} changed it before deciding${comment}; what counts is the amended version in structuredContent.amendment.amended.`;
}

/** One sentence the agent can act on, for each state an action can be in after proposing. */
function outcome(action: Action): CallToolResult {
  const summary = summarize(action);
  const result = (text: string, isError = false): CallToolResult => ({
    content: [{ type: 'text', text: text + amendmentNote(action) }],
    structuredContent: summary,
    isError,
  });
  switch (action.status) {
    case 'executed': {
      const effect = action.execution?.result?.summary ?? 'done';
      const simulated = action.execution?.result?.simulated === true ? ' (simulated: nothing left Trimtab)' : '';
      return result(`Executed: ${String(effect)}${simulated} (action ${action.id}).`);
    }
    case 'queued':
      return result(
        `Waiting for a human to approve it (${action.riskTier}: ${action.riskReason}). Action ${action.id}. ` +
          'Do not propose it again; check later with action_status.',
      );
    case 'approved':
    case 'executing':
      return result(`Approved and being executed. Action ${action.id}; check the result with action_status.`);
    case 'rejected': {
      const by = action.decision?.by.type === 'human' ? `by ${action.decision.by.id}` : 'by the policy';
      const why = action.decision?.comment ?? action.riskReason ?? 'no reason given';
      return result(`Rejected ${by}: ${why}. Action ${action.id}.`, true);
    }
    case 'failed':
      return result(`Execution failed: ${action.execution?.error ?? 'unknown error'}. Action ${action.id}.`, true);
    default:
      return result(`Action ${action.id} is ${action.status}.`);
  }
}

function errorResult(error: unknown): CallToolResult {
  return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
}

function requireString(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || value === '') throw new ValidationError(`${name} must be a non-empty string`);
  return value;
}

function optionalString(args: Record<string, unknown>, name: string, maxLength = 300): string | null {
  const value = args[name];
  if (value === undefined) return null;
  if (typeof value !== 'string' || value === '' || value.length > maxLength) {
    throw new ValidationError(`${name} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value;
}

/** The console shows it as a link, so only web addresses. */
function optionalUrl(args: Record<string, unknown>, name: string): string | null {
  const value = optionalString(args, name, 2000);
  if (value !== null && !/^https?:\/\//.test(value)) throw new ValidationError(`${name} must start with http:// or https://`);
  return value;
}

function requireObject(args: Record<string, unknown>, name: string, optional = false): JsonObject | undefined {
  const value = args[name];
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError(`${name} must be an object`);
  return value as JsonObject;
}

/**
 * The MCP adapter (ADR 0005): one server per request, bound to the authenticated agent. Tools are
 * generated from the connector catalog and described under `policy`, the active policy when the
 * request came in; every call goes through the same services as the REST API, which rate it again.
 */
export function createMcpServer(services: Services, policy: Policy, agent: Agent, run: AgentRun | null, options: McpOptions = DEFAULT_MCP_OPTIONS): Server {
  const server = new Server({ name: 'trimtab', version: '0.1.0' }, { capabilities: { tools: {} } });
  // Only the action types the policy grants this agent become tools; the rest it never sees.
  const granted = services.actions.catalog.specs().filter((spec) =>
    services.projects.allowsActionType(spec.type) && isGranted(policy, agent.id, spec.type));
  const specs = new Map(granted.map((spec) => [toolNameFor(spec.type), spec]));

  /** The case a tool call names, which a run token limits to the run's case. */
  async function scopedCase(args: Record<string, unknown>): Promise<string> {
    const caseId = requireString(args, 'caseId');
    assertRunScope(run, caseId);
    await services.projects.agentCase(agent.id, caseId);
    return caseId;
  }

  async function waitForExecution(action: Action): Promise<Action> {
    let current = action;
    const deadline = Date.now() + options.executionWaitMs;
    while ((current.status === 'approved' || current.status === 'executing') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      current = await services.actions.get(action.id);
    }
    return current;
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const canCommit = Boolean(run && services.runs.canCommitWorkspace(run.id));
    return {
      tools: [
        ...STATUS_TOOLS,
        ...(canCommit ? [GIT_COMMIT_TOOL] : []),
        ...[...specs.values()].map((spec) => actionTool(spec, services, policy, agent)),
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      switch (request.params.name) {
        case 'open_case': {
          assertMayOpenCase(run);
          const { case: opened, created } = await services.cases.open({
            title: requireString(args, 'title'),
            source: optionalString(args, 'source'),
            externalRef: optionalString(args, 'externalRef'),
            url: optionalUrl(args, 'url'),
            description: optionalString(args, 'description', 20000),
            openedBy: { type: 'agent', id: agent.id },
          });
          const text = created ? `Case ${opened.id} opened: ${opened.title}` : `Case ${opened.id} already stands for this: ${opened.title}`;
          return { content: [{ type: 'text', text }], structuredContent: { caseId: opened.id, created } };
        }
        case 'action_status': {
          const id = requireString(args, 'actionId');
          await services.projects.authorize({ kind: 'agent', agent }, 'auditor', 'action', id);
          const action = await services.actions.get(id);
          // Agents only see the status of their own actions; others' look the same as missing ones.
          if (action.agentId !== agent.id) throw new NotFoundError('Action', action.id);
          return outcome(action);
        }
        case 'case_messages': {
          const messages = await services.messages.ofCase(await scopedCase(args));
          const text = messages
            .map((m) => `--- ${m.direction === 'in' ? 'From' : 'To'} ${m.direction === 'in' ? m.from.address : m.to.join(', ')}, ${m.sentAt}\nSubject: ${m.subject}\n\n${m.text}`)
            .join('\n\n');
          return {
            content: [{ type: 'text', text: text || 'No messages in this case.' }],
            structuredContent: { messages },
          };
        }
        case 'case_pull_requests': {
          const pulls = await services.pullRequests.ofCase(await scopedCase(args));
          const text = pulls
            .map((pull) =>
              [
                `--- ${pull.repo}#${pull.number} (${pull.head} → ${pull.base}), ${pull.state}: ${pull.url}`,
                ...pull.events.map((e) => `${e.occurredAt} ${e.kind} by ${e.author}${e.fromTrimtab ? ' (an agent, through Trimtab)' : ''}${e.body ? `: ${e.body}` : ''}`),
              ].join('\n'),
            )
            .join('\n\n');
          return {
            content: [{ type: 'text', text: text || 'No pull requests in this case.' }],
            structuredContent: { pullRequests: pulls },
          };
        }
        case 'case_actions': {
          const actions = await services.cases.actionsOf(await scopedCase(args));
          const lines = actions.map(formatActionLine);
          return {
            content: [{ type: 'text', text: lines.length > 0 ? lines.join('\n') : 'No actions yet.' }],
            structuredContent: { actions: actions.map(summarize) },
          };
        }
        case 'report_verification': {
          const caseId = await scopedCase(args);
          const kind = requireString(args, 'kind') as VerificationKind;
          const status = requireString(args, 'status') as VerificationStatus;
          if (!(VERIFICATION_KINDS as readonly string[]).includes(kind)) throw new ValidationError(`Invalid kind "${kind}"`);
          if (!(VERIFICATION_STATUSES as readonly string[]).includes(status)) throw new ValidationError(`Invalid status "${status}"`);
          const summary = requireString(args, 'summary');
          const headSha = optionalString(args, 'headSha', 64);
          const touchedPaths = Array.isArray(args.touchedPaths)
            ? args.touchedPaths.filter((item): item is string => typeof item === 'string')
            : [];
          const checks = Array.isArray(args.checks) ? (args.checks as VerificationCheckItem[]) : [];
          const diffStats =
            typeof args.diffStats === 'object' && args.diffStats !== null && !Array.isArray(args.diffStats)
              ? (args.diffStats as VerificationDiffStats)
              : null;
          const previewUrl = optionalUrl(args, 'previewUrl');
          const screenshots = Array.isArray(args.screenshots) ? (args.screenshots as VerificationScreenshot[]) : [];
          const recorded = await services.verifications.record({
            caseId,
            runId: run?.id ?? null,
            kind,
            status,
            summary,
            headSha,
            touchedPaths,
            checks,
            diffStats,
            previewUrl,
            screenshots,
            by: { type: 'agent', id: agent.id },
          });
          return {
            content: [{ type: 'text', text: `Verification (${recorded.kind}: ${recorded.status}) recorded on case ${caseId}: ${recorded.summary}` }],
            structuredContent: { verification: recorded },
          };
        }
        case 'git_commit': {
          await scopedCase(args);
          if (!run || !services.runs.canCommitWorkspace(run.id)) {
            throw new ValidationError('git_commit is only available during an active writable host run');
          }
          const message = requireString(args, 'message');
          const paths = Array.isArray(args.paths)
            ? args.paths.filter((item): item is string => typeof item === 'string')
            : undefined;
          const committed = await services.runs.commitWorkspace(run.id, { message, paths });
          return {
            content: [
              {
                type: 'text',
                text: `${committed.summary} on ${committed.branch} (${committed.repo}). Commit SHA: ${committed.commit}`,
              },
            ],
            structuredContent: {
              commit: committed.commit,
              filesChanged: committed.filesChanged,
              summary: committed.summary,
              repo: committed.repo,
              branch: committed.branch,
            },
          };
        }
      }
      const spec = specs.get(request.params.name);
      if (!spec) throw new ValidationError(`Unknown tool ${request.params.name}`);
      const proposed = await services.actions.propose({
        caseId: await scopedCase(args),
        agentId: agent.id,
        runId: run?.id ?? null,
        type: spec.type,
        target: requireObject(args, 'target')!,
        payload: requireObject(args, 'payload')!,
        reason: requireString(args, 'reason'),
        compensation: requireObject(args, 'compensation', true) ?? null,
      });
      return outcome(await waitForExecution(proposed));
    } catch (error) {
      return errorResult(error);
    }
  });

  return server;
}
