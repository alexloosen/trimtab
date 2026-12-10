import type { CaseSummary } from '@trimtab/core';
import { caseReference } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api, type RunnerInfo } from '../api.ts';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { Drawer } from '../components/ui/Drawer.tsx';
import { PlusIcon, SearchIcon, TrashIcon } from '../components/ui/Icons.tsx';
import { ConfirmDialog } from '../components/ui/Modal.tsx';
import { Disclosure, Tabs } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

type CaseFilter = 'all' | 'waiting' | 'paused';

function NewCaseDrawer({
  open,
  runner,
  onCreated,
  onClose,
}: {
  open: boolean;
  runner: RunnerInfo | undefined;
  onCreated: (caseId: string, startedRole: string | null, runError?: string) => void;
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

  const roles = runner?.enabled ? runner.roles : [];
  const selectedRole = roles.find((role) => role.id === startRole) ?? null;
  const repos = runner?.repos ?? [];
  const effectiveRepo = repo || repos[0] || '';
  const needsRepoPicker = Boolean(selectedRole?.workspace && repos.length > 1);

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
      const opened = await api.openCase({
        title: trimmedTitle,
        source: 'console',
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
        ...(trimmedRef ? { externalRef: trimmedRef } : {}),
        ...(trimmedUrl ? { url: trimmedUrl } : {}),
      });
      let runError: string | undefined;
      if (selectedRole) {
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
      onCreated(opened.id, runError ? null : (selectedRole?.id ?? null), runError);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      title="New case"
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

        <Disclosure title="Link to external issue or ticket (optional)">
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
              <span className="field-help">If a case already has this reference, Trimtab reuses it instead of creating a duplicate.</span>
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

/** All cases, most recently active first, with search and status filters. */
export function CasesView() {
  const { version, bump } = useRefresh();
  const { user } = useSession();
  const toast = useToast();
  const casesRes = useResource(`cases:${version}`, api.cases, 10000);
  const runnerRes = useResource('runner', api.runner);
  const [filter, setFilter] = useState<CaseFilter>('all');
  const [query, setQuery] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CaseSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const cases = casesRes.data ?? [];
  const waitingCount = cases.filter((c) => c.queuedCount > 0).length;
  const pausedCount = cases.filter((c) => c.pipelinePaused).length;
  const mayCreate = can(user, 'approver');
  const isAdmin = can(user, 'admin');

  async function confirmDeleteCase() {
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

  const trimmed = query.trim().toLowerCase();
  const visible = cases.filter((c) => {
    if (filter === 'waiting' && c.queuedCount === 0) return false;
    if (filter === 'paused' && !c.pipelinePaused) return false;
    if (!trimmed) return true;
    return (
      c.title.toLowerCase().includes(trimmed) ||
      caseReference(c.number).toLowerCase().includes(trimmed) ||
      (c.externalRef?.toLowerCase().includes(trimmed) ?? false) ||
      (c.stage?.toLowerCase().includes(trimmed) ?? false) ||
      (c.source?.toLowerCase().includes(trimmed) ?? false)
    );
  });

  function handleCreated(caseId: string, startedRole: string | null, runError?: string) {
    setDrawerOpen(false);
    bump();
    if (runError) toast.error(`Case created, but starting the agent failed: ${runError}`);
    else toast.success(startedRole ? `Case created and ${startedRole} run started.` : 'Case created.');
    window.location.hash = `#/cases/${caseId}`;
  }

  return (
    <>
      <PageHeader
        title="Cases"
        subtitle="One case per request or workflow, collecting every message, agent run, pull request, and governed action."
        actions={
          mayCreate ? (
            <button type="button" className="button primary" onClick={() => setDrawerOpen(true)}>
              <PlusIcon size={15} />
              New case
            </button>
          ) : undefined
        }
      />

      {casesRes.error && <ErrorNote error={casesRes.error} />}

      {cases.length > 0 && (
        <div className="toolbar" style={{ marginBottom: 16 }}>
          <div className="search-box" style={{ flex: '1 1 240px', maxWidth: 380 }}>
            <SearchIcon size={15} />
            <input
              type="search"
              className="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by title, TT-number, reference, stage…"
              aria-label="Search cases"
            />
          </div>
          <Tabs
            active={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: 'All', count: cases.length },
              { id: 'waiting', label: 'Waiting for approval', count: waitingCount },
              ...(pausedCount > 0 ? [{ id: 'paused' as const, label: 'Paused', count: pausedCount }] : []),
            ]}
          />
        </div>
      )}

      {casesRes.data?.length === 0 && (
        <Empty title="No cases yet.">
          Create a case directly with <strong>New case</strong>, sync GitHub issues, or let inbound mail and agents open cases automatically.
        </Empty>
      )}

      {cases.length > 0 && visible.length === 0 && (
        <Empty title="No matching cases.">Try clearing your search query or switching filter tabs.</Empty>
      )}

      {visible.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Case</th>
                <th>Stage</th>
                <th>Source</th>
                <th className="num">Actions</th>
                <th className="num">Waiting</th>
                <th>Last activity</th>
                {isAdmin && <th aria-label="Admin actions" />}
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => (
                <tr key={c.id}>
                  <td className="wide">
                    <a href={`#/cases/${c.id}`}>
                      <code className="muted" style={{ marginRight: 8 }}>
                        {caseReference(c.number)}
                      </code>
                      {c.title}
                    </a>
                    {c.externalRef && (
                      <p className="muted small mono" style={{ marginTop: 2 }}>
                        {c.externalRef}
                      </p>
                    )}
                  </td>
                  <td className="nowrap">
                    {c.stage ?? <span className="muted">—</span>}
                    {c.pipelinePaused && <span className="badge status status-queued"> paused</span>}
                  </td>
                  <td className="muted">{c.source ?? '—'}</td>
                  <td className="num">{c.actionCount}</td>
                  <td className="num">{c.queuedCount > 0 ? <span className="count">{c.queuedCount}</span> : <span className="muted">0</span>}</td>
                  <td className="muted nowrap">
                    <Time iso={c.lastActivityAt} />
                  </td>
                  {isAdmin && (
                    <td className="num nowrap">
                      <button
                        type="button"
                        className="icon-btn"
                        title={`Delete ${caseReference(c.number)}`}
                        aria-label={`Delete ${caseReference(c.number)}`}
                        onClick={() => setDeleteTarget(c)}
                      >
                        <TrashIcon size={14} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {mayCreate && (
        <NewCaseDrawer
          open={drawerOpen}
          runner={runnerRes.data}
          onCreated={handleCreated}
          onClose={() => setDrawerOpen(false)}
        />
      )}

      {isAdmin && (
        <ConfirmDialog
          open={deleteTarget !== null}
          title={deleteTarget ? `Delete ${caseReference(deleteTarget.number)}?` : 'Delete case?'}
          message={
            deleteTarget
              ? `Removes "${deleteTarget.title}" along with its messages, actions, and runs. The append-only audit log stays intact and records case.deleted.`
              : ''
          }
          confirmLabel="Delete case"
          danger
          busy={deleting}
          onConfirm={() => void confirmDeleteCase()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </>
  );
}
