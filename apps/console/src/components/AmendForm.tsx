import type { Action, JsonObject } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';

const MAIL_TYPES = new Set(['mail.send', 'mail.draft']);

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function linesOf(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').join('\n');
}

function parseLines(source: string): string[] {
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function parseObject(source: string, label: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${label} must be a JSON object`);
  return parsed as JsonObject;
}

/**
 * Lets an approver change a queued action before deciding it. Mails get To, Subject and Text;
 * implementation plans get structured fields for summary, plan, paths, tasks, criteria and scope;
 * every other type edits target and payload as JSON. The server checks the result against the
 * action type's schema and the policy, and records both versions.
 */
export function AmendForm({ action, onDone }: { action: Action; onDone: () => void }) {
  const { bump } = useRefresh();
  const isMail = MAIL_TYPES.has(action.type);
  const isPlan = action.type === 'plan.propose';
  const [to, setTo] = useState(text(action.target.to));
  const [subject, setSubject] = useState(text(action.payload.subject));
  const [body, setBody] = useState(text(action.payload.body));
  const [planSummary, setPlanSummary] = useState(text(action.payload.summary));
  const [planBody, setPlanBody] = useState(text(action.payload.plan));
  const [plannedPaths, setPlannedPaths] = useState(linesOf(action.payload.plannedPaths));
  const [planTasks, setPlanTasks] = useState(linesOf(action.payload.tasks));
  const [planCriteria, setPlanCriteria] = useState(linesOf(action.payload.acceptanceCriteria));
  const [planAssumptions, setPlanAssumptions] = useState(linesOf(action.payload.assumptions));
  const [planOutOfScope, setPlanOutOfScope] = useState(linesOf(action.payload.outOfScope));
  const [targetJson, setTargetJson] = useState(JSON.stringify(action.target, null, 2));
  const [payloadJson, setPayloadJson] = useState(JSON.stringify(action.payload, null, 2));
  const [comment, setComment] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  async function save(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      let change: { target: JsonObject; payload: JsonObject };
      if (isMail) {
        change = { target: { ...action.target, to }, payload: { ...action.payload, subject, body } };
      } else if (isPlan) {
        const nextPayload: JsonObject = {
          summary: planSummary.trim(),
          plan: planBody.trim(),
        };
        const paths = parseLines(plannedPaths);
        const tasks = parseLines(planTasks);
        const criteria = parseLines(planCriteria);
        const assumptions = parseLines(planAssumptions);
        const outOfScope = parseLines(planOutOfScope);
        if (paths.length > 0) nextPayload.plannedPaths = paths;
        if (tasks.length > 0) nextPayload.tasks = tasks;
        if (criteria.length > 0) nextPayload.acceptanceCriteria = criteria;
        if (assumptions.length > 0) nextPayload.assumptions = assumptions;
        if (outOfScope.length > 0) nextPayload.outOfScope = outOfScope;
        if (Array.isArray(action.payload.guidelineChecks) && action.payload.guidelineChecks.length > 0) {
          nextPayload.guidelineChecks = action.payload.guidelineChecks;
        }
        change = { target: action.target, payload: nextPayload };
      } else {
        change = { target: parseObject(targetJson, 'Target'), payload: parseObject(payloadJson, 'Payload') };
      }
      await api.amend(action.id, { ...change, comment: comment.trim() || undefined });
      bump();
      onDone();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <form className="amend-form" onSubmit={save}>
      {isMail ? (
        <>
          <label className="field">
            <span>To</span>
            <input value={to} onChange={(e) => setTo(e.target.value)} required disabled={state.busy} />
          </label>
          <label className="field">
            <span>Subject</span>
            <input value={subject} onChange={(e) => setSubject(e.target.value)} required disabled={state.busy} />
          </label>
          <label className="field">
            <span>Text</span>
            <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} required disabled={state.busy} />
          </label>
        </>
      ) : isPlan ? (
        <>
          <label className="field">
            <span>Summary</span>
            <input value={planSummary} onChange={(e) => setPlanSummary(e.target.value)} required disabled={state.busy} />
          </label>
          <label className="field">
            <span>Technical plan</span>
            <textarea rows={5} value={planBody} onChange={(e) => setPlanBody(e.target.value)} required disabled={state.busy} />
          </label>
          <label className="field">
            <span>Planned paths (one repository-relative path per line)</span>
            <textarea className="code" rows={4} value={plannedPaths} onChange={(e) => setPlannedPaths(e.target.value)} disabled={state.busy} />
          </label>
          <div className="plan-meta-grid">
            <label className="field">
              <span>Implementation tasks (one per line)</span>
              <textarea rows={4} value={planTasks} onChange={(e) => setPlanTasks(e.target.value)} disabled={state.busy} />
            </label>
            <label className="field">
              <span>Acceptance criteria (one per line)</span>
              <textarea rows={4} value={planCriteria} onChange={(e) => setPlanCriteria(e.target.value)} disabled={state.busy} />
            </label>
          </div>
          <div className="plan-meta-grid">
            <label className="field">
              <span>Assumptions (one per line)</span>
              <textarea rows={3} value={planAssumptions} onChange={(e) => setPlanAssumptions(e.target.value)} disabled={state.busy} />
            </label>
            <label className="field">
              <span>Out of scope (one per line)</span>
              <textarea rows={3} value={planOutOfScope} onChange={(e) => setPlanOutOfScope(e.target.value)} disabled={state.busy} />
            </label>
          </div>
        </>
      ) : (
        <div className="action-data">
          <label className="field">
            <span>Target (JSON)</span>
            <textarea className="code" rows={6} value={targetJson} onChange={(e) => setTargetJson(e.target.value)} disabled={state.busy} />
          </label>
          <label className="field">
            <span>Payload (JSON)</span>
            <textarea className="code" rows={6} value={payloadJson} onChange={(e) => setPayloadJson(e.target.value)} disabled={state.busy} />
          </label>
        </div>
      )}
      <label className="field">
        <span>Why you changed it (optional, goes into the audit log)</span>
        <input value={comment} onChange={(e) => setComment(e.target.value)} disabled={state.busy} />
      </label>
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary" disabled={state.busy}>
          {state.busy ? 'Saving…' : 'Save changes'}
        </button>
        <button type="button" className="button" onClick={onDone} disabled={state.busy}>
          Cancel
        </button>
        <span className="muted small">Saving doesn't approve; you decide afterwards.</span>
      </div>
    </form>
  );
}
