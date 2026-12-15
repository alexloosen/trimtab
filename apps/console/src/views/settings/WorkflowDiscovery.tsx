import type {
  Agent, DiscoveredWorkflow, StepMode, StepRole, StepSelectionInput, WorkflowStep, WorkflowStepOverview,
} from '@trimtab/core';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { StatusPill } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';
import { Time } from '../../components/values.tsx';
import { useResource } from '../../lib/resource.ts';
import { useSession } from '../../lib/session.ts';
import { stepTemplate } from '../../lib/worker-template.ts';
import { downloadWorkflow } from '../../lib/workflow-download.ts';

const roles: Record<StepRole, string> = { trigger: 'Trigger', worker: 'Worker', write: 'Possible write', other: 'Other' };
const modes: Record<StepMode, string> = { observe: 'Observe only', control: 'Control starts', govern: 'Govern a write' };
const evidence = { unverified: 'Unverified', observed: 'Observed', controllable: 'Controllable', 'policy-enforced': 'Policy-enforced' };
const statuses = { draft: 'Draft', tested: 'Test passed', active: 'Active', disconnected: 'Disconnected',
  credential_changed: 'Check reporter credential' };

function StepPicker({ workflows, agents, overview, save, busy }: {
  workflows: DiscoveredWorkflow[]; agents: Agent[]; overview: WorkflowStepOverview;
  save: (input: StepSelectionInput) => void; busy: boolean;
}) {
  const [workflowId, setWorkflowId] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [reporterId, setReporterId] = useState('');
  const [step, setStep] = useState('');
  const [mode, setMode] = useState<StepMode>('observe');
  const [actionType, setActionType] = useState('');
  const workflow = workflows.find(w => w.id === workflowId);
  const selected = workflow?.nodes.find(n => n.id === nodeId);
  const connected = (id: string) => overview.links.some(s => s.workflowId === workflowId && s.nodeId === id);
  const reporters = agents.filter(agent => agent.status === 'active' && agent.hasToken);
  function chooseNode(id: string) {
    setNodeId(id);
    setMode('observe');
    setStep('');
    setActionType('');
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workflow || !selected || connected(nodeId) || busy) return;
    save({ workflowId, nodeId, revision: workflow.revision, reporterId, step, mode,
      ...(mode === 'govern' && { actionType }) });
  }
  if (!workflows.length) return <p role="status">No workflows visible. Check the discovery account’s read access.</p>;
  return <form className="stack-sm" onSubmit={submit} aria-label="Select an n8n step">
    <div className="form-grid-2">
      <label className="field"><span>Workflow</span>
        <select value={workflowId} required onChange={e => { setWorkflowId(e.target.value); chooseNode(''); }}>
          <option value="">Choose a workflow ({workflows.length})</option>
          {workflows.map(w => <option key={w.id} value={w.id}>{w.name} · {w.active ? 'Published' : 'Inactive'} · {w.id}</option>)}
        </select>
      </label>
      <label className="field"><span>Workflow step</span>
        <select value={nodeId} disabled={!workflow} required onChange={e => chooseNode(e.target.value)}>
          <option value="">{workflow && !workflow.nodes.length ? 'No steps available' : 'Choose a step'}</option>
          {workflow?.nodes.map(n => <option key={n.id} value={n.id} disabled={connected(n.id)}>
            {roles[n.role]} · {n.name}{n.disabled && ' · Disabled'}{connected(n.id) && ' · Already selected'}
          </option>)}
        </select>
      </label>
    </div>
    {!!workflow?.unavailableNodes && <p className="small">Steps without a usable node ID cannot be connected ({workflow.unavailableNodes}).</p>}
    {selected && <>
      <p className="small muted">Step types are suggestions. Coverage stays unverified until the connected step reports work.</p>
      <div className="form-grid-2">
        <label className="field"><span>Reporting worker</span>
          <select required value={reporterId} onChange={e => setReporterId(e.target.value)}>
            <option value="">Choose a credential</option>
            {reporters.map(a => <option key={a.id}>{a.id}</option>)}
          </select>
        </label>
        <label className="field"><span>Ticket step key</span>
          <input required value={step} onChange={e => setStep(e.target.value)} placeholder="review-ticket"
            maxLength={64} pattern="[a-z][a-z0-9._\-]{0,63}" title="Start with a lowercase letter. Use lowercase letters, numbers, dots, underscores or hyphens." />
        </label>
        <label className="field"><span>What should Trimtab do?</span>
          <select required value={mode} onChange={e => setMode(e.target.value as StepMode)}>
            <option value="observe">{modes.observe}</option>
            {selected.role !== 'trigger' && <>
              <option value="control">{modes.control}</option>
              <option value="govern">{modes.govern}</option>
            </>}
          </select>
        </label>
        {mode === 'govern' && <label className="field"><span>Action under policy</span>
          <select required value={actionType} onChange={e => setActionType(e.target.value)}>
            <option value="">Choose one write</option>
            {overview.actionTypes.map(type => <option key={type}>{type}</option>)}
          </select>
        </label>}
      </div>
      {!reporters.length && <p className="hint">Use Connect a worker to register a reporter first.</p>}
      <p className="hint">{mode === 'observe' ? 'Reports activity only. Triggers can only be observed.'
        : 'Reuse the same key across workflows for the same ticket step. A grant is required before work begins.'}</p>
      {mode === 'govern' && <p className="small">{overview.actionTypes.length
        ? 'Disable the direct write in n8n. Only the selected action sent through Trimtab will go through policy.'
        : 'Configure a real write connector outside Shadow Mode before selecting an action.'}</p>}
      <div className="row"><button className="button primary" disabled={busy || !reporterId || !step || connected(nodeId) ||
        (mode === 'govern' && !actionType)}>Save draft</button></div>
    </>}
  </form>;
}

