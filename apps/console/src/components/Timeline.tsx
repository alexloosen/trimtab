import type { Action, AuditEntry, JsonObject } from '@trimtab/core';
import { commitsIn, isAgentRuntime, RUNTIME_NAMES } from '@trimtab/core/domain';
import { Commits } from './Commits.tsx';
import { Fields } from './ActionFields.tsx';
import { ActorName, Hash, Time } from './values.tsx';

/** The commits an executed step made, from the result it recorded (ADR 0027). */
function commitsOf(entry: AuditEntry, actions: Map<string, Action>) {
  if (entry.eventType !== 'action.executed') return [];
  const result = entry.payload.result ?? actions.get(entry.subject.id)?.execution?.result;
  return typeof result === 'object' && result !== null && !Array.isArray(result) ? commitsIn(result as JsonObject) : [];
}

function pullRequest(entry: AuditEntry): string {
  return `${String(entry.payload.repo)}#${String(entry.payload.number)}`;
}

/** " with Codex CLI (OpenAI), gpt-5-codex", from an entry that records what a run works with (ADR 0028). */
function worksWith(entry: AuditEntry): string {
  const { runtime, model } = entry.payload;
  if (typeof runtime !== 'string' || !isAgentRuntime(runtime)) return '';
  return ` with ${RUNTIME_NAMES[runtime]}${typeof model === 'string' ? `, ${model}` : ''}`;
}

function viaEmail(entry: AuditEntry): string {
  return entry.payload.channel === 'email' ? ' by mail reply' : '';
}

