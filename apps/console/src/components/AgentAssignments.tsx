import { publishedModelPricing, RUNTIME_NAMES, type AgentRuntime, type ModelPricing } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type EffectiveAssignment, type RunnerInfo } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { ModelField } from './ModelField.tsx';

/** "Codex CLI (OpenAI) · gpt-6.2-sol", or the runtime's default model. */
export function WorksWith({ runtime, model }: { runtime: AgentRuntime; model: string | null }) {
  return (
    <>
      {RUNTIME_NAMES[runtime]} · {model ? <code>{model}</code> : <span className="muted">default model</span>}
    </>
  );
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 3 });

/** Both assignment forms send null for automatic pricing, even when rates are already known. */
export function readPricing(form: HTMLFormElement): ModelPricing | null {
  const values = new FormData(form);
  const input = values.get('inputUsdPerMTok');
  const output = values.get('outputUsdPerMTok');
  if (!input && !output && !values.has('customPricing')) return null;
  if (!input || !output) {
    throw new Error(values.has('customPricing') ? 'Enter both prices or use automatic pricing.' : 'Enter both prices or leave both blank.');
  }
  return { inputUsdPerMTok: Number(input), outputUsdPerMTok: Number(output) };
}

/** Key by runtime and model so switching models never carries a price override across. */
export function PricingFields({
  runtime,
  model,
  manual = null,
  disabled,
}: {
  runtime: AgentRuntime;
  model: string;
  manual?: ModelPricing | null;
  disabled: boolean;
}) {
  const rates = publishedModelPricing(runtime, model.trim());
  const [custom, setCustom] = useState(manual !== null);
  return (
    <>
      {rates ? (
        <div>
          <p className="muted small">
            Standard API estimate per 1M tokens · {usd.format(rates.inputUsdPerMTok)} input · {usd.format(rates.cachedInputUsdPerMTok)} cached input · {usd.format(rates.outputUsdPerMTok)} output
          </p>
          <label className="row small">
            <input type="checkbox" name="customPricing" checked={custom} onChange={(e) => setCustom(e.target.checked)} disabled={disabled} />
            Use custom prices
          </label>
        </div>
      ) : (
        <p className="muted small">No built-in price for this selection. If your policy has cost budgets, choose a priced model or enter both rates.</p>
      )}
      {(!rates || custom) && (
        <div className="form-grid-2">
          <label className="field">
            <span>USD per million input tokens</span>
            <input name="inputUsdPerMTok" type="number" min="0" step="any" inputMode="decimal" defaultValue={manual?.inputUsdPerMTok} disabled={disabled} />
          </label>
          <label className="field">
            <span>USD per million output tokens</span>
            <input name="outputUsdPerMTok" type="number" min="0" step="any" inputMode="decimal" defaultValue={manual?.outputUsdPerMTok} disabled={disabled} />
          </label>
        </div>
      )}
    </>
  );
}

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
  onCancel,
}: {
  agentId: string;
  current: EffectiveAssignment;
  runner: RunnerInfo;
  startedByTrimtab: boolean;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const { bump } = useRefresh();
  const [runtime, setRuntime] = useState<AgentRuntime>(current.runtime);
  const [model, setModel] = useState(current.model ?? '');
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const choices = startedByTrimtab
    ? runner.runtimes.filter((candidate) => candidate.available || candidate.id === current.runtime)
    : runner.runtimes.map((candidate) => ({ ...candidate, available: true }));
  const priced = startedByTrimtab && runtime !== 'claude-code';
  const unavailable = runner.runtimes.filter((candidate) => candidate.setUp && !candidate.available);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      await api.assignAgent(agentId, {
        runtime,
        model: model.trim() || null,
        pricing: readPricing(event.currentTarget),
      });
      setState({ busy: false, error: null });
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
                {candidate.available ? '' : candidate.setUp ? ' (unavailable)' : ' (not set up)'}
              </option>
            ))}
          </select>
        </label>
        <ModelField key={runtime} runtime={runtime} value={model} onChange={setModel} disabled={state.busy} />
      </div>
      {priced && (
        <PricingFields
          key={runtime + ':' + model}
          runtime={runtime}
          model={model}
          manual={runtime === current.runtime && (model.trim() || null) === current.model ? current.assigned?.pricing ?? null : null}
          disabled={state.busy}
        />
      )}
      {startedByTrimtab && unavailable.length > 0 && (
        <p className="muted small">
          {unavailable.map((candidate) => candidate.name).join(', ')} {unavailable.length === 1 ? 'is' : 'are'} unavailable.
          Check {runner.isolated ? 'the isolated proxy configuration' : 'credentials'} under{' '}
          <a href="#/settings/runtimes">Settings → AI Runtimes</a>.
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
        {onCancel && (
          <button type="button" className="button small" onClick={onCancel} disabled={state.busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
