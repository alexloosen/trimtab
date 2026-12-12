import type { TenantConfigOverview } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../../api.ts';
import { ErrorNote } from '../../components/page.tsx';
import { useResource } from '../../lib/resource.ts';
import { useSession } from '../../lib/session.ts';

function PracticeDecision() {
  const [outcome, setOutcome] = useState<'approved' | 'rejected' | null>(null);
  return (
    <div className="stack-sm">
      <h3>Practice decision · Simulated</h3>
      <p>This example stays in this browser. It sends no mail and creates no cases or audit entries.</p>
      <p>A support agent wants to tell a customer that their export is ready. The example policy requires approval for outgoing mail.</p>
      <blockquote>
        <strong>To customer@example.com · Export ready</strong>
        <p>Your requested CSV is ready in the downloads area.</p>
      </blockquote>
      {outcome ? (
        <div role="status">
          <p>Practice decision {outcome}. {outcome === 'approved'
            ? 'A live approval would release the message for delivery. A retraction would be a separate email.'
            : 'A rejection stops the proposed message.'} Nothing was sent.</p>
          <button type="button" className="button" onClick={() => setOutcome(null)}>Try again</button>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="button primary" onClick={() => setOutcome('approved')}>Simulate approval</button>
          <button type="button" className="button" onClick={() => setOutcome('rejected')}>Simulate rejection</button>
        </div>
      )}
    </div>
  );
}

function ProjectChecklist({ config }: { config: TenantConfigOverview }) {
  const readiness = useResource('setup-readiness', api.readiness, 30000);
  const policy = useResource('setup-policy', api.policy);
  const cases = useResource('setup-cases', api.cases);
  const error = policy.error ?? cases.error;
  if (error) return <ErrorNote error={error} />;
  if (!policy.data || !cases.data) return <p>Checking project settings…</p>;
  const grants = policy.data.agents;
  const runtimes = config.runtimes.providers.filter(provider => provider.available && provider.enabled);
  const roles = config.roles.filter(role => role.workspace && runtimes.some(provider => provider.id === role.runtime));
  const usable = roles.find(role => !grants || grants[role.id]?.may?.length);
  const steps = [
    { done: config.github.enabled && config.github.hasToken && config.github.repos.length > 0,
      href: '#/settings/integrations', label: 'Connect a test repository', detail: 'Use a token scoped to the test project and its draft pull requests.' },
    { done: runtimes.length > 0, href: '#/settings/runtimes', label: 'Enable a runtime', detail: 'Check the provider account and its workspace access.' },
    { done: roles.length > 0, href: '#/agents', label: 'Assign a workspace role', detail: 'Choose a managed role with repository access and a ready runtime.' },
    { done: !roles.length || !!usable, href: '#/policy/capabilities', label: 'Review missing permissions', detail: 'The available workspace roles have no grants. Propose only the permissions they need.' },
    { done: cases.data.length > 0, href: '#/cases?new', label: 'Open a first test case', detail: 'Use synthetic data. Configured integrations may have real effects.' },
  ].filter(step => !step.done);
  return (
    <>
      <h3>Project checklist</h3>
      <p>Administrator access is required for project configuration. Verify the intended target with the <a href="#/policy/check">permission checker</a> before starting work.</p>
      {readiness.error && <ErrorNote error={readiness.error} />}
      {readiness.data && !readiness.data.ready && (
        <aside className="callout warn">
          <strong>Resolve these installation issues before starting</strong>
          <ul>{readiness.data.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
        </aside>
      )}
      {readiness.data?.ready && steps.length === 0 && <p>Basic settings are in place. Review the first result in <a href="#/cases">Cases</a>.</p>}
      <ol>{steps.map(step => <li key={step.href}><a href={step.href}>{step.label}</a> · {step.detail}</li>)}</ol>
    </>
  );
}

export function GettingStarted({ config }: { config: TenantConfigOverview }) {
  const { tenant, user } = useSession();
  const key = 'setup-goal:' + tenant.id + ':' + user.id;
  const [project, setProject] = useState(() => sessionStorage.getItem(key) === 'project');
  function choose(next: boolean) {
    sessionStorage.setItem(key, next ? 'project' : 'practice');
    setProject(next);
  }
  return (
    <section className="card stack">
      <h2>Get started in {tenant.name}</h2>
      <div className="row">
        <button type="button" className="button" aria-pressed={!project} onClick={() => choose(false)}>Practice without credentials</button>
        <button type="button" className="button" aria-pressed={project} onClick={() => choose(true)}>Set up a project</button>
      </div>
      {project ? <ProjectChecklist config={config} /> : <PracticeDecision />}
    </section>
  );
}
