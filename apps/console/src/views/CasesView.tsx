import type { CaseSummary } from '@trimtab/core';
import { ActivityNotice, CaseActivity } from '../components/CaseActivity.tsx';
import { CaseSignals, MotionPreference, TicketStatus } from '../components/CaseSignals.tsx';
import { caseReference } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { Empty, PageHeader } from '../components/page.tsx';
import { Drawer } from '../components/ui/Drawer.tsx';
import { PlusIcon, SearchIcon, TrashIcon } from '../components/ui/Icons.tsx';
import { ConfirmDialog } from '../components/ui/Modal.tsx';
import { Disclosure, Tabs } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { Time } from '../components/values.tsx';
import { attentionPriority, hasPause, runningFirst, runningSteps } from '../lib/case-progress.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, canWork, useSession } from '../lib/session.ts';

type CaseFilter = 'all' | 'waiting' | 'paused' | 'attention';

function NewCaseDrawer({
  open,
  runner,
  onCreated,
  onClose,
}: {
  open: boolean;
  runner: RunnerInfo | undefined;
  onCreated: (caseId: string, startedRole: string | null, runError?: string, reused?: boolean) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [url, setUrl] = useState('');
  const [startRole, setStartRole] = useState('');
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { user } = useSession();
  const repos = user.projects ? Object.keys(user.projects.repositories).filter(name => canWork(user, 'approver', name)) : runner?.repos ?? [];
  const effectiveRepo = repo || repos[0] || '';
  const roles = runner?.enabled ? runner.roles.filter(role => !user.projects || role.repository === effectiveRepo) : [];
  const selectedRole = roles.find((role) => role.id === startRole) ?? null;
  const needsRepoPicker = Boolean(!user.projects && selectedRole?.workspace && repos.length > 1);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    setBusy(true);
    setError(null);
    try {
      const trimmedDescription = description.trim();
      const trimmedRef = externalRef.trim();
      const trimmedUrl = url.trim();
      const { data: opened, status } = await api.openCase({
        title: trimmedTitle,
        ...(user.projects && { repository: effectiveRepo }),
        source: 'console',
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
        ...(trimmedRef ? { externalRef: trimmedRef } : {}),
        ...(trimmedUrl ? { url: trimmedUrl } : {}),
      });
      let runError: string | undefined;
      if (selectedRole && status === 201) {
        try {
          await api.startRun(opened.id, {
            agentId: selectedRole.id,
            task: trimmedDescription || trimmedTitle,
            ...(selectedRole.workspace && effectiveRepo ? { repo: effectiveRepo } : {}),
          });
        } catch (e) {
          runError = e instanceof Error ? e.message : String(e);
        }
      }
      setTitle('');
      setDescription('');
      setExternalRef('');
      setUrl('');
      setStartRole('');
      setRepo('');
      onCreated(opened.id, runError || status === 200 ? null : (selectedRole?.id ?? null), runError, status === 200);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      title="Open or link a case"
      subtitle="Start a task directly in Trimtab without waiting for inbound mail or an external webhook."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="new-case-form" className="button primary" disabled={busy || !title.trim()}>
            {busy ? (selectedRole ? 'Creating & starting agent…' : 'Creating…') : selectedRole ? 'Create & start agent' : 'Create case'}
          </button>
        </>
      }
    >
      <form id="new-case-form" className="stack" onSubmit={submit}>
        {user.projects && (
          <label className="field">
            <span>Repository</span>
            <select value={effectiveRepo} onChange={event => { setRepo(event.target.value); setStartRole(''); }} disabled={busy}>
              {repos.map(name => <option key={name}>{name}</option>)}
            </select>
            <span className="muted small">The repository determines who can see and approve this work. It stays fixed after creation.</span>
          </label>
        )}
        <label className="field">
          <span>Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Fix dark-mode contrast on table headers"
            required
            maxLength={500}
            autoFocus
            disabled={busy}
          />
        </label>

        <label className="field">
          <span>Task brief &amp; acceptance criteria</span>
          <textarea
            rows={6}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what should change, context, constraints, and how to verify it. Agents read this via case_messages."
            maxLength={20000}
            disabled={busy}
          />
        </label>

        {roles.length > 0 && (
          <div className="stack">
            <label className="field">
              <span>Start an agent immediately (optional)</span>
              <select value={startRole} onChange={(e) => setStartRole(e.target.value)} disabled={busy}>
                <option value="">Don&apos;t start an agent yet</option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.id} — {role.description}
                  </option>
                ))}
              </select>
            </label>
            {needsRepoPicker && (
              <label className="field">
                <span>Repository</span>
                <select value={effectiveRepo} onChange={(e) => setRepo(e.target.value)} disabled={busy}>
                  {repos.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {candidate}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        <Disclosure title="Open or link an existing ticket by reference">
          <div className="stack">
            <label className="field">
              <span>External reference</span>
              <input
                value={externalRef}
                onChange={(e) => setExternalRef(e.target.value)}
                placeholder="acme/web-app#42 or PROJ-123"
                maxLength={300}
                disabled={busy}
              />
              <span className="field-help">An existing reference opens its case without changing the brief or starting another agent.</span>
            </label>
            <label className="field">
              <span>Link URL</span>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/acme/web-app/issues/42"
                maxLength={2000}
                disabled={busy}
              />
            </label>
          </div>
        </Disclosure>

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Drawer>
  );
}

/** Keep confirmed work in sight even when many idle cases are newer. */
export function CasesView({ create = false }: { create?: boolean }) {
  const { version, bump } = useRefresh();
  const { user } = useSession();
  const toast = useToast();
  const casesRes = useResource(`cases:${version}`, api.cases, 3000);
  const runnerRes = useResource('runner', api.runner);
  const [filter, setFilter] = useState<CaseFilter>(() => history.state?.filter ?? 'all');
  const [query, setQuery] = useState<string>(() => history.state?.query ?? '');
  const [drawerOpen, setDrawerOpen] = useState(create);
  const [deleteTarget, setDeleteTarget] = useState<CaseSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const cases = casesRes.data ?? [];
  const waitingCount = cases.filter((c) => c.queuedCount > 0).length;
  const pausedCount = cases.filter(hasPause).length;
  const attentionCount = cases.filter(attentionPriority).length;
  const mayCreate = user.projects ? Object.keys(user.projects.repositories).some(repo => canWork(user, 'approver', repo)) : can(user, 'approver');
  const trimmed = query.trim().toLowerCase();
  const visible = cases.filter((c) => {
    if (filter === 'waiting' && c.queuedCount === 0) return false;
    if (filter === 'paused' && !hasPause(c)) return false;
    if (filter === 'attention' && !attentionPriority(c)) return false;
    if (!trimmed) return true;
    return (
      c.title.toLowerCase().includes(trimmed) ||
      c.status.includes(trimmed) || c.ticket?.status.toLowerCase().includes(trimmed) ||
      c.repository?.includes(trimmed) ||
      caseReference(c.number).toLowerCase().includes(trimmed) ||
      (c.externalRef?.toLowerCase().includes(trimmed) ?? false) ||
      (c.stage?.toLowerCase().includes(trimmed) ?? false) ||
      c.latestRun?.agentId.toLowerCase().includes(trimmed) ||
      c.externalRuns?.some(run => [run.reportedAgent, run.reporterId, run.stage, run.executionId]
        .some(value => value?.toLowerCase().includes(trimmed))) ||
      (c.source?.toLowerCase().includes(trimmed) ?? false)
    );
  });

  if (filter === 'attention') visible.sort((a, b) => attentionPriority(b) - attentionPriority(a));
  else if (filter === 'all' && !casesRes.error) runningFirst(visible);

  function handleCreated(caseId: string, startedRole: string | null, runError?: string, reused?: boolean) {
    setDrawerOpen(false);
    bump();
    if (reused) toast.info('Opened the existing case for this reference. No new run started.');
    else if (runError) toast.error(`Case created, but starting the agent failed: ${runError}`);
    else toast.success(startedRole ? `Case created and ${startedRole} run started.` : 'Case created.');
    if (create) history.replaceState(null, '', '#/cases');
    window.location.hash = `#/cases/${caseId}`;
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteCase(deleteTarget.id);
      toast.success(`Case ${caseReference(deleteTarget.number)} deleted.`);
      setDeleteTarget(null);
      bump();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Cases"
        subtitle="One case per request or workflow, collecting every message, agent run, pull request, and governed action."
        actions={
          <div className="row"><MotionPreference />{mayCreate && (
            <button type="button" className="button primary" onClick={() => setDrawerOpen(true)}>
              <PlusIcon size={15} />
              New case
            </button>
          )}</div>
        }
      />

      <ActivityNotice resource={casesRes} />

      {cases.length > 0 && (
        <div className="toolbar" style={{ marginBottom: 16 }}>
          <div className="search-box" style={{ flex: '1 1 240px', maxWidth: 380 }}>
            <SearchIcon size={15} />
            <input
              type="search"
              className="search-input"
              value={query}
              onChange={event => {
                const value = event.target.value;
                setQuery(value);
                history.replaceState({ filter, query: value }, '');
              }}
              placeholder="Search by title, reference, agent, stage…"
              aria-label="Search cases"
            />
          </div>
          <Tabs
            active={filter}
            onChange={next => {
              setFilter(next);
              history.replaceState({ filter: next, query }, '');
            }}
            tabs={[
              { id: 'all', label: 'All', count: cases.length },
              { id: 'attention', label: 'Needs attention', count: attentionCount },
              { id: 'waiting', label: 'Waiting for approval', count: waitingCount },
              ...(pausedCount > 0 || filter === 'paused' ? [{ id: 'paused' as const, label: 'Paused', count: pausedCount }] : []),
            ]}
          />
        </div>
      )}

      {!casesRes.error && casesRes.data?.length === 0 && (
        <Empty title="No cases yet.">
          Create a case directly with <strong>New case</strong>, sync GitHub issues, or let inbound mail and agents open cases automatically.
        </Empty>
      )}

      {cases.length > 0 && visible.length === 0 && (
        <Empty title="No matching cases.">Try clearing your search query or switching filter tabs.</Empty>
      )}

      {visible.length > 0 && (
        <div className="table-wrap">
          <table className="table cases-table">
            <thead>
              <tr>
                <th>Case</th>
                <th>Activity and next step</th>
                <th>Last activity</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => {
                const active = !casesRes.error && runningSteps(c, false).length > 0;
                return (
                <tr key={c.id} className={active ? 'case-row-active' : undefined}>
                  <td>
                    <CaseSignals item={c} stale={!!casesRes.error} />
                    <a href={`#/cases/${c.id}`}>
                      <code className="muted" style={{ marginRight: 8 }}>
                        {caseReference(c.number)}
                      </code>
                      {c.title}
                    </a>
                    <p className="muted small">{[c.repository, c.source, c.externalRef].filter(Boolean).join(' · ')}</p>
                    <TicketStatus item={c} />
                  </td>
                  <td>
                    <CaseActivity item={c} stale={!!casesRes.error} />
                  </td>
                  <td className="muted small">
                    <Time iso={c.lastActivityAt} />
                    <span>{c.actionCount} {c.actionCount === 1 ? 'action' : 'actions'}</span>
                    {canWork(user, 'admin', c.repository) && (
                      <button
                        type="button"
                        className="button small ghost danger case-row-delete"
                        aria-label={`Delete ${caseReference(c.number)}`}
                        title={`Delete ${caseReference(c.number)}`}
                        onClick={() => setDeleteTarget(c)}
                      >
                        <TrashIcon size={13} />
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {mayCreate && (
        <NewCaseDrawer
          open={drawerOpen}
          runner={runnerRes.data}
          onCreated={handleCreated}
          onClose={() => {
            setDrawerOpen(false);
            if (create) history.replaceState(null, '', '#/cases');
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title={`Delete ${caseReference(deleteTarget.number)}?`}
          message={`Remove "${deleteTarget.title}" along with its messages, actions and run records? Managed runs stop first. External workflows keep running. The audit log remains intact and records case.deleted.`}
          confirmLabel="Delete case"
          danger
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        />
      )}

    </>
  );
}
