import type { Action, JsonObject } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';

const MAIL_TYPES = new Set(['mail.send', 'mail.draft']);

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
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
 * every other type edits target and payload as JSON. The server checks the result against the
 * action type's schema and the policy, and records both versions.
 */
export function AmendForm({ action, onDone }: { action: Action; onDone: () => void }) {
  const { bump } = useRefresh();
  const isMail = MAIL_TYPES.has(action.type);
  const [to, setTo] = useState(text(action.target.to));
  const [subject, setSubject] = useState(text(action.payload.subject));
  const [body, setBody] = useState(text(action.payload.body));
  const [targetJson, setTargetJson] = useState(JSON.stringify(action.target, null, 2));
  const [payloadJson, setPayloadJson] = useState(JSON.stringify(action.payload, null, 2));
  const [comment, setComment] = useState('');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  async function save(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      const change = isMail
        ? { target: { ...action.target, to }, payload: { ...action.payload, subject, body } }
        : { target: parseObject(targetJson, 'Target'), payload: parseObject(payloadJson, 'Payload') };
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
