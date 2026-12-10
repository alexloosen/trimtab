import type { PipelineRuleConfig, TenantConfigOverview } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { Drawer } from '../../components/ui/Drawer.tsx';
import { PlusIcon, TrashIcon } from '../../components/ui/Icons.tsx';
import { ConfirmDialog } from '../../components/ui/Modal.tsx';
import { StatusPill, Switch, Tabs, type PillTone } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

const KNOWN_EVENTS = [
  { value: 'message.received', label: 'Message received (inbound mail)' },
  { value: 'action.approved', label: 'Action approved' },
  { value: 'action.executed', label: 'Action executed' },
  { value: 'action.rejected', label: 'Action rejected' },
  { value: 'pr.opened', label: 'Pull request opened' },
  { value: 'pr.updated', label: 'Pull request updated (new commits)' },
  { value: 'pr.reviewed', label: 'Pull request reviewed' },
  { value: 'pr.merged', label: 'Pull request merged' },
  { value: 'case.opened', label: 'Case opened' },
];

interface ConditionRow {
  key: string;
  value: string;
}

function conditionRowsFrom(when?: PipelineRuleConfig['when']): ConditionRow[] {
  if (!when) return [];
  return Object.entries(when).map(([key, value]) => ({
    key,
    value: Array.isArray(value) ? value.map(String).join(', ') : String(value),
  }));
}

function whenFromRows(rows: ConditionRow[]): PipelineRuleConfig['when'] | undefined {
  const entries = rows.filter((r) => r.key.trim() && r.value.trim());
  if (entries.length === 0) return undefined;
  const out: Record<string, string | boolean | string[]> = {};
  for (const row of entries) {
    const raw = row.value.trim();
    if (raw === 'true') out[row.key.trim()] = true;
    else if (raw === 'false') out[row.key.trim()] = false;
    else if (raw.includes(',')) {
      out[row.key.trim()] = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      out[row.key.trim()] = raw;
    }
  }
  return out;
}