function StepConnection({ link, base, changed, disabled, configured, update, focus }: {
  link: WorkflowStep; base: string; changed: boolean; disabled: boolean; configured: boolean; focus: boolean;
  update: (link: WorkflowStep, operation: 'activate' | 'disconnect') => void;
}) {
  const { tenant } = useSession();
  const [error, setError] = useState<Error>();
  const [confirm, setConfirm] = useState(false);
  const active = link.status === 'active';
  const coverage = changed || !configured ? 'unverified' : link.coverage;
  const summary = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (focus) summary.current?.focus();
  }, [focus]);
  function download(check: boolean) {
    try {
      downloadWorkflow(stepTemplate(link, base, tenant.id, check), link.step + (check ? '-check' : '-step'));
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Check the service address.'));
    }
  }
  return <details className="step-connection" open={focus || undefined}>
    <summary ref={summary}>{link.workflowName} · {link.node.name}{' '}
      <StatusPill label={!configured ? 'Discovery off' : changed ? 'Workflow changed' : statuses[link.status]}
        tone={!configured || changed ? 'warning' : active ? 'connected' : 'off'} />{' '}
      <StatusPill label={evidence[coverage]} tone={coverage === 'policy-enforced' ? 'connected' : coverage === 'unverified' ? 'off' : 'info'} />
    </summary>
    <div className="stack-sm">
      <p className="small">{modes[link.mode]}{link.actionType && <> · <strong>{link.actionType}</strong></>} · Reported by <strong>{link.reporterId}</strong>
        {' '}· Step <code>{link.step}</code> · Workflow <code>{link.workflowId}</code></p>
      {link.node.disabled && <p className="small muted">The original n8n node was disabled at the last check.</p>}
      {changed && <p className="small">The latest scan differs from the saved version.
        Drain existing work, check the parent and run the step check again. Activate each affected step after testing.</p>}
      {link.testedAt && <p className="hint">Last check <Time iso={link.testedAt} /> · Version {link.revision.slice(0, 10)}</p>}
      {active ? <p className="small">
        {link.lastReport && link.caseId ? <><a href={'#/cases/' + link.caseId}>Open latest case</a> · Last report <Time iso={link.lastReport} /></>
          : 'Waiting for the first report from this connection.'}
        {link.mode === 'govern' && (coverage === 'policy-enforced'
          ? ' Trimtab executed the selected action under policy. Direct writes in n8n remain outside this check.'
          : ' A start grant can control work. The write still needs a matching execution under policy.')}
      </p> : <>
        <p className="small">Import the helper into n8n. Select the Header Auth credential for <strong>{tenant.id}/{link.reporterId}</strong>.
          Restrict calls to this parent and publish the helper. Call it once per ticket and wait for its result.</p>
        <p className="hint">Map the ticket reference and title, plus the parent workflow and execution IDs as strings.
          {link.mode === 'observe' ? ' The result observed records activity only.' :
            <> Pass a positive request revision. Continue only on <strong>start</strong> with a run.</>}
          {link.mode === 'govern' && ' Disable the original node. Use Propose action with the run and Read outcome with the action ID.'}
          {' '}Use Report activity from Connect a worker to finish the run.</p>
        <p className="small">Run the step check manually with the same credential after wiring the parent. It creates no case or write.</p>
      </>}
      <div className="row">
        <button className="button small" onClick={() => download(false)}>Download step helper</button>
        {(!active || changed) && <>
          <button className="button small" onClick={() => download(true)}>Download step check</button>
          <button className="button small primary" disabled={!configured || disabled || changed || link.status !== 'tested'}
            onClick={() => update(link, 'activate')}>Activate step</button>
        </>}
        <button className="button small" aria-expanded={confirm} onClick={() => setConfirm(!confirm)}>Disconnect step</button>
      </div>
      {error && <ErrorNote error={error} />}
      {confirm && <div className="stack-sm">
        <p className="small">Pause the parent and drain outstanding work first. Disconnect blocks new starts and proposals.
          Existing actions and history remain. Reconnecting requires a new helper and check.</p>
        <div className="row"><button className="button small" disabled={disabled} onClick={() => update(link, 'disconnect')}>Confirm disconnect</button></div>
      </div>}
    </div>
  </details>;
}

