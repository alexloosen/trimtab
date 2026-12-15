import type { Agent } from '@trimtab/core';
import { isAgentId } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { SecretNotice } from '../../components/SecretNotice.tsx';
import { Tabs } from '../../components/ui/Primitives.tsx';
import { useSession } from '../../lib/session.ts';
import { apiBase } from '../../lib/workflow-template.ts';
import { workerSteps, workerTemplate, type WorkerStep } from '../../lib/worker-template.ts';
import { downloadWorkflow } from '../../lib/workflow-download.ts';

function Guide({ reporter, base }: { reporter: string; base: string }) {
  const { tenant } = useSession();
  const identity = tenant.id + '/' + reporter;
  const [mode, setMode] = useState<'n8n' | 'direct'>('n8n');
  let address: string;
  try {
    address = apiBase(base);
  } catch (error) {
    return <ErrorNote error={error instanceof Error ? error : new Error('Check the service address.')} />;
  }
  function download(kind: WorkerStep) {
    downloadWorkflow(workerTemplate(kind, base, tenant.id, reporter), 'worker-' + reporter + '-' + kind);
  }
  return <section className="stack-sm" aria-label="Worker instructions">
    <Tabs active={mode} onChange={setMode} tabs={[{ id: 'n8n', label: 'n8n' }, { id: 'direct', label: 'Direct worker' }]} />
    <h3>Check the credential</h3>
    {mode === 'n8n' ? <>
      <p className="small">In n8n, name a Header Auth credential <strong>Trimtab · {identity}</strong>.
        Set <code>Authorization</code> to <code>Bearer</code>, a space and the token. Import the check, select that credential and run it manually.</p>
      <div className="row"><button className="button small" onClick={() => download('check')}>Download credential check</button></div>
      <p className="hint">Check for <strong>{reporter}</strong> in the result. This creates no case and tests no write.</p>
      <h3>Connect an existing workflow</h3>
      <p className="small">Import each helper you need. Select the same credential on every HTTP node, restrict callers and publish the helper.
        Call it with Execute Sub-workflow, waiting for completion. Pass one item per call.</p>
      <div className="row">
        <button className="button small primary" onClick={() => download('claim')}>{workerSteps.claim}</button>
        <button className="button small" onClick={() => download('report')}>{workerSteps.report}</button>
      </div>
      <p className="hint">Use the same ticket reference across workflows. Map the parent execution and workflow IDs.
        Start the worker only when the claim returns <strong>start</strong> with a run. Pass that run to Report activity from sequence 2.
        This supports pausing new starts. A running n8n job still needs to be stopped at its source.</p>
      <details>
        <summary>Put a write under policy</summary>
        <div className="stack-sm">
          <p className="small">Check the agent’s <a href="#/policy">policy</a> grant, Shadow Mode and executor first. Replace the original write.
            Reuse one proposal key for retries of that write on this run. Wait for the matching executed action before reporting success.</p>
          <div className="row">
            <button className="button small" onClick={() => download('propose')}>{workerSteps.propose}</button>
            <button className="button small" onClick={() => download('outcome')}>{workerSteps.outcome}</button>
          </div>
        </div>
      </details>
    </> : <>
      <p className="small">Store the token in the worker’s secret manager. Send <code>Authorization</code> with the Bearer token
        and <code>X-Trimtab-Worker</code> set to <strong>{identity}</strong> on each request.</p>
      <code className="worker-endpoint">GET {address}/external-runs/capabilities</code>
      <p className="hint">Expect reporter <strong>{reporter}</strong>, reporting version 2, stepClaims 1 and proposalKeys 1.
        This read creates no work. Check policy grants separately.</p>
      <h3>Join the ticket history</h3>
      <p className="small">Open the same external reference, claim the step and report the granted run over REST.
        Only advertise a stop channel if your worker handles acknowledgements and cleanup.
        See <code>docs/workers.md</code> for the calls and MCP limits.</p>
    </>}
  </section>;
}

export function WorkerSetup({ agents, base, close, reload }: {
  agents: Agent[]; base: string; close: () => void; reload: () => void;
}) {
  const { tenant } = useSession();
  const available = agents.filter(agent => agent.status === 'active' && agent.hasToken);
  const [registering, setRegistering] = useState(available.length === 0);
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState<{ id: string; token: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const reporter = available.find(agent => agent.id === selected);
  const id = name.trim();
  const duplicate = agents.some(agent => agent.id === id);
  async function register(event: FormEvent) {
    event.preventDefault();
    if (busy || duplicate || !isAgentId(id)) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.registerAgent(id, 'External ticket worker', null);
      setSelected(result.agent.id);
      setSecret({ id: result.agent.id, token: result.token });
      setRegistering(false);
      setName('');
      reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Registration failed.'));
    } finally {
      setBusy(false);
    }
  }
  return <section id="worker-guide" tabIndex={-1} className="card card-pad stack worker-setup" aria-label="Connect a worker">
    <div className="row-between">
      <h2>Connect a worker</h2>
      {!secret && <button className="button small" onClick={close} disabled={busy}>Close guide</button>}
    </div>
    {secret ? <SecretNotice title={'Token for ' + tenant.id + '/' + secret.id} secret={secret.token}
      hint="Shown once. Save it under this worker’s name in your secret manager or n8n Header Auth. Keep it out of workflow inputs."
      onDone={() => setSecret(undefined)} /> : <>
      <p className="small">Use this path when several workflows or workers share one ticket. Registration gives the worker an identity.
        Project access and policy still apply.</p>
      {registering ? <form className="stack-sm" onSubmit={register}>
        <label className="field"><span>New worker ID</span>
          <input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="ticket-reviewer" disabled={busy} />
        </label>
        <p className="hint">{duplicate ? 'This ID is already registered. Select the existing agent or choose another ID.'
          : 'Use lowercase letters, digits, dots, underscores or hyphens. You will see the token once.'}</p>
        <div className="row">
          <button type="submit" className="button primary" disabled={!isAgentId(id) || duplicate || busy}>Register worker</button>
          {!!available.length && <button type="button" className="button" disabled={busy}
            onClick={() => { setError(undefined); setRegistering(false); }}>Use existing agent</button>}
        </div>
        {error && <ErrorNote error={error} />}
      </form> : <>
        <label className="field"><span>Worker credential</span>
          <select value={reporter?.id ?? ''} onChange={event => setSelected(event.target.value)}>
            <option value="">Choose an active agent</option>
            {available.map(agent => <option key={agent.id} value={agent.id}>{tenant.id}/{agent.id}</option>)}
          </select>
        </label>
        <div className="row"><button className="button small" onClick={() => setRegistering(true)}>Register a new worker</button></div>
        {reporter && <Guide key={reporter.id} reporter={reporter.id} base={base} />}
      </>}
    </>}
  </section>;
}
