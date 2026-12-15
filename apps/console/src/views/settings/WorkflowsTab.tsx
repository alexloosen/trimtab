import type { Agent, TenantConfigOverview, WorkflowConnection, WorkflowMapping } from '@trimtab/core';
import { WORKFLOW_WRITE, workflowInput } from '@trimtab/core/domain';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { StatusPill } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';
import { Time } from '../../components/values.tsx';
import { useResource } from '../../lib/resource.ts';
import { executorTemplate, workflowTemplate } from '../../lib/workflow-template.ts';
import { downloadWorkflow } from '../../lib/workflow-download.ts';
import { WorkerSetup } from './WorkerSetup.tsx';
import { WorkflowDiscovery } from './WorkflowDiscovery.tsx';

const example = 'number\tlabel\tlink\tregion\ttotal\trevision\nINV-42\tDecember supplies\thttps://example.org/invoices/42\tWest\t125\t1';
const events = ['start', 'progress', 'waiting', 'succeeded', 'failed'];

function columns(text: string) {
  const lines = text.trimEnd().split(/\r?\n/);
  const separator = lines[0]?.includes('\t') ? '\t' : ',';
  const names = lines[0]?.split(separator).map(name => name.trim()) ?? [];
  const values = lines[1]?.split(separator) ?? [];
  if (lines.length !== 2 || names.length !== values.length || names.length !== new Set(names).size ||
      names.some(name => !name || name.length > 48)) return {};
  return Object.fromEntries(names.map((name, i) => [name, values[i]?.trim()]));
}

