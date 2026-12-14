import type { AgentRuntime, DiscoveredModel, RuntimeModelCatalog } from '@trimtab/core';
import { isModelName, MODEL_PRESETS } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';

const ANOTHER = '__another';

const SOURCE_LABELS: Record<RuntimeModelCatalog['source'], string> = {
  api: 'Live from provider API',
  cli: 'Live from local CLI',
  preset: 'Built-in presets',
};

function fallbackModels(runtime: AgentRuntime): DiscoveredModel[] {
  return MODEL_PRESETS[runtime].map((preset) => ({
    id: preset.id,
    label: preset.label,
    source: 'preset',
    alias: ['opus', 'sonnet', 'haiku', 'auto', 'pro', 'flash', 'flash-lite'].includes(preset.id),
  }));
}

/**
 * Picks a model for a runtime (ADR 0028): live models discovered from the provider API or local CLI
 * (falling back to built-in presets), the runtime's default, or any custom model name.
 * Give it `key={runtime}` so switching runtimes starts afresh.
 */
export function ModelField({
  runtime,
  value,
  onChange,
  disabled,
}: {
  runtime: AgentRuntime;
  /** The model name, or '' for the runtime's default. */
  value: string;
  onChange: (model: string) => void;
  disabled?: boolean;
}) {
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const catalogs = useResource(`runner-models:${refreshSeq}`, () => api.runnerModels(refreshSeq > 0));
  const catalog = catalogs.data?.[runtime];
  const models = catalog?.models ?? fallbackModels(runtime);

  const [manualOverride, setManualOverride] = useState(false);
  const inList = value === '' || models.some((model) => model.id === value);
  const another = manualOverride || (value !== '' && !inList);
  const invalid = another && value.trim() !== '' && !isModelName(value.trim());

  const aliases = models.filter((model) => model.alias);
  const concrete = models.filter((model) => !model.alias);

  async function refreshModels() {
    setRefreshing(true);
    try {
      setRefreshSeq((n) => n + 1);
    } finally {
      setTimeout(() => setRefreshing(false), 300);
    }
  }

  return (
    <>
      <label className="field">
        <span className="row-between" style={{ gap: 8 }}>
          <span>Model</span>
          <span className="row" style={{ gap: 8 }}>
            {catalog && <span className="muted small">{SOURCE_LABELS[catalog.source]} ({models.length})</span>}
            <button
              type="button"
              className="link-button small"
              disabled={disabled || refreshing || catalogs.loading}
              onClick={() => void refreshModels()}
            >
              {catalogs.loading || refreshing ? 'Refreshing…' : 'Refresh models'}
            </button>
          </span>
        </span>
        <select
          aria-label="Model"
          value={another ? ANOTHER : value}
          disabled={disabled}
          onChange={(e) => {
            const choice = e.target.value;
            setManualOverride(choice === ANOTHER);
            onChange(choice === ANOTHER ? '' : choice);
          }}
        >
          <option value="">The runtime&apos;s default</option>
          {aliases.length > 0 ? (
            <>
              <optgroup label="Aliases">
                {aliases.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label === model.id ? model.id : `${model.label} (${model.id})`}
                  </option>
                ))}
              </optgroup>
              {concrete.length > 0 && (
                <optgroup label="Available models">
                  {concrete.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label === model.id ? model.id : `${model.label} (${model.id})`}
                    </option>
                  ))}
                </optgroup>
              )}
            </>
          ) : (
            models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label === model.id ? model.id : `${model.label} (${model.id})`}
              </option>
            ))
          )}
          <option value={ANOTHER}>Another model…</option>
        </select>
        {catalog?.error && (
          <span className="field-help">Live refresh note: {catalog.error}</span>
        )}
      </label>
      {another && (
        <label className="field">
          <span>Model name</span>
          <input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="As the runtime takes it"
            required
            disabled={disabled}
            aria-invalid={invalid}
          />
          {invalid && <span className="small error-text">Letters, digits and . _ : / @ - only</span>}
        </label>
      )}
    </>
  );
}
