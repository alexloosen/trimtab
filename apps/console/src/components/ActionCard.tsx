import type { Action, JsonObject, PlanGuidelineCheck, PlanReviewGate, PullRequestWithEvents } from '@trimtab/core';
import { fieldsOf, isMergeType, isWorkerAction, mergeCommit, shortSha } from '@trimtab/core/domain';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { humanActionTitle } from '../lib/case-progress.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { AmendForm } from './AmendForm.tsx';
import { canAmendProposal, canWork, needsIndependentApprover, useSession } from '../lib/session.ts';
import { useToast } from './ui/Toast.tsx';
import { StatusBadge, TierBadge } from './badges.tsx';
import { PolicyChangeDiff } from './PolicyDiff.tsx';
import { ActionPullRequestPreview } from './PullRequestInspector.tsx';
import { VerificationEvidence } from './VerificationEvidence.tsx';
import { ActorName, Time } from './values.tsx';
import { ExpandableText, Fields, ProposedContent } from './ActionFields.tsx';

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
}

function guidelineChecksOf(value: unknown): PlanGuidelineCheck[] {
  if (!Array.isArray(value)) return [];
  const checks: PlanGuidelineCheck[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const guideline = text(rec.guideline);
    const status = rec.status;
    if (!guideline || (status !== 'pass' && status !== 'concern' && status !== 'na')) continue;
    const note = text(rec.note);
    checks.push({ guideline, status, ...(note ? { note } : {}) });
  }
  return checks;
}