function formatWhen(when?: PipelineRuleConfig['when']): string {
  if (!when) return '';
  return Object.entries(when)
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : String(v)}`)
    .join(', ');
}

function RuleEditorDrawer({
  open,
  rule,
  roles,
  onClose,
  onSave,
}: {
  open: boolean;
  rule: PipelineRuleConfig | null;
  roles: string[];
  onClose: () => void;
  onSave: (next: PipelineRuleConfig) => Promise<void>;
}) {
  const [name, setName] = useState(rule?.name ?? '');
  const [stage, setStage] = useState(rule?.stage ?? 'triage');
  const [on, setOn] = useState(rule?.on ?? 'message.received');
  const [mode, setMode] = useState<'run' | 'propose'>(rule?.propose ? 'propose' : 'run');
  const [run, setRun] = useState(rule?.run ?? rule?.propose?.agent ?? roles[0] ?? '');
  const [task, setTask] = useState(rule?.task ?? rule?.propose?.reason ?? '');
  const [proposeType, setProposeType] = useState<'pr.merge'>(rule?.propose?.type ?? 'pr.merge');
  const [conditions, setConditions] = useState<ConditionRow[]>(() => conditionRowsFrom(rule?.when));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const isCustomEvent = !KNOWN_EVENTS.some((e) => e.value === on);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const when = whenFromRows(conditions);
      await onSave({
        name: name.trim(),
        stage: stage.trim(),
        on: on.trim(),
        ...(when ? { when } : {}),
        ...(mode === 'propose'
          ? { propose: { type: proposeType, agent: run.trim(), reason: task.trim() } }
          : { run: run.trim(), task: task.trim() }),
      });
      onClose();
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={rule ? `Edit rule: ${rule.name}` : 'Add pipeline rule'}
      subtitle="Define which event starts an agent role and what task it receives."
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="pipeline-rule-form" className="button primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save rule'}
          </button>
        </>
      }
    >
      <form id="pipeline-rule-form" className="stack" onSubmit={submit}>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Rule name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. spec-on-mail" required />
          </label>
          <label className="field">
            <span className="field-label">Stage</span>
            <input value={stage} onChange={(e) => setStage(e.target.value)} placeholder="e.g. spec, implement, review" required />
          </label>
        </div>

        <label className="field">
          <span className="field-label">When event occurs</span>
          <select
            value={isCustomEvent ? '__custom__' : on}
            onChange={(e) => {
              if (e.target.value !== '__custom__') setOn(e.target.value);
            }}
          >
            {KNOWN_EVENTS.map((ev) => (
              <option key={ev.value} value={ev.value}>
                {ev.label} ({ev.value})
              </option>
            ))}
            {isCustomEvent && <option value="__custom__">Custom ({on})</option>}
          </select>
        </label>

        <label className="field">
          <span className="field-label">Event identifier</span>
          <input value={on} onChange={(e) => setOn(e.target.value)} className="mono" required />
        </label>

        <label className="field">
          <span className="field-label">Action mode</span>
          <select value={mode} onChange={(e) => setMode(e.target.value as 'run' | 'propose')}>
            <option value="run">Launch agent run (LLM)</option>
            <option value="propose">Propose governed action directly (no LLM)</option>
          </select>
        </label>

        {mode === 'propose' && (
          <label className="field">
            <span className="field-label">Action type to propose</span>
            <select value={proposeType} onChange={(e) => setProposeType(e.target.value as 'pr.merge')}>
              <option value="pr.merge">pr.merge (queue pull request merge for human approval)</option>
            </select>
          </label>
        )}

        <label className="field">
          <span className="field-label">{mode === 'propose' ? 'Propose as agent' : 'Run agent role'}</span>
          {roles.length > 0 ? (
            <select value={roles.includes(run) ? run : ''} onChange={(e) => setRun(e.target.value)}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
              {!roles.includes(run) && run && <option value={run}>{run}</option>}
            </select>
          ) : (
            <input value={run} onChange={(e) => setRun(e.target.value)} placeholder="Role ID (e.g. coder)" required />
          )}
          <span className="field-help">Managed roles are created and edited on the Agents page.</span>
        </label>

        <div className="stack-sm">
          <div className="row-between">
            <span className="field-label">Conditions (optional)</span>
            <button
              type="button"
              className="button small"
              onClick={() => setConditions((prev) => [...prev, { key: '', value: '' }])}
            >
              <PlusIcon size={13} /> Add condition
            </button>
          </div>
          {conditions.length === 0 ? (
            <p className="muted small">Runs on every matching event.</p>
          ) : (
            conditions.map((row, index) => (
              <div key={index} className="row" style={{ flexWrap: 'nowrap' }}>
                <input
                  value={row.key}
                  onChange={(e) =>
                    setConditions((prev) => prev.map((c, i) => (i === index ? { ...c, key: e.target.value } : c)))
                  }
                  placeholder="action.type"
                  className="mono"
                  style={{ flex: 1, minWidth: 0 }}
                />
                <input
                  value={row.value}
                  onChange={(e) =>
                    setConditions((prev) => prev.map((c, i) => (i === index ? { ...c, value: e.target.value } : c)))
                  }
                  placeholder="spec.publish"
                  className="mono"
                  style={{ flex: 1, minWidth: 0 }}
                />
                <button
                  type="button"
                  className="button small icon-only ghost"
                  aria-label="Remove condition"
                  onClick={() => setConditions((prev) => prev.filter((_, i) => i !== index))}
                >
                  <TrashIcon size={14} />
                </button>
              </div>
            ))
          )}
        </div>

        <label className="field">
          <span className="field-label">{mode === 'propose' ? 'Action reason' : 'Task instructions'}</span>
          <textarea
            rows={5}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={mode === 'propose' ? 'Reason recorded on the proposed action…' : 'Describe what the agent should do when this rule fires…'}
            required
          />
        </label>

        {error && <ErrorNote error={error} />}
      </form>
    </Drawer>
  );
}

export function PipelineTab({
  config,
  onUpdated,
}: {
  config: TenantConfigOverview;
  onUpdated: (next: TenantConfigOverview) => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<'rules' | 'yaml'>('rules');
  const [id, setId] = useState(config.pipeline.id ?? 'default');
  const [description, setDescription] = useState(config.pipeline.description ?? '');
  const [maxRunsPerCase, setMaxRunsPerCase] = useState(String(config.pipeline.maxRunsPerCase ?? 10));
  const [maxUsdPerDay, setMaxUsdPerDay] = useState(
    config.pipeline.maxUsdPerDay === null ? '' : String(config.pipeline.maxUsdPerDay),
  );
  const [yaml, setYaml] = useState(config.pipeline.rawYaml ?? '');
  const [editingIndex, setEditingIndex] = useState<number | 'new' | null>(null);
  const [revertOpen, setRevertOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const roleIds = config.roles.map((r) => r.id);

  async function toggleEnabled(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updatePipelineConfig({ enabled });
      onUpdated(updated);
      toast.success(enabled ? 'Automatic pipeline enabled.' : 'Automatic pipeline disabled.');
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveStructured(nextRules: PipelineRuleConfig[], successMessage: string) {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updatePipelineConfig({
        id: id.trim() || 'default',
        description: description.trim(),
        maxRunsPerCase: Number(maxRunsPerCase),
        maxUsdPerDay: maxUsdPerDay.trim() === '' ? null : Number(maxUsdPerDay),
        rules: nextRules,
      });
      onUpdated(updated);
      setYaml(updated.pipeline.rawYaml ?? '');
      toast.success(successMessage);
    } catch (err) {
      setError(toError(err));
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function saveMetadata(event: FormEvent) {
    event.preventDefault();
    try {
      await saveStructured(config.pipeline.rules, 'Pipeline limits saved.');
    } catch {
      // ErrorNote already populated.
    }
  }

  async function saveYaml(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updatePipelineConfig({ rawYaml: yaml });
      onUpdated(updated);
      setId(updated.pipeline.id ?? 'default');
      setDescription(updated.pipeline.description ?? '');
      setMaxRunsPerCase(String(updated.pipeline.maxRunsPerCase ?? 10));
      setMaxUsdPerDay(updated.pipeline.maxUsdPerDay === null ? '' : String(updated.pipeline.maxUsdPerDay));
      setYaml(updated.pipeline.rawYaml ?? '');
      toast.success('Pipeline YAML saved and reloaded.');
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  async function revertToFile() {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updatePipelineConfig({ rawYaml: null });
      onUpdated(updated);
      setId(updated.pipeline.id ?? 'default');
      setDescription(updated.pipeline.description ?? '');
      setMaxRunsPerCase(String(updated.pipeline.maxRunsPerCase ?? 10));
      setMaxUsdPerDay(updated.pipeline.maxUsdPerDay === null ? '' : String(updated.pipeline.maxUsdPerDay));
      setYaml(updated.pipeline.rawYaml ?? '');
      toast.info('Reverted pipeline to file configuration.');
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
      setRevertOpen(false);
    }
  }

  async function moveRule(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= config.pipeline.rules.length) return;
    const next = [...config.pipeline.rules];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    try {
      await saveStructured(next, 'Rule order updated.');
    } catch {
      // ErrorNote already populated.
    }
  }

  async function deleteRule(index: number) {
    const next = config.pipeline.rules.filter((_, i) => i !== index);
    try {
      await saveStructured(next, 'Rule deleted.');
    } catch {
      // ErrorNote already populated.
    }
  }

  const statusTone: PillTone = config.pipeline.active ? 'connected' : config.pipeline.enabled ? 'warning' : 'off';
  const statusLabel = config.pipeline.active ? 'Active' : config.pipeline.enabled ? 'Waiting for runtime' : 'Off';

  return (
    <div className="stack">
      <div className="card card-pad stack">
        <div className="row-between">
          <div>
            <h3>Automatic pipeline</h3>
            <p className="muted small">
              Automatically trigger managed agent runs when case events occur (incoming messages, approved specs, pull requests).
            </p>
          </div>
          <StatusPill tone={statusTone} label={statusLabel} />
        </div>

        <Switch
          checked={config.pipeline.enabled}
          onChange={toggleEnabled}
          disabled={busy}
          label="Enable automatic pipeline"
          description={
            config.pipeline.enabled
              ? 'Matching case events trigger the rules configured below.'
              : 'Pipeline is paused at the configuration level; runs must be started manually.'
          }
        />

        {config.pipeline.runnerRequired && (
          <div className="callout warn">
            <strong>An AI runtime is required.</strong> The pipeline is enabled, but no runtime is ready yet.{' '}
            <a href="#/settings/runtimes">Configure an AI runtime →</a>
          </div>
        )}
      </div>

      {error && <ErrorNote error={error} />}

      <Tabs
        active={mode}
        onChange={setMode}
        tabs={[
          { id: 'rules', label: 'Visual Rules', count: config.pipeline.rules.length },
          { id: 'yaml', label: 'YAML Source' },
        ]}
      />

      {mode === 'rules' ? (
        <div className="stack">
          <form className="card card-pad stack" onSubmit={saveMetadata}>
            <div className="row-between">
              <h3>Pipeline identity &amp; budgets</h3>
              <button type="submit" className="button small primary" disabled={busy}>
                Save settings
              </button>
            </div>
            <div className="field-row">
              <label className="field">
                <span className="field-label">Pipeline ID</span>
                <input value={id} onChange={(e) => setId(e.target.value)} required />
              </label>
              <label className="field">
                <span className="field-label">Max runs per case</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxRunsPerCase}
                  onChange={(e) => setMaxRunsPerCase(e.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Max USD per day</span>
                <input
                  type="number"
                  min={0.01}
                  step="0.5"
                  value={maxUsdPerDay}
                  onChange={(e) => setMaxUsdPerDay(e.target.value)}
                  placeholder="No daily cap"
                />
              </label>
            </div>
            <label className="field">
              <span className="field-label">Description</span>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional summary of this workflow"
              />
            </label>
          </form>

          <div className="section-head">
            <h2>Rules ({config.pipeline.rules.length})</h2>
            <button type="button" className="button small primary" onClick={() => setEditingIndex('new')}>
              <PlusIcon size={14} /> Add rule
            </button>
          </div>

          {config.pipeline.rules.length === 0 ? (
            <div className="empty">
              No pipeline rules yet. Add a rule to start an agent automatically when a case event happens.
            </div>
          ) : (
            <div className="stack-sm">
              {config.pipeline.rules.map((rule, index) => (
                <div key={`${rule.name}-${index}`} className="card pipeline-rule-card">
                  <div className="row-between">
                    <div className="row">
                      <span className="badge mono">#{index + 1}</span>
                      <strong>{rule.name}</strong>
                      <span className="badge">{rule.stage}</span>
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="button small ghost"
                        disabled={busy || index === 0}
                        onClick={() => moveRule(index, -1)}
                        title="Move up"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="button small ghost"
                        disabled={busy || index === config.pipeline.rules.length - 1}
                        onClick={() => moveRule(index, 1)}
                        title="Move down"
                      >
                        ↓
                      </button>
                      <button type="button" className="button small" onClick={() => setEditingIndex(index)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="button small ghost"
                        disabled={busy}
                        onClick={() => deleteRule(index)}
                        aria-label={`Delete ${rule.name}`}
                      >
                        <TrashIcon size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="pipeline-flow">
                    <span className="muted">When</span>
                    <code className="badge">{rule.on}</code>
                    {rule.when && (
                      <>
                        <span className="muted">if</span>
                        <code className="badge">{formatWhen(rule.when)}</code>
                      </>
                    )}
                    <span className="flow-arrow">→</span>
                    {rule.propose ? (
                      <>
                        <span className="muted">propose</span>
                        <code className="badge">{rule.propose.type}</code>
                        <span className="muted">as</span>
                        <a className="badge" href={`#/agents/${encodeURIComponent(rule.propose.agent)}`}>
                          {rule.propose.agent}
                        </a>
                      </>
                    ) : (
                      <>
                        <span className="muted">run</span>
                        <a className="badge" href={`#/agents/${encodeURIComponent(rule.run ?? '')}`}>
                          {rule.run}
                        </a>
                      </>
                    )}
                  </div>
                  <p className="muted small">{rule.propose ? rule.propose.reason : rule.task}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <form className="card card-pad stack" onSubmit={saveYaml}>
          <div className="row-between">
            <div>
              <h3>Pipeline YAML</h3>
              <p className="muted small">
                {config.pipeline.baseFile
                  ? `Base file: ${config.pipeline.baseFile} · Source: ${config.pipeline.source}`
                  : `Source: ${config.pipeline.source}`}
              </p>
            </div>
            {config.pipeline.baseFile && config.pipeline.source === 'console' && (
              <button type="button" className="button small" onClick={() => setRevertOpen(true)} disabled={busy}>
                Revert to file
              </button>
            )}
          </div>
          <textarea
            className="code-text"
            rows={18}
            value={yaml}
            onChange={(e) => setYaml(e.target.value)}
            placeholder="id: default&#10;rules: []"
          />
          <div className="row">
            <button type="submit" className="button primary" disabled={busy || !yaml.trim()}>
              {busy ? 'Saving…' : 'Save YAML'}
            </button>
          </div>
        </form>
      )}

      {editingIndex !== null && (
        <RuleEditorDrawer
          key={editingIndex === 'new' ? 'new' : `${editingIndex}-${config.pipeline.rules[editingIndex]?.name ?? ''}`}
          open
          rule={editingIndex === 'new' ? null : (config.pipeline.rules[editingIndex] ?? null)}
          roles={roleIds}
          onClose={() => setEditingIndex(null)}
          onSave={async (nextRule) => {
            const nextRules =
              editingIndex === 'new'
                ? [...config.pipeline.rules, nextRule]
                : config.pipeline.rules.map((r, i) => (i === editingIndex ? nextRule : r));
            await saveStructured(nextRules, editingIndex === 'new' ? 'Pipeline rule added.' : 'Pipeline rule updated.');
          }}
        />
      )}

      <ConfirmDialog
        open={revertOpen}
        title="Revert pipeline to file?"
        message="This removes the console override and reloads the pipeline from the server file."
        confirmLabel="Revert to file"
        onConfirm={revertToFile}
        onCancel={() => setRevertOpen(false)}
      />
    </div>
  );
}
