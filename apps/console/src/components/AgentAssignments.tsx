import { RUNTIME_NAMES, type AgentRuntime } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type EffectiveAssignment, type RunnerInfo } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { ModelField } from './ModelField.tsx';
import { ActorName, Time } from './values.tsx';

/** "Codex CLI (OpenAI) · gpt-6.2-sol", or the runtime's default model. */
export function WorksWith({ runtime, model }: { runtime: AgentRuntime; model: string | null }) {
  return (
    <>
      {RUNTIME_NAMES[runtime]} · {model ? <code>{model}</code> : <span className="muted">default model</span>}
    </>
  );
}

/** Why a role's runtime can't run here, if it can't. */
function unavailableNote(runner: RunnerInfo, runtime: AgentRuntime): string {
  const candidate = runner.runtimes.find((entry) => entry.id === runtime);
  if (candidate?.available) return '';
  return candidate?.setUp ? ' · no API key on this server' : ' · not set up on this server';
}

const price = (value: string) => (value.trim() === '' ? null : Number(value));

/**
 * Changes what an agent works with. A role Trimtab starts can only get a runtime this server has, and
 * needs prices for runtimes that report no cost; an agent that runs elsewhere can be on any.
 */
export function AssignmentForm({
  agentId,
  current,
  runner,
  startedByTrimtab,
  onDone,
}: {
  agentId: string;
  current: EffectiveAssignment;
  runner: RunnerInfo;
  startedByTrimtab: boolean;
  onDone: () => void;
}) {
  const { bump } = useRefresh();
  const [runtime, setRuntime] = useState<AgentRuntime>(current.runtime);
  const [model, setModel] = useState(current.model ?? '');
  const [input, setInput] = useState(current.pricing ? String(current.pricing.inputUsdPerMTok) : '');
  const [output, setOutput] = useState(current.pricing ? String(current.pricing.outputUsdPerMTok) : '');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const choices = startedByTrimtab
    ? runner.runtimes.filter((candidate) => candidate.available || candidate.id === current.runtime)
    : runner.runtimes.map((candidate) => ({ ...candidate, available: true }));
  const priced = startedByTrimtab && runtime !== 'claude-code';
  const keyless = runner.runtimes.filter((candidate) => candidate.setUp && !candidate.available);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const inputPrice = price(input);
    const outputPrice = price(output);
    if ((inputPrice === null) !== (outputPrice === null)) {
      setState({ busy: false, error: 'Give both prices, or neither.' });
      return;
    }
    setState({ busy: true, error: null });
    try {
      await api.assignAgent(agentId, {
        runtime,
        model: model.trim() || null,
        pricing: !priced || inputPrice === null || outputPrice === null ? null : { inputUsdPerMTok: inputPrice, outputUsdPerMTok: outputPrice },
      });
      bump();
      onDone();
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <form className="assignment-form" onSubmit={submit}>
      <div className="form-grid">
        <label className="field">
          <span>Runtime</span>
          <select
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value as AgentRuntime);
              setModel('');
            }}
            disabled={state.busy}
          >
            {choices.map((candidate) => (
              <option key={candidate.id} value={candidate.id} disabled={!candidate.available}>
                {candidate.name}
                {candidate.available ? '' : candidate.setUp ? ' (no API key)' : ' (not set up)'}
              </option>
            ))}
          </select>
        </label>
        <ModelField key={runtime} runtime={runtime} value={model} onChange={setModel} disabled={state.busy} />
        {priced && (
          <>
            <label className="field">
              <span>USD per million input tokens</span>
              <input type="number" min="0" step="any" inputMode="decimal" value={input} onChange={(e) => setInput(e.target.value)} disabled={state.busy} />
            </label>
            <label className="field">
              <span>USD per million output tokens</span>
              <input type="number" min="0" step="any" inputMode="decimal" value={output} onChange={(e) => setOutput(e.target.value)} disabled={state.busy} />
            </label>
          </>
        )}
      </div>
      {priced && (
        <p className="muted small">
          {RUNTIME_NAMES[runtime]} reports tokens, not money. With prices, its runs count against the policy's cost budgets; without, the policy must have none.
        </p>
      )}
      {startedByTrimtab && keyless.length > 0 && (
        <p className="muted small">
          {keyless.map((candidate) => candidate.name).join(', ')} {keyless.length === 1 ? 'is' : 'are'} installed but can't run without an API key: enter
          it under <a href="#/settings/runtimes">Settings → AI Runtimes</a>.
        </p>
      )}
      {state.error && (
        <p className="error-note" role="alert">
          {state.error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button primary small" disabled={state.busy}>
          {state.busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="button small" onClick={onDone} disabled={state.busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Who works on what (ADR 0028): each role is a task of the pipeline, and an admin decides which
 * runtime and model take it on, e.g. Claude for implementing and another maker's model for reviewing.
 */
export function AgentAssignments({ runner, mayAssign }: { runner: RunnerInfo; mayAssign: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Role</th>
            <th>Works with</th>
            {mayAssign && <th />}
          </tr>
        </thead>
        <tbody>
          {runner.roles.map((role) => {
            const { assignment } = role;
            return (
              <tr key={role.id}>
                <td className="wide">
                  <code>{role.id}</code> <span className="muted small">{role.description}</span>
                </td>
                <td className={editing === role.id ? 'wide' : undefined}>
                  {editing === role.id ? (
                    <AssignmentForm agentId={role.id} current={assignment} runner={runner} startedByTrimtab onDone={() => setEditing(null)} />
                  ) : (
                    <>
                      <WorksWith runtime={assignment.runtime} model={assignment.model} />
                      {assignment.pricing && (
                        <p className="muted small">
                          {assignment.pricing.inputUsdPerMTok} / {assignment.pricing.outputUsdPerMTok} USD per million tokens in / out
                        </p>
                      )}
                      <p className="muted small">
                        {assignment.assigned ? (
                          <>
                            set by <ActorName actor={assignment.assigned.assignedBy} /> <Time iso={assignment.assigned.assignedAt} />
                          </>
                        ) : (
                          'as the role file says'
                        )}
                        {unavailableNote(runner, assignment.runtime)}
                      </p>
                    </>
                  )}
                </td>
                {mayAssign && (
                  <td className="nowrap">
                    {editing !== role.id && (
                      <button type="button" className="button small" onClick={() => setEditing(role.id)}>
                        Change
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