export function WorkflowDiscovery({ agents, base, hasMappings }: { agents: Agent[]; base: string; hasMappings: boolean }) {
  const overview = useResource('workflow-steps', api.workflowSteps, 5000);
  const [scan, setScan] = useState<DiscoveredWorkflow[]>();
  const [changed, setChanged] = useState(new Map<string, number>());
  const [focused, setFocused] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const button = useRef<HTMLButtonElement>(null);
  const removed = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const toast = useToast();
  useLayoutEffect(() => {
    if (!busy && removed.current && overview.data && !overview.data.links.some(link => link.id === removed.current)) {
      removed.current = null;
      (button.current ?? heading.current)?.focus();
    }
  }, [busy, overview.data]);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Check the n8n connection.'));
    } finally {
      setBusy(false);
      overview.reload();
    }
  }
  function save(input: StepSelectionInput) {
    void run(async () => {
      const draft = await api.selectWorkflowStep(input);
      setScan(undefined);
      setFocused(draft.id);
      toast.success('Draft saved. Test it before activation.');
    });
  }
  function update(link: WorkflowStep, operation: 'activate' | 'disconnect') {
    void run(async () => {
      const result = await api.changeWorkflowStep(link, operation);
      toast.success(statuses[result.status]);
      if (operation === 'disconnect') removed.current = link.id;
    });
  }
  const data = overview.data;
  return <section className="card card-pad stack workflow-discovery" aria-label="Existing n8n steps">
    <div className="row-between">
      <div><h2 tabIndex={-1} ref={heading}>Existing n8n steps</h2><p className="small muted">Inspect workflows without editing them.</p></div>
      {data?.configured && <button className="button" ref={button} disabled={busy || !!overview.error} aria-expanded={!!scan}
        onClick={() => {
          if (scan) setScan(undefined);
          else void run(async () => {
            const workflows = await api.discoverWorkflows();
            setScan(workflows);
            const stale = data.links.filter(link => !workflows.some(w => w.id === link.workflowId && w.revision === link.revision));
            setChanged(new Map(stale.map(link => [link.id, link.version])));
          });
        }}>{scan ? 'Close discovery' : 'Discover workflows'}</button>}
    </div>
    {overview.loading && <p role="status">Loading step connections…</p>}
    {busy && <p role="status">Checking step connections…</p>}
    {overview.error && <ErrorNote error={overview.error} />}
    {error && <ErrorNote error={error} />}
    {data && !data.configured && <details><summary>Set up read-only discovery</summary>
      <p className="hint">Configure TRIMTAB_N8N_DISCOVERY_URL and TRIMTAB_N8N_DISCOVERY_API_KEY on the server.
        Use a separate key with workflow read access. Worker registration is available without discovery.</p>
    </details>}
    {data?.configured && scan && <StepPicker workflows={scan} agents={agents} overview={data} busy={busy || !!overview.error} save={save} />}
    {data?.links.map(link => <StepConnection key={link.id} link={link} base={base} focus={link.id === focused}
      disabled={busy || !!overview.error} configured={data.configured} update={update}
      changed={changed.get(link.id) === link.version} />)}
    {data && data.links.length > 0 && <p className="small muted">Coverage reflects the latest connected run. Each start checks the saved version.</p>}
    {data && !hasMappings && !scan && !data.links.length && <p className="small">
      No workflows connected here yet. Use New connection for field mapping or Connect a worker for shared tickets.
      Find registered workers in <a href="#/agents">Agents</a> and their activity in <a href="#/cases">Cases</a>.
    </p>}
  </section>;
}
