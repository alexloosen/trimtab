import { isModelName, MODEL_PRESETS, type AgentRuntime } from '@trimtab/core/domain';
import { useState } from 'react';

const ANOTHER = '__another';

/**
 * Picks a model for a runtime (ADR 0028): its common models from a list, the runtime's default, or
 * any other name the runtime takes. Give it `key={runtime}` so switching runtimes starts afresh.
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
  const presets = MODEL_PRESETS[runtime];
  const [another, setAnother] = useState(value !== '' && !presets.some((preset) => preset.id === value));
  const invalid = another && value.trim() !== '' && !isModelName(value.trim());

  return (
    <>
      <label className="field">
        <span>Model</span>
        <select
          value={another ? ANOTHER : value}
          disabled={disabled}
          onChange={(e) => {
            const choice = e.target.value;
            setAnother(choice === ANOTHER);
            onChange(choice === ANOTHER ? '' : choice);
          }}
        >
          <option value="">The runtime's default</option>
          {presets.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label} ({preset.id})
            </option>
          ))}
          <option value={ANOTHER}>Another model…</option>
        </select>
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