function PlanReviewBanner({ gate }: { gate: PlanReviewGate | null }) {
  if (!gate) return null;
  if (gate.blocked) {
    return (
      <div className="plan-review-box waiting">
        <div className="plan-review-head">
          <span className="plan-check-pill warn">{gate.reviewerActive ? 'Review running' : 'Review pending'}</span>
          <strong>Automated plan review</strong>
        </div>
        <p className="small" style={{ margin: 0 }}>
          {gate.reason ?? 'Waiting for automated plan review before human approval.'}
        </p>
      </div>
    );
  }
  if (!gate.verdict) return null;
  const approved = gate.verdict === 'approve';
  return (
    <div className={`plan-review-box ${approved ? 'approved' : 'changes'}`}>
      <div className="plan-review-head">
        <span className={`plan-check-pill ${approved ? 'pass' : 'concern'}`}>
          {approved ? 'Plan review: Approved' : 'Plan review: Changes requested'}
        </span>
      </div>
      {gate.summary && (
        <p className="small" style={{ margin: 0 }}>
          {gate.summary}
        </p>
      )}
      {gate.findings.length > 0 && (
        <ul className="plan-list small">
          {gate.findings.map((finding, index) => (
            <li key={index}>{finding}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Mails are shown the way the customer would get them, policy changes as what they change;
 * everything else as the fields of target and payload.
 */
function ActionContent({
  action,
  matchedPull,
  planGate,
  unifiedPr = false,
}: {
  action: Action;
  matchedPull: PullRequestWithEvents | null;
  planGate: PlanReviewGate | null;
  unifiedPr?: boolean;
}) {
  if (isWorkerAction(action.type)) {
    const { step, requestRevision, attempt, executionId, label, version } = action.target;
    return <div className="stack-sm">
      <strong>{String(step)} · Request {String(requestRevision)} · {String(executionId)} · Attempt {String(attempt)}</strong>
      <p>{action.type === 'worker.stop'
        ? 'Ask this worker to stop at its next safe checkpoint. Pending actions can still execute.'
        : <>Release only <strong>{String(label)}</strong> at source version {String(version)}. New starts stay paused.</>}</p>
      <p className="muted small">Approval authorizes delivery. Check Current activity for confirmation from the worker.</p>
    </div>;
  }
  if (action.type === 'policy.change' && typeof action.payload.source === 'string' && typeof action.payload.replaces === 'number') {
    return (
      <>
        <TrustRampEvidence payload={action.payload} />
        <PolicyChangeDiff source={action.payload.source} replaces={action.payload.replaces} />
      </>
    );
  }
  if (action.type === 'plan.propose') {
    const summary = text(action.payload.summary);
    const plan = text(action.payload.plan);
    const tasks = stringList(action.payload.tasks);
    const plannedPaths = stringList(action.payload.plannedPaths);
    const criteria = stringList(action.payload.acceptanceCriteria);
    const assumptions = stringList(action.payload.assumptions);
    const outOfScope = stringList(action.payload.outOfScope);
    const checks = guidelineChecksOf(action.payload.guidelineChecks);
    return (
      <div className="plan-preview">
        <PlanReviewBanner gate={planGate} />
        {summary && <p className="plan-summary">{summary}</p>}
        {checks.length > 0 && (
          <div className="plan-section">
            <h4>Guideline checks</h4>
            <ul className="plan-checks">
              {checks.map((check, index) => (
                <li key={index} className={`plan-check-item ${check.status}`}>
                  <span className={`plan-check-pill ${check.status}`}>
                    {check.status === 'pass' ? 'Pass' : check.status === 'concern' ? 'Concern' : 'N/A'}
                  </span>
                  <span>
                    <strong>{check.guideline}</strong>
                    {check.note && <span className="muted"> — {check.note}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {plannedPaths.length > 0 && (
          <div className="plan-section">
            <h4>Planned paths ({plannedPaths.length})</h4>
            <div className="plan-paths">
              {plannedPaths.map((filePath) => (
                <code key={filePath} className="plan-path-chip">
                  {filePath}
                </code>
              ))}
            </div>
          </div>
        )}
        {plan && <p className="mail-body">{plan}</p>}
        {tasks.length > 0 && (
          <div className="plan-criteria">
            <h4>Implementation tasks</h4>
            <ol>
              {tasks.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ol>
          </div>
        )}
        {criteria.length > 0 && (
          <div className="plan-criteria">
            <h4>Acceptance criteria</h4>
            <ol>
              {criteria.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ol>
          </div>
        )}
        {(assumptions.length > 0 || outOfScope.length > 0) && (
          <div className="plan-meta-grid">
            {assumptions.length > 0 && (
              <div className="plan-section">
                <h4>Assumptions</h4>
                <ul className="plan-list">
                  {assumptions.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {outOfScope.length > 0 && (
              <div className="plan-section">
                <h4>Out of scope</h4>
                <ul className="plan-list">
                  {outOfScope.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
  if (action.type === 'plan.review') {
    const verdict = action.payload.verdict === 'approve' ? 'approve' : 'changes_requested';
    const summary = text(action.payload.summary);
    const findings = stringList(action.payload.findings);
    const planActionId = text(action.target.planActionId);
    return (
      <div className="plan-preview">
        <div className="plan-review-head">
          <span className={`plan-check-pill ${verdict === 'approve' ? 'pass' : 'concern'}`}>
            {verdict === 'approve' ? 'Approved' : 'Changes requested'}
          </span>
          {planActionId && (
            <span className="muted small">
              for plan <code>{planActionId.slice(0, 8)}</code>
            </span>
          )}
        </div>
        {summary && <p className="plan-summary">{summary}</p>}
        {findings.length > 0 && (
          <div className="plan-section">
            <h4>Findings</h4>
            <ul className="plan-list">
              {findings.map((finding, index) => (
                <li key={index}>{finding}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }
  if (action.type === 'mail.send' || action.type === 'mail.draft') {
    const to = text(action.target.to);
    const subject = text(action.payload.subject);
    const body = text(action.payload.body);
    if (to || subject || body) {
      return (
        <div className="mail-preview">
          <dl className="mail-headers">
            <dt>To</dt>
            <dd>{to ?? '—'}</dd>
            <dt>Subject</dt>
            <dd>{subject ?? '—'}</dd>
          </dl>
          {body && <p className="mail-body">{body}</p>}
        </div>
      );
    }
  }
  if (action.type.startsWith('clickup.triage.') && (text(action.payload.comment) || text(action.target.taskId))) {
    const taskName = text(action.target.taskName);
    const taskId = text(action.target.taskId);
    const taskUrl = text(action.target.taskUrl);
    const scopeReason = text(action.payload.scopeReason);
    const comment = text(action.payload.comment);
    return (
      <div className="triage-preview stack-sm">
        {(taskName || taskId) && (
          <div className="row small">
            <span className="muted">ClickUp ticket</span>
            {taskUrl && /^https?:\/\//i.test(taskUrl) ? (
              <a href={taskUrl} target="_blank" rel="noreferrer"><strong>{taskName ?? taskId}</strong> ↗</a>
            ) : (
              <strong>{taskName ?? taskId}</strong>
            )}
          </div>
        )}
        {scopeReason && <p className="small" style={{ margin: 0 }}>{scopeReason}</p>}
        {comment && (
          <div className="triage-comment">
            <span className="label">Ticket comment</span>
            <ExpandableText text={comment} maxChars={380} maxLines={6} label="full comment" />
          </div>
        )}
      </div>
    );
  }
  if ((isMergeType(action.type) || action.type === 'pr.comment' || action.type === 'pr.review') &&
      typeof action.target.repo === 'string' && typeof action.target.pr === 'number') {
    const method = action.type === 'pr.merge' ? text(action.payload.method) : null;
    const summary = action.type === 'github.pr.merge' ? text(action.payload.summary) : null;
    const commit = mergeCommit(action);
    const base = text(action.target.base) ?? matchedPull?.base ?? null;
    return (
      <div className="stack">
        <ActionPullRequestPreview
          caseId={action.caseId}
          repo={action.target.repo}
          prNumber={action.target.pr}
          pull={matchedPull}
          compact={!unifiedPr}
        />
        {isMergeType(action.type) ? (
          <>
            {summary && (
              <div className="merge-summary">
                <span className="label">Change summary</span>
                <ExpandableText text={summary} maxChars={360} maxLines={6} label="full summary" />
              </div>
            )}
            <p className="small muted" style={{ margin: 0 }}>
              Merge <code title={commit ?? undefined}>{commit ? shortSha(commit) : 'unknown commit'}</code>
              {base && <> into <code>{base}</code></>}
              {method && <> · method <code>{method}</code></>}
            </p>
            <VerificationEvidence caseId={action.caseId} compact />
          </>
        ) : (
          <ProposedContent target={action.target} payload={action.payload} />
        )}
      </div>
    );
  }
  return <ProposedContent target={action.target} payload={action.payload} />;
}

/** For a change the trust ramp proposed (ADR 0020): whose track record it rests on. */
function TrustRampEvidence({ payload }: { payload: JsonObject }) {
  const ramp = payload.trustRamp;
  if (typeof ramp !== 'object' || ramp === null || Array.isArray(ramp)) return null;
  const agent = text(ramp.agent);
  const evidence = Array.isArray(ramp.evidence) ? ramp.evidence.length : 0;
  if (!agent) return null;
  return (
    <p className="ramp-evidence">
      Proposed by the trust ramp: a person approved the last {evidence} <code>{text(ramp.type)}</code> of{' '}
      <a href={`#/agents/${agent}`}>{agent}</a> without changing them. <a href={`#/agents/${agent}`}>See its track record.</a>
    </p>
  );
}

function formatCompensationSuggestion(suggestion: JsonObject): string {
  const parts: string[] = [];
  for (const key of ['summary', 'description', 'how', 'note', 'plan', 'type'] as const) {
    const val = text(suggestion[key]);
    if (val) parts.push(val);
  }
  if (parts.length > 0) return parts.join(' — ');
  const readable = fieldsOf(suggestion)
    .map((field) => `${field.name}: ${field.text.replace(/\s+/g, ' ').trim()}`)
    .join(' · ');
  return readable || 'See agent note';
}

/**
 * Whether Trimtab can undo it (ADR 0017): that is the connector's, not the agent's, to say. The
 * agent's own note on undoing is shown as readable text rather than raw JSON.
 */
function Reversibility({ type, suggestion }: { type: string; suggestion: JsonObject | null }) {
  const catalog = useResource('catalog', api.catalog);
  const entry = catalog.data?.find((candidate) => candidate.type === type);
  if (!entry || entry.readOnly) return null;
  const { undo } = entry;
  return (
    <div className={undo?.restores ? 'reversibility' : 'reversibility irreversible'}>
      <p style={{ margin: 0 }}>
        <strong>Execution · {entry.mode === 'unavailable' ? 'Held until a real connector is available' : entry.mode}
          {entry.mode === 'real' && entry.connectorId && ' · ' + (entry.connectorId === 'n8n' ? 'n8n executor' : entry.connectorId)}</strong>{' '}
        {entry.mode === 'real' && entry.connectorId === 'n8n' && 'Trimtab calls this webhook after authorization to carry out the action. '}
        {!undo && 'Trimtab cannot undo this once it is carried out.'}
        {undo?.restores && `Trimtab can undo this once it is carried out: ${undo.how.charAt(0).toLowerCase()}${undo.how.slice(1)}.`}
        {undo && !undo.restores && `This can't be taken back once it is carried out, only answered: undoing ${undo.how.charAt(0).toLowerCase()}${undo.how.slice(1)}.`}
      </p>
      {suggestion && (
        <details className="small" style={{ marginTop: 4 }}>
          <summary className="muted">Agent&apos;s undo note: {formatCompensationSuggestion(suggestion)}</summary>
          <div style={{ marginTop: 6 }}>
            <Fields value={suggestion} />
          </div>
        </details>
      )}
    </div>
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function DecisionForm({
  action,
  pull,
  onEdit,
  onInspectRuns,
  enableShortcuts = false,
  reviewBlockedReason = null,
}: {
  action: Action;
  pull: PullRequestWithEvents | null;
  onEdit: () => void;
  onInspectRuns?: () => void;
  enableShortcuts?: boolean;
  reviewBlockedReason?: string | null;
}) {
  const { user } = useSession();
  const { bump } = useRefresh();
  const toast = useToast();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | 'changes' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mayApprove = canWork(user, 'approver', action.repository);
  // Four eyes (ADR 0019): the server refuses it too, and also for anyone who changed it earlier.
  const own = needsIndependentApprover(user, action);
  const approveDisabled = own || (!!action.firstApprovalBy && action.firstApprovalBy === user.id) || reviewBlockedReason !== null;
  const merge = isMergeType(action.type);
  const amendable = canAmendProposal(action) && !reviewBlockedReason;
  // The workflow interprets rejection with a note as revision instructions.
  const revisionNote = action.type === 'github.pr.merge' && !!comment.trim();
  const reviewHoldOnly = action.decisionHold?.kind === 'review' || (reviewBlockedReason !== null && !action.decisionHold);
  const canRequestChanges = Boolean(
    merge &&
    pull &&
    pull.state === 'open' &&
    pull.headSha &&
    pull.headSha === mergeCommit(action) &&
    !pull.changesRequested &&
    pull.reviewStatus !== 'changes_requested' &&
    (!reviewBlockedReason || reviewHoldOnly),
  );
  const earlierFeedback = canRequestChanges
    ? pull?.events
        .findLast(
          event => event.kind === 'comment' && !event.verdict && !event.fromTrimtab && event.author === user.id && Boolean(event.body?.trim()),
        )
        ?.body?.replace(/^Comment only · /, '').trim() || undefined
    : undefined;

  async function requestChanges() {
    if (!mayApprove || busy || !pull?.headSha || !comment.trim() || !canRequestChanges) return;
    setBusy('changes');
    setError(null);
    try {
      const posted = await api.submitPullRequestReview(pull.id, { verdict: 'changes_requested', headSha: pull.headSha, body: comment.trim() });
      if (posted.startedRevision === 'trimtab') toast.success('Changes requested. Trimtab started the implementer on this pull request.');
      else if (posted.routedToWorkflow) toast.success('Changes requested. The merge was returned to the workflow.');
      else toast.success('Changes requested on pull request.');
      bump();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  }

  async function decide(approve: boolean) {
    if (!mayApprove || busy !== null || (!approve && revisionNote)) return;
    if (approve && approveDisabled) return;
    setBusy(approve ? 'approve' : 'reject');
    setError(null);
    try {
      const result = await (approve ? api.approve(action.id, action.revision, comment.trim()) : api.reject(action.id, action.revision, comment.trim()));
      if (result.status === 'queued') {
        setBusy(null);
        setComment('');
      }
      bump();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  }

  const handlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    handlerRef.current = (event: KeyboardEvent) => {
      if (!enableShortcuts || !mayApprove || busy !== null || reviewBlockedReason || event.repeat || document.querySelector('[aria-modal="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableElement(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'a' && !approveDisabled) {
        event.preventDefault();
        void decide(true);
      } else if (key === 'r') {
        event.preventDefault();
        void decide(false);
      } else if (key === 'e' && amendable) {
        event.preventDefault();
        onEdit();
      }
    };
  });

  useEffect(() => {
    if (!enableShortcuts) return;
    const listener = (event: KeyboardEvent) => handlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [enableShortcuts]);

  if (!mayApprove) {
    return <p className="hint">{user.projects ? 'You have read-only access to this project.' : `Waiting for an approver. As an ${user.role}, you can follow it but not decide.`}</p>;
  }

  if (action.decisionHold?.kind === 'changes_requested' || action.decisionHold?.kind === 'blocked') {
    return <p className="hint">{reviewBlockedReason}</p>;
  }

  const prShowsBlocker = Boolean(merge && pull && pull.state === 'open' && pull.reviewGate?.blocked);

  return (
    <div className="decision">
      {reviewBlockedReason && (
        prShowsBlocker ? (
          action.decisionHold?.stalled && onInspectRuns && (
            <div className="row-between small muted">
              <span>Merging is held until automated review records a verdict.</span>
              <button type="button" className="button small" onClick={onInspectRuns}>
                Inspect reviewer run
              </button>
            </div>
          )
        ) : (
          <div className={action.decisionHold?.stalled ? 'callout warn small row-between' : 'hint row-between'}>
            <span>{reviewBlockedReason}</span>
            {action.decisionHold?.stalled && onInspectRuns && (
              <button type="button" className="button small" onClick={onInspectRuns}>
                Inspect reviewer run
              </button>
            )}
          </div>
        )
      )}
      {action.firstApprovalBy !== undefined && <p className="callout" role="status">
        {action.firstApprovalBy
          ? `${action.firstApprovalBy} approved this revision. One other person must approve before it can run.`
          : 'Two people must approve this revision before it can run.'}
        {' '}Editing starts the approval process again.
      </p>}
      {own && <p className="hint">You asked for or changed this critical action, so another person must approve it. You can still reject it.</p>}
      <div className="row-between">
        <label className="small" htmlFor={`comment-${action.id}`}>
          {merge ? 'Decision note or requested changes' : 'Decision note (optional)'}
        </label>
        {earlierFeedback && !comment && (
          <button type="button" className="link-button small" disabled={busy !== null} onClick={() => setComment(earlierFeedback)}>
            Use earlier comment
          </button>
        )}
      </div>
      <textarea
        id={`comment-${action.id}`}
        placeholder={merge ? 'Write revision instructions to request changes, or leave blank to approve or reject.' : 'Optional note saved with your decision.'}
        rows={2}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        disabled={busy !== null}
      />
      <div className="decision-buttons">
        {!reviewBlockedReason && <button
          type="button"
          className="button primary"
          onClick={() => void decide(true)}
          disabled={busy !== null || approveDisabled}
        >
          {busy === 'approve' ? 'Approving…' : merge ? 'Authorize merge' : 'Approve'}
          {enableShortcuts && !approveDisabled && <kbd className="kbd-hint">A</kbd>}
        </button>}
        {canRequestChanges && <button type="button" className="button" onClick={() => void requestChanges()}
          disabled={busy !== null || !comment.trim()}>
          {busy === 'changes' ? 'Requesting…' : 'Request changes'}
        </button>}
        <button type="button" className="button danger" onClick={() => void decide(false)} disabled={busy !== null || revisionNote}>
          {busy === 'reject' ? 'Rejecting…' : 'Reject'}
          {enableShortcuts && !revisionNote && !reviewBlockedReason && <kbd className="kbd-hint">R</kbd>}
        </button>
        {amendable && (
          <button type="button" className="button" onClick={onEdit} disabled={busy !== null}>
            Edit first
            {enableShortcuts && <kbd className="kbd-hint">E</kbd>}
          </button>
        )}
        <span className="muted small">
          as <ActorName actor={{ type: 'human', id: user.id }} />
        </span>
      </div>
      <p className="muted small decision-guide">
        {merge
          ? reviewBlockedReason
            ? action.type === 'github.pr.merge'
              ? 'Merging waits for automated review. Write feedback above to request changes, or leave blank and reject to stop the workflow.'
              : 'Merging waits for automated review. You can still request changes above or reject this merge proposal.'
            : action.type === 'github.pr.merge'
              ? 'Authorize merge merges this PR · Request changes sends your note back to the agent · Leave blank and reject to stop without merging.'
              : 'Authorize merge merges this PR · Request changes asks for a revision · Reject declines merging.'
          : 'Approve carries out this action · Reject declines it and removes it from your inbox.'}
      </p>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Shown when a person changed the action: who, why, and what the agent had proposed. */
function AmendmentNote({ action }: { action: Action }) {
  if (!action.amendment) return null;
  const { by, at, comment, original } = action.amendment;
  return (
    <div className="amendment-note">
      <p className="small">
        <strong>Changed before deciding</strong> by <ActorName actor={by} /> <Time iso={at} />
        {comment && <> — “{comment}”</>}
      </p>
      <details>
        <summary className="muted small">What the agent proposed</summary>
        <ProposedContent target={original.target} payload={original.payload} />
      </details>
    </div>
  );
}

export function ActionCard({
  action,
  caseTitle,
  enableShortcuts = false,
  pullRequests,
  unifiedPr = false,
  onInspectRuns,
}: {
  action: Action;
  caseTitle?: string;
  enableShortcuts?: boolean;
  pullRequests?: PullRequestWithEvents[];
  unifiedPr?: boolean;
  onInspectRuns?: () => void;
}) {
  const { version } = useRefresh();
  const [editing, setEditing] = useState(false);
  const isEditing = editing && action.status === 'queued';
  const merge = isMergeType(action.type);
  const isPrAction =
    (merge || action.type === 'pr.comment' || action.type === 'pr.review') &&
    typeof action.target.repo === 'string' &&
    typeof action.target.pr === 'number';
  const fetchedPulls = useResource(
    isPrAction && !pullRequests ? `case-prs:${action.caseId}:${version}` : `case-prs:skip:${action.id}`,
    () => (isPrAction && !pullRequests ? api.casePullRequests(action.caseId) : Promise.resolve([])),
  );
  const candidatePulls = pullRequests ?? fetchedPulls.data ?? [];
  const matchedPull = isPrAction
    ? (candidatePulls.find((candidate) => candidate.repo === action.target.repo && candidate.number === action.target.pr) ?? null)
    : null;
  const isPlanAction = action.type === 'plan.propose';
  const planGateRes = useResource(
    isPlanAction ? `plan-review-gate:${action.id}:${action.revision}:${version}` : `plan-review-gate:skip:${action.id}`,
    () => (isPlanAction ? api.actionReviewGate(action.id) : Promise.resolve(null)),
    isPlanAction && action.status === 'queued' ? 5000 : undefined,
  );
  const planGate = isPlanAction ? (planGateRes.data ?? null) : null;
  const reference = action.type === 'pr.merge' ? action.target.base : action.target.branch;
  const reviewBlockedReason = action.decisionHold?.reason ?? (
    merge && (!mergeCommit(action) || !reference || (matchedPull && (matchedPull.headSha !== mergeCommit(action) ||
      matchedPull.state !== 'open' || (action.type === 'pr.merge' ? matchedPull.base : matchedPull.head) !== reference)))
      ? 'This proposal needs a fresh review and a new merge request for the current commit.'
      : merge && (matchedPull?.changesRequested || matchedPull?.reviewStatus === 'changes_requested')
      ? 'Changes requested. Waiting for a revised commit.'
      : merge && matchedPull?.reviewGate?.blocked
      ? (matchedPull.reviewGate.reason ?? 'Waiting for automated review to finish before merging.')
      : merge && action.waitingForReview ? 'Waiting for review. Check the pull request before merging.'
      : isPlanAction && (!planGate || planGateRes.error || planGateRes.loading)
        ? 'Plan review status unavailable. Wait for the current review before approval.'
      : isPlanAction && planGate?.blocked
        ? (planGate.reason ?? 'Waiting for automated plan review before approving.')
        : null);

  const friendlyTitle = humanActionTitle(action.type);
  const showRawType = friendlyTitle !== action.type;

  return (
    <article className={`card action-card tier-edge-${(action.riskTier ?? 't3').toLowerCase()}`}>
      <header className="action-head">
        <TierBadge tier={action.riskTier} />
        <strong className="action-title">{friendlyTitle}</strong>
        {showRawType && <code className="action-type muted small">{action.type}</code>}
        <span className="muted small">Revision {action.revision}</span>
        <span className="muted small">
          by <ActorName actor={{ type: 'agent', id: action.agentId }} />
          {action.requestedBy && (
            <>
              {' '}
              for <ActorName actor={action.requestedBy} />
            </>
          )}
        </span>
        <span className="spacer" />
        {action.status !== 'queued' && <StatusBadge status={action.status} />}
        <span className="muted small">
          <Time iso={action.createdAt} />
        </span>
      </header>

      {caseTitle !== undefined && (
        <p className="action-case">
          {action.repository && <>{action.repository} · </>}
          <a href={`#/cases/${action.caseId}`}>{caseTitle}</a>
        </p>
      )}

      <blockquote className="agent-reason">
        {/* What Trimtab proposes for a person carries that person's reason, not an agent's. */}
        <span className="label">{action.requestedBy ? 'Reason' : "Agent's reason"}</span>
        <ExpandableText text={action.reason} maxChars={240} maxLines={4} label="full reason" className="reason-prose" />
      </blockquote>

      {isEditing ? (
        <AmendForm action={action} onDone={() => setEditing(false)} />
      ) : (
        <ActionContent action={action} matchedPull={matchedPull} planGate={planGate} unifiedPr={unifiedPr} />
      )}
      <AmendmentNote action={action} />

      <div className="action-governance-meta">
        <Reversibility type={action.type} suggestion={action.compensation} />
        <details className="small policy-details">
          <summary className="muted">
            Policy: {action.riskReason ?? 'Not evaluated.'}
          </summary>
          <p className="small muted" style={{ margin: '6px 0 0' }}>
            {action.riskReason ?? 'Not evaluated.'}
            {action.policyVersion && <code className="policy-version">{action.policyVersion}</code>}
          </p>
        </details>
      </div>

      {action.status === 'queued' ? (
        !isEditing && (
          <DecisionForm
            action={action}
            pull={matchedPull}
            onEdit={() => setEditing(true)}
            onInspectRuns={onInspectRuns}
            enableShortcuts={enableShortcuts}
            reviewBlockedReason={reviewBlockedReason}
          />
        )
      ) : (
        action.decision && (
          <p className="decided muted small">
            {action.status === 'rejected'
              ? action.type === 'github.pr.merge' && action.decision.comment ? 'Changes requested' : 'Rejected'
              : 'Approved'} by{' '}
            <ActorName actor={action.decision.by} /> <Time iso={action.decision.at} />
            {action.decision.comment && <> — “{action.decision.comment}”</>}
          </p>
        )
      )}
      <ExecutionNote action={action} />
    </article>
  );
}

/** What happened after approval: running, done (with the connector's result) or failed (with the reason). */
function ExecutionNote({ action }: { action: Action }) {
  const execution = action.execution;
  if (action.status === 'approved') return <p className="execution muted small">Approved; waiting for the executor.</p>;
  if (!execution) return null;
  if (action.status === 'executing') return <p className="execution muted small">Executing since <Time iso={execution.startedAt} />…</p>;
  if (action.status === 'failed') {
    return (
      <p className="execution failed small">
        Failed: {execution.error}
      </p>
    );
  }
  const summary = typeof execution.result?.summary === 'string' ? execution.result.summary : null;
  const simulated = execution.result?.simulated === true;
  return (
    <p className="execution done small">
      Executed {execution.finishedAt && <Time iso={execution.finishedAt} />}
      {summary && (
        <>
          : {simulated ? <a href="#/outbox">{summary}</a> : summary}
          {simulated && <span className="muted"> (simulated)</span>}
        </>
      )}
      {execution.attempts > 1 && <span className="muted"> (after {execution.attempts} attempts)</span>}
    </p>
  );
}