/** One sentence per audit entry, e.g. "policy-engine rated mail.send T2 → queue". */
export function describeEntry(entry: AuditEntry, actions: Map<string, Action>): string {
  const action = entry.subject.type === 'action' ? actions.get(entry.subject.id) : undefined;
  const type = action?.type ?? (typeof entry.payload.type === 'string' ? entry.payload.type : 'an action');
  switch (entry.eventType) {
    case 'case.opened':
      return `opened the case “${String(entry.payload.title)}”`;
    case 'message.received':
      return `received a mail from ${String(entry.payload.from)}: “${String(entry.payload.subject)}”`;
    case 'message.sent':
      return `sent a mail to ${(entry.payload.to as string[] | undefined)?.join(', ') ?? 'unknown'}: “${String(entry.payload.subject)}”`;
    case 'action.proposed':
      return `proposed ${type}`;
    case 'action.evaluated':
      return `rated ${type} ${String(entry.payload.tier)} → ${String(entry.payload.decision)}`;
    case 'action.amended':
      return `changed ${type} before deciding`;
    case 'action.approval_recorded':
      return `gave the first of two approvals for ${type}`;
    case 'action.approved':
      return `approved ${type}${viaEmail(entry)}`;
    case 'action.rejected':
      return `rejected ${type}${viaEmail(entry)}`;
    case 'approval.requested':
      return `asked ${String(entry.payload.userId)} by mail to decide on ${type}`;
    case 'approval.reply_refused':
      return `ignored a mail reply from ${String(entry.payload.from)}: ${String(entry.payload.reason)}`;
    case 'action.executing':
      return entry.payload.retry === true ? `retried ${type} (attempt ${String(entry.payload.attempt)})` : `started ${type}`;
    case 'action.executed': {
      const result = (entry.payload.result ?? action?.execution?.result) as { summary?: unknown; simulated?: unknown } | null;
      const what = typeof result?.summary === 'string' ? result.summary : 'done';
      return `executed ${type}: ${what}${result?.simulated === true ? ' (simulated)' : ''}`;
    }
    case 'action.failed':
      return `could not execute ${type}: ${String(entry.payload.error ?? action?.execution?.error ?? 'See action details')}`;
    case 'action.reconciling':
      return `checked the original ${type} attempt for a receipt`;
    case 'action.reconciled':
      return `recorded the effect of ${type} as ${String(entry.payload.outcome)}. ${String(entry.payload.note)}`;
    case 'callback.unconfirmed':
      return `could not confirm workflow resumption for ${type}`;
    case 'followup.failed':
      return `could not complete ${String(entry.payload.kind).replaceAll('_', ' ')} for ${type}`;
    case 'followup.recovered':
      return `completed ${String(entry.payload.kind).replaceAll('_', ' ')} for ${type} on retry`;
    case 'agent.run_requested': {
      const trigger = entry.payload.trigger as { rule?: unknown } | null | undefined;
      return `asked agent ${String(entry.payload.agentId)} to work on the case${worksWith(entry)}${trigger ? ` (rule ${String(trigger.rule)})` : ''}`;
    }
    case 'case.note':
      return 'left a steering note';
    case 'pipeline.paused':
      return 'paused the case’s pipeline';
    case 'pipeline.resumed':
      return 'resumed the case’s pipeline';
    case 'pipeline.trigger_skipped':
      return `did not start rule ${String(entry.payload.rule)}: ${String(entry.payload.reason)}`;
    case 'agent.run_started':
      return `started agent ${String(entry.payload.agentId)} with a token for this case`;
    case 'external_step.held':
    case 'external_step.resumed':
      return `${entry.eventType === 'external_step.held' ? 'paused' : 'resumed'} new starts for ${String(entry.payload.step)}. ${String(entry.payload.reason)}`;
    case 'external_run.reported': {
      const { reportedAgent, stage, status, skipReason, attempt } = entry.payload;
      const who = typeof reportedAgent === 'string' ? reportedAgent : 'workflow';
      const reason = typeof skipReason === 'string' ? ` (${skipReason.replaceAll('_', ' ')})` : '';
      return `reported external ${who} · ${String(status)}${reason}${stage ? ' · ' + String(stage) : ''} · attempt ${String(attempt)}`;
    }
    case 'agent.run_finished':
      return `saw the ${String(entry.payload.agentId)} run end: ${String(entry.payload.status).replace('_', ' ')}${typeof entry.payload.costUsd === 'number' ? ` (${entry.payload.costUsd.toFixed(2)} USD)` : ''}`;
    case 'pull_request.tracked':
      return `watches pull request ${pullRequest(entry)} on GitHub`;
    case 'pull_request.comment':
      return `saw ${String(entry.payload.author)} comment on ${pullRequest(entry)}`;
    case 'pull_request.review':
      return `saw ${String(entry.payload.author)} review ${pullRequest(entry)}`;
    case 'pull_request.merged':
      return `saw ${String(entry.payload.author)} merge ${pullRequest(entry)}`;
    case 'pull_request.closed':
      return `saw ${pullRequest(entry)} closed without merging`;
    case 'agent.registered':
      return `registered agent ${entry.subject.id}`;
    case 'agent.assigned':
      return `set agent ${entry.subject.id} to work${worksWith(entry)}`;
    case 'agent.paused':
      return `paused agent ${entry.subject.id}`;
    case 'agent.resumed':
      return `resumed agent ${entry.subject.id}`;
    case 'agent.token_rotated':
      return `issued a new token for agent ${entry.subject.id}`;
    default:
      return entry.eventType;
  }
}

/** A case's history straight from the audit log, newest first, with the commits each step made. */
export function Timeline({ entries, actions }: { entries: AuditEntry[]; actions: Map<string, Action> }) {
  return (
    <ol className="timeline">
      {entries.map((entry) => (
        <li key={entry.seq} className={`timeline-item event-${entry.eventType.replace('.', '-')}`}>
          <span className="timeline-dot" aria-hidden="true" />
          <div className="timeline-body">
            <p>
              <ActorName actor={entry.actor} /> {describeEntry(entry, actions)}
              {entry.eventType === 'action.evaluated' && typeof entry.payload.reason === 'string' && (
                <span className="muted"> — {entry.payload.reason}</span>
              )}
              {typeof entry.payload.comment === 'string' && <span className="muted"> — “{entry.payload.comment}”</span>}
            </p>
            <details>
              <summary>Event details</summary>
              <Commits commits={commitsOf(entry, actions)} />
              <Fields value={entry.payload} />
            </details>
            <p className="muted small">
              <Time iso={entry.occurredAt} /> · #{entry.seq}
              {entry.policyVersion && (
                <>
                  {' '}
                  · <code>{entry.policyVersion}</code>
                </>
              )}{' '}
              · <Hash value={entry.hash} />
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
