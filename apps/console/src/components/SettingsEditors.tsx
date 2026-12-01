import type { Actor } from '@trimtab/core';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, type DocumentView, type SettingsOverview, type SettingUpdate, type SettingView } from '../api.ts';
import { ActorName, Time } from './values.tsx';

/** Saves changes and reports back; every editor here goes through it. */
function useSave(onSaved: () => void) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  async function save(changes: SettingUpdate[]): Promise<boolean> {
    if (changes.length === 0) return true;
    setState({ busy: true, error: null });
    try {
      await api.changeSettings(changes);
      onSaved();
      setState({ busy: false, error: null });
      return true;
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }
  return { ...state, save };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="error-note" role="alert">
      {error}
    </p>
  ) : null;
}

function Changed({ by, at }: { by: Actor; at: string }) {
  return (
    <span className="muted small">
      Set here by <ActorName actor={by} /> <Time iso={at} />
    </span>
  );
}

/** The value a field starts with: what the console set, else empty so the environment decides. */
const initialOf = (setting: SettingView) => (setting.console && 'value' in setting.console ? setting.console.value : '');

function SettingField({
  setting,
  value,
  onChange,
  onReset,
  disabled,
  secretsEnabled,
}: {
  setting: SettingView;
  value: string;
  onChange: (value: string) => void;
  onReset: () => void;
  disabled: boolean;
  secretsEnabled: boolean;
}) {
  const { kind } = setting;
  const fromBase = setting.base === null ? 'not set' : setting.base;
  let input: ReactNode;
  if (kind.type === 'choice') {
    input = (
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">As the environment says ({fromBase})</option>
        {kind.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  } else if (kind.type === 'set') {
    // Until it is set here, the boxes show what the environment says.
    const shown = value === '' ? (setting.base ?? '') : value;
    const picked = new Set(shown === '' || shown === kind.none ? [] : shown.split(',').map((item) => item.trim()));
    input = (
      <div className="row">
        {kind.options.map((option) => (
          <label key={option} className="check">
            <input
              type="checkbox"
              checked={picked.has(option)}
              disabled={disabled}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(option);
                else next.delete(option);
                onChange(next.size === 0 ? kind.none : kind.options.filter((candidate) => next.has(candidate)).join(','));
              }}
            />
            <span>{option}</span>
          </label>
        ))}
        {value === '' && setting.base !== null && <span className="muted small">as the environment says</span>}
      </div>
    );
  } else if (kind.type === 'secret') {
    input = (
      <input
        type="password"
        autoComplete="new-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={setting.console || setting.base ? '••••••••' : ''}
        disabled={disabled || !secretsEnabled}
      />
    );
  } else {
    input = (
      <input
        inputMode={kind.type === 'number' ? 'numeric' : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={fromBase}
        disabled={disabled}
      />
    );
  }
  return (
    <div className="field">
      <span>
        {setting.label} <code className="muted small">{setting.key}</code>
      </span>
      {input}
      <span className="small">
        {setting.help && <span className="muted">{setting.help}. </span>}
        {kind.type === 'secret' && !setting.console && setting.base && <span className="muted">Set in the server's environment. </span>}
        {setting.console && (
          <>
            <Changed by={setting.console.changedBy} at={setting.console.changedAt} />{' '}
            <button type="button" className="link-button small" onClick={onReset} disabled={disabled}>
              {setting.base === null ? 'Remove' : 'Use the environment again'}
            </button>
          </>
        )}
      </span>
    </div>
  );
}

/** One area's settings, e.g. outgoing mail. Fields left empty leave it to the environment or the tenant's file. */
export function AreaSettingsForm({
  area,
  overview,
  onSaved,
  onDone,
}: {
  area: string;
  overview: SettingsOverview;
  onSaved: () => void;
  onDone: () => void;
}) {
  const settings = overview.settings.filter((setting) => setting.area === area);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(settings.map((setting) => [setting.key, setting.kind.type === 'secret' ? '' : initialOf(setting)])),
  );
  const { busy, error, save } = useSave(onSaved);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const changes: SettingUpdate[] = [];
    for (const setting of settings) {
      const value = values[setting.key] ?? '';
      // A secret left empty keeps what is set; other fields left empty go back to the environment.
      if (setting.kind.type === 'secret') {
        if (value !== '') changes.push({ key: setting.key, value });
      } else if (value !== initialOf(setting)) {
        changes.push({ key: setting.key, value: value === '' ? null : value });
      }
    }
    if (await save(changes)) onDone();
  }

  return (
    <form className="settings-form" onSubmit={submit}>
      {!overview.secretsEnabled && settings.some((setting) => setting.kind.type === 'secret') && (
        <p className="muted small">
          Passwords and tokens can be set here once the server has <code>TRIMTAB_SECRET_KEY</code>; until then they stay in its environment.
        </p>
      )}
      <div className="form-grid">
        {settings.map((setting) => (
          <SettingField
            key={setting.key}
            setting={setting}
            value={values[setting.key] ?? ''}
            onChange={(value) => setValues({ ...values, [setting.key]: value })}
            onReset={() => void save([{ key: setting.key, value: null }]).then((saved) => saved && onDone())}
            disabled={busy}
            secretsEnabled={overview.secretsEnabled}
          />
        ))}
      </div>
      <ErrorLine error={error} />
      <div className="row">
        <button type="submit" className="button primary small" disabled={busy}>
          {busy ? 'Checking and saving…' : 'Save'}
        </button>
        <button type="button" className="button small" onClick={onDone} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * A document set in the console instead of a file: the n8n action types, the pipeline, a role. It
 * starts from the file if the console set nothing yet; saving checks it as the server would.
 */
export function DocumentEditor({
  settingKey,
  document,
  initialText,
  what,
  onSaved,
  onDone,
}: {
  settingKey: string;
  document: DocumentView;
  /** For a new document: what to start from. */
  initialText?: string;
  what: string;
  onSaved: () => void;
  onDone: () => void;
}) {
  const [text, setText] = useState(document.console?.text ?? document.base?.text ?? initialText ?? '');
  const { busy, error, save } = useSave(onSaved);
  return (
    <form
      className="settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save([{ key: settingKey, value: text }]).then((saved) => saved && onDone());
      }}
    >
      <label className="field">
        <span>{what}</span>
        <textarea className="document-editor" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} rows={18} disabled={busy} required />
      </label>
      <ErrorLine error={error} />
      <div className="row">
        <button type="submit" className="button primary small" disabled={busy}>
          {busy ? 'Checking and saving…' : 'Save'}
        </button>
        <button type="button" className="button small" onClick={onDone} disabled={busy}>
          Cancel
        </button>
        {document.console && (
          <button type="button" className="button small" disabled={busy} onClick={() => void save([{ key: settingKey, value: null }]).then((saved) => saved && onDone())}>
            {document.base ? `Use ${document.base.file} again` : 'Remove'}
          </button>
        )}
      </div>
    </form>
  );
}