function preview(mapping: WorkflowMapping, sample: Record<string, unknown>) {
  try {
    return { input: workflowInput(mapping, sample) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Check the selected fields.' };
  }
}

function Setup({ agents, close, existing }: { agents: Agent[]; close: () => void; existing?: WorkflowConnection }) {
  const [sample, setSample] = useState(example);
  const [mapping, setMapping] = useState<WorkflowMapping>(existing ? {
    ...existing, write: { step: 'Post invoice', revision: 'revision', amount: 'total', threshold: 100, timeoutMinutes: 30 },
  } : {
    reporterId: '', name: 'Invoice intake', reference: 'number', title: 'label', source: 'link', fields: ['region'],
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error>();
  const toast = useToast();
  const data = columns(sample);
  const keys = Object.keys(data);
  const { write } = mapping;
  const result = preview(mapping, data);
  function patch(changes: Partial<WorkflowMapping>) {
    setMapping(current => ({ ...current, ...changes }));
  }
  function picker(label: string, value: string, change: (key: string) => void, optional = false) {
    return <label className="field"><span>{label}</span>
      <select value={value} required={!optional} onChange={event => change(event.target.value)}>
        <option value="">{optional ? 'Omit link' : 'Choose a column'}</option>
        {keys.map(key => <option key={key}>{key}</option>)}
      </select>
    </label>;
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!result.input || saving) return;
    setSaving(true);
    try {
      if (existing && write) {
        await api.addWorkflowApproval(existing.id, write);
        toast.success('Write added. Test the executor before restarting the source.');
      } else {
        await api.createWorkflow(mapping);
        toast.success('Mapping saved. Check delivery from n8n to start reporting.');
      }
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Unable to save the mapping.'));
      setSaving(false);
    }
  }

  return <form className="card card-pad stack" onSubmit={save}>
    <h2>{existing ? 'Add approval to ' + existing.name : 'Connect a workflow'}</h2>
    {existing ? <p>Pause triggers before saving. Keep the existing columns and add the amount and revision to the sample.
      Download the updated workflow after the return check. Prior reports stay on the same cases.</p> : <>
    <div className="form-grid-2">
      <label className="field"><span>Workflow name</span>
        <input required maxLength={80} value={mapping.name} onChange={e => patch({ name: e.target.value })} />
      </label>
      <label className="field"><span>Reporting agent</span>
        <select required value={mapping.reporterId} onChange={e => patch({ reporterId: e.target.value })}>
          <option value="">Choose a registered agent</option>
          {agents.filter(agent => agent.status === 'active' && agent.hasToken).map(agent => <option key={agent.id}>{agent.id}</option>)}
        </select>
      </label>
    </div>
    <p className="hint">Register a dedicated agent in <a href="#/agents">Agents</a>. Save its token once in n8n Header Auth.
      Use the header <code>Authorization</code> with <code>Bearer </code> followed by the token. Keep it out of samples.</p>
    </>}
    <label className="field"><span>Sample columns and one row</span>
      <textarea rows={3} value={sample} maxLength={8000} spellCheck={false} onChange={e => {
        setSample(e.target.value);
        if (!existing) patch({ reference: '', title: '', source: undefined, fields: [], write: undefined });
      }} />
    </label>
    <p className="hint">Paste two spreadsheet rows separated by a line break. Use tab-separated cells or simple comma-separated values.
      The sample stays in this browser. Use synthetic data.</p>
    {!keys.length && <p role="alert" className="error-note">Use unique headers and one value per column.</p>}
    {existing ? <p>Keep these columns · {[existing.reference, existing.title, existing.source, ...existing.fields].filter(Boolean).join(', ')}</p> : <>
    <div className="form-grid-2">
      {picker('Business reference', mapping.reference, reference => patch({ reference }))}
      {picker('Case title', mapping.title, title => patch({ title }))}
      {picker('Source link', mapping.source ?? '', source => patch({ source: source || undefined }), true)}
    </div>
    <div className="stack-sm" role="group" aria-label="Safe fields">
      <strong>Additional safe fields</strong>
      <div className="row">
        {keys.filter(key => ![mapping.reference, mapping.title, mapping.source].includes(key)).map(key =>
          <label key={key} className="row small"><input type="checkbox" checked={mapping.fields.includes(key)}
            disabled={!mapping.fields.includes(key) && mapping.fields.length >= 8}
            onChange={e => patch({ fields: e.target.checked ? [...mapping.fields, key] : mapping.fields.filter(k => k !== key) })} />{key}</label>)}
      </div>
    </div>
    <label className="row"><input type="checkbox" checked={!!write} onChange={e => patch({ write: e.target.checked ? {
      step: 'Post invoice', revision: keys.includes('revision') ? 'revision' : '', amount: keys.includes('total') ? 'total' : '',
      threshold: 100, timeoutMinutes: 30,
    } : undefined })} />Require approval for one write</label>
    </>}
    {write ? <>
      <p className="small">Only the selected test ledger write can be blocked. Use one currency and an increasing revision.
        Repeat protection is always on. The active policy can require more review or deny the write.</p>
      <div className="form-grid-2">
        <label className="field"><span>Write step</span><input value={write.step} required maxLength={80}
          onChange={e => patch({ write: { ...write, step: e.target.value } })} /></label>
        {picker('Revision', write.revision, revision => patch({ write: { ...write, revision } }))}
        {picker('Amount', write.amount, amount => patch({ write: { ...write, amount } }))}
        <label className="field"><span>Require approval above</span>
          <input type="number" step="0.01" min="0" max="1000000000000" required value={Number.isFinite(write.threshold) ? write.threshold : ''}
            onChange={e => patch({ write: { ...write, threshold: e.target.valueAsNumber } })} /></label>
        <label className="field"><span>Approval timeout in minutes</span>
          <input type="number" min="1" max="10080" required value={Number.isFinite(write.timeoutMinutes) ? write.timeoutMinutes : ''}
            onChange={e => patch({ write: { ...write, timeoutMinutes: e.target.valueAsNumber } })} /></label>
      </div>
    </> : <p className="small">Observe only. Trimtab records reports. The source remains in control of every step.</p>}
    <section className="stack-sm" aria-label="Storage preview">
      <h3>What Trimtab will store</h3>
      {result.input ? <>
        <p><strong>{result.input.title}</strong> · {result.input.reference}</p>
        {result.input.url && <span>{result.input.url}</span>}
        {Object.entries(result.input.fields).map(([field, value]) => <span key={field}>{field} · {String(value)}</span>)}
        {write && <span>Revision {result.input.revision} · Amount {result.input.amount} · {Number(result.input.amount) > write.threshold
          ? 'Requires approval' : 'Subject to policy'}</span>}
      </> : <p className="hint">{result.error}</p>}
      <p className="hint">Saving stores the mapping. The sample stays in this browser. The generated n8n workflow sends the selected
        fields to Trimtab. Each run also records the reporter, workflow and execution IDs, stages and timestamps.
        New executions with the same reference use the same case.</p>
    </section>
    {error && <ErrorNote error={error} />}
    <div className="row">
      <button className="button primary" disabled={!result.input || !mapping.reporterId || saving}>
        {existing ? 'Save approval step' : 'Save connection'}
      </button>
      <button className="button" type="button" disabled={saving} onClick={close}>Cancel</button>
    </div>
  </form>;
}

const statuses = {
  unverified: 'Delivery check needed', observing: 'Observing', awaiting_executor: 'Check the executor',
  enabled: 'Approval enabled', disconnected: 'Disconnected', credential_changed: 'Check reporter credential',
};

function Connection({ item, base, reload }: { item: WorkflowConnection; base: string; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<Error>();
  const toast = useToast();
  const connected = item.status !== 'disconnected';
  const active = ['enabled', 'observing'].includes(item.status);
  const missing = events.filter(event => !item.coverage.includes(event));
  function download(kind: 'check' | 'workflow' | 'executor') {
    try {
      const flow = kind === 'executor' ? executorTemplate(base) : workflowTemplate(item, base, kind === 'check');
      downloadWorkflow(flow, kind);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Check the service address.'));
    }
  }
  async function change(operation: 'enable' | 'disconnect' | 'reconnect') {
    setBusy(true);
    setError(undefined);
    try {
      const next = await api.changeWorkflow(item.id, operation);
      toast.success(statuses[next.status]);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Check the connection.'));
    } finally {
      setBusy(false);
      reload();
    }
  }
  return <section className="card card-pad stack-sm">
    <div className="row-between"><h2>{item.name}</h2>
      <StatusPill label={statuses[item.status]} tone={active ? 'connected' : connected ? 'warning' : 'off'} />
    </div>
    <p>Reported by <strong>{item.reporterId}</strong> · Case key <code>{item.reference}</code>
      {item.write ? <> · Revision <code>{item.write.revision}</code></> : ' · Observe only'}</p>
    {item.write && <p>Only <strong>{item.write.step}</strong> can be blocked. Above {item.write.threshold}, approval is required.
      The write expires after {item.write.timeoutMinutes} minutes. Other steps are observed.</p>}
    <div className="row small">
      <span>Last check {item.lastProbe ? <Time iso={item.lastProbe} /> : 'never'}</span>
      <span>Last report {item.lastReport ? <Time iso={item.lastReport} /> : 'never'}</span>
      <span>{item.openRuns} open · {item.pendingActions} pending actions</span>
    </div>
    <p className="small muted">{missing.length ? 'Partial coverage. Still unseen — ' + missing.join(', ') : 'All five report types received.'}</p>
    {item.issue && <p className="error-note">{item.issue}</p>}
    {item.status === 'credential_changed' && <p role="alert">Check the agent status and update the token in n8n. Repeat the delivery check.</p>}
    {connected && <>
      <p className="small">Import the check in n8n, select the reporting agent’s Header Auth credential and run it manually.
        It creates no case. If the check never arrives, inspect the n8n execution for DNS, HTTPS or sign-in errors.</p>
      {item.write && <p className="small">The return test sends a connection ID and a one-time challenge to n8n. Approved writes send
        the step, reference, amount, revision, selected fields, expiry, executor address, action and case IDs and approval details.
        The executor returns a receipt for the action.</p>}
      {item.write && <p className="small">In <a href="#/settings/integrations">Integrations</a>, open n8n, set the server and header token, then add
        the guided test ledger under Action types. Publish the executor once. Use <code>x-trimtab-token</code> on its webhook and
        the reporter credential on the receipt request. Check the <a href="#/policy">policy</a> grant for <code>{WORKFLOW_WRITE}</code>.</p>}
      <div className="row">
        <button className="button small" onClick={() => download('check')}>Download delivery check</button>
        {item.write && <>
          <button className="button small" onClick={() => download('executor')}>Download executor</button>
          <button className="button small" disabled={busy || !['awaiting_executor', 'enabled'].includes(item.status)}
            onClick={() => void change('enable')}>Test return path and enable</button>
        </>}
        {active && <button className="button small primary" onClick={() => download('workflow')}>Download n8n workflow</button>}
        {item.status === 'observing' && <button className="button small" ref={addButton}
          disabled={!!item.openRuns || !!item.pendingActions} onClick={() => setAdding(true)}>Add approval</button>}
      </div>
      {item.status === 'observing' && !!item.openRuns && <p className="hint">Finish all open runs before adding approval.</p>}
      {adding && item.status === 'observing' && <Setup existing={item} agents={[]} close={() => {
        setAdding(false);
        reload();
        addButton.current?.focus();
      }} />}
      {active && <p className="hint">Choose the agent credential on every HTTP node. Test with the example first. Replace the example with one input item
        per execution and connect your source error output. {item.write && 'Remove the original write path before connecting the governed step.'}</p>}
    </>}
    {error && <ErrorNote error={error} />}
    <details>
      <summary>{connected ? 'Disconnect safely' : 'Restore this connection'}</summary>
      <p className="small">Pause source triggers first. Decide pending actions and reconcile open runs in Cases.
        Keep the executor and credentials until all outcomes are known. Disconnecting preserves history and revision checks.</p>
      <button className="button small" disabled={busy || !!item.pendingActions || !!item.openRuns}
        onClick={() => void change(connected ? 'disconnect' : 'reconnect')}>{connected ? 'Disconnect' : 'Reconnect'}</button>
    </details>
  </section>;
}

export function WorkflowsTab({ config }: { config: TenantConfigOverview }) {
  const workflows = useResource('workflows', api.workflows, 5000);
  const agents = useResource('workflow-reporters', api.agents);
  const [creating, setCreating] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const workerButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const base = config.system.publicUrl || location.origin;
  const error = workflows.error ?? agents.error;
  function close() {
    setCreating(false);
    workflows.reload();
    trigger.current?.focus();
  }
  return <div className="stack">
    <div className="row-between">
      <div><h2>Workflow connections</h2><p className="small muted">n8n and direct workers send reports to {base}.</p></div>
      <div className="row">
        <button type="button" className="button" ref={workerButton} disabled={!!error || !agents.data || !workflows.data || creating}
          aria-expanded={connecting} onClick={() => {
            if (connecting) document.getElementById('worker-guide')?.focus();
            else setConnecting(true);
          }}>Connect a worker</button>
        <button type="button" className="button primary" ref={trigger} disabled={!!error || !agents.data || !workflows.data || connecting}
          onClick={() => setCreating(true)}>New connection</button>
      </div>
    </div>
    {error && <ErrorNote error={error} />}
    {workflows.loading && <p role="status">Loading workflow connections…</p>}
    {connecting && agents.data && workflows.data && <WorkerSetup agents={agents.data} base={base} reload={agents.reload}
      close={() => { setConnecting(false); workerButton.current?.focus(); }} />}
    {creating && agents.data && !error && <Setup agents={agents.data} close={close} />}
    {!creating && !connecting && !error && agents.data && workflows.data &&
      <WorkflowDiscovery agents={agents.data} base={base} hasMappings={workflows.data.length > 0} />}
    {!error && workflows.data?.map(item => <Connection key={item.id} item={item} base={base} reload={workflows.reload} />)}
  </div>;
}
