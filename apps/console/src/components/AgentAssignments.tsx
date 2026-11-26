import { RUNTIME_NAMES, type AgentRuntime } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { ActorName, Time } from './values.tsx';

type Role = RunnerInfo['roles'][number];

/** Examples to start from; any model name the runtime knows is accepted. */
const MODEL_EXAMPLES: Record<AgentRuntime, string[]> = {
  'claude-code': ['opus', 'sonnet', 'haiku'],
  codex: ['gpt-5-codex', 'gpt-5'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
};

/** "Codex CLI (OpenAI) · gpt-5-codex", or the runtime's default model. */
export function WorksWith({ runtime, model }: { runtime: AgentRuntime; model: string | null }) {
  return (
    <>
      {RUNTIME_NAMES[runtime]} · {model ? <code>{model}</code> : <span className="muted">default model</span>}
    </>
  );
}

const price = (value: string) => (value.trim() === '' ? null : Number(value));

function AssignmentForm({ role, runner, onDone }: { role: Role; runner: RunnerInfo; onDone: () => void }) {
  const { bump } = useRefresh();
  const current = role.assignment;
  const [runtime, setRuntime] = useState<AgentRuntime>(current.runtime);
  const [model, setModel] = useState(current.model ?? '');
  const [input, setInput] = useState(current.pricing ? String(current.pricing.inputUsdPerMTok) : '');
  const [output, setOutput] = useState(current.pricing ? String(current.pricing.outputUsdPerMTok) : '');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const available = runner.runtimes.filter((candidate) => candidate.available || candidate.id === current.runtime);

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
      await api.assignAgent(role.id, {
        runtime,
        model: model.trim() || null,
        pricing: inputPrice === null || outputPrice === null ? null : { inputUsdPerMTok: inputPrice, outputUsdPerMTok: outputPrice },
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
          <select value={runtime} onChange={(e) => setRuntime(e.target.value as AgentRuntime)} disabled={state.busy}>
            {available.map((candidate) => (
              <option key={candidate.id} value={candidate.id} disabled={!candidate.available}>
                {candidate.name}
                {candidate.available ? '' : ' (not set up)'}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Model</span>
          <input value={model} onChange={(e) => setModel(e.target.value)} list={`models-${runtime}`} placeholder="The runtime's default" disabled={state.busy} />
          <datalist id={`models-${runtime}`}>
            {MODEL_EXAMPLES[runtime].map((example) => (
              <option key={example} value={example} />
            ))}
          </datalist>
        </label>
        {runtime !== 'claude-code' && (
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
      {runtime !== 'claude-code' && (
        <p className="muted small">
          {RUNTIME_NAMES[runtime]} reports tokens, not money. With prices, its runs count against the policy's cost budgets; without, the policy must have none.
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
                    <AssignmentForm role={role} runner={runner} onDone={() => setEditing(null)} />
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
                        {!runner.runtimes.find((candidate) => candidate.id === assignment.runtime)?.available && ' · not set up on this server'}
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