/** Where a document comes from now. */
export function DocumentSource({ document }: { document: DocumentView }) {
  if (document.console) return <Changed by={document.console.changedBy} at={document.console.changedAt} />;
  if (document.base) return <span className="muted small">from {document.base.file}</span>;
  return <span className="muted small">not set</span>;
}

/** Secrets that n8n files and tenant files refer to as `${NAME}`. Their values are never shown again. */
export function VariablesEditor({ overview, onSaved }: { overview: SettingsOverview; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const { busy, error, save } = useSave(onSaved);
  return (
    <div className="settings-form">
      {overview.variables.length > 0 && (
        <ul className="plain-list">
          {overview.variables.map((variable) => (
            <li key={variable.name} className="row">
              <code>{`\${${variable.name}}`}</code> <Changed by={variable.changedBy} at={variable.changedAt} />
              <button type="button" className="link-button small" disabled={busy} onClick={() => void save([{ key: `var:${variable.name}`, value: null }])}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {overview.secretsEnabled ? (
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            void save([{ key: `var:${name.trim()}`, value }]).then((saved) => {
              if (!saved) return;
              setName('');
              setValue('');
            });
          }}
        >
          <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="ACME_N8N_SECRET" pattern="[A-Z_][A-Z0-9_]*" required disabled={busy} />
          <input aria-label="Value" type="password" autoComplete="new-password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Value" required disabled={busy} />
          <button type="submit" className="button small" disabled={busy}>
            Set
          </button>
        </form>
      ) : (
        <p className="muted small">
          Secrets can be set here once the server has <code>TRIMTAB_SECRET_KEY</code>; until then they stay in its environment.
        </p>
      )}
      <ErrorLine error={error} />
    </div>
  );
}
