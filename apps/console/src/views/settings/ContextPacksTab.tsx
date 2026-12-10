import type { ContextPack } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../../api.ts';
import { Empty, ErrorNote } from '../../components/page.tsx';
import { PlusIcon, TrashIcon } from '../../components/ui/Icons.tsx';
import { ConfirmDialog } from '../../components/ui/Modal.tsx';
import { Disclosure } from '../../components/ui/Primitives.tsx';
import { useToast } from '../../components/ui/Toast.tsx';
import { ActorName, Time } from '../../components/values.tsx';
import { useRefresh } from '../../lib/refresh.ts';
import { useResource } from '../../lib/resource.ts';

/**
 * Manage versioned shared project context packs (e.g. AGENTS.md, architecture rules, coding
 * conventions) injected automatically into managed agent runs (Phase 8.4).
 */
export function ContextPacksTab({ repos }: { repos: string[] }) {
  const { version, bump } = useRefresh();
  const toast = useToast();
  const [showHistory, setShowHistory] = useState(false);
  const packsRes = useResource(`context-packs:${showHistory}:${version}`, () => api.contextPacks(showHistory));

  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);

  const packs = packsRes.data ?? [];

  function loadIntoEditor(pack: ContextPack) {
    setName(pack.name);
    setRepo(pack.repo ?? '');
    setDescription(pack.description);
    setContent(pack.content);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api.publishContextPack({
        name: name.trim(),
        repo: repo.trim() || null,
        description: description.trim(),
        content,
      });
      toast.success(`Published ${created.name} v${created.version} (${created.sha256.slice(0, 8)}).`);
      setName('');
      setRepo('');
      setDescription('');
      setContent('');
      bump();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmArchive() {
    if (!archiving) return;
    setBusy(true);
    try {
      await api.archiveContextPack(archiving);
      toast.info(`Archived context pack ${archiving}.`);
      setArchiving(null);
      bump();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <form className="card form-card" onSubmit={publish}>
        <h3>Publish context pack version</h3>
        <p className="muted small">
          Active packs are automatically injected into managed agent runs and recorded by immutable version and SHA-256 hash in the audit log.
          Publishing with an existing name creates the next version.
        </p>
        <div className="form-grid">
          <label className="field">
            <span>Pack name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. agents-md or coding-rules"
              required
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>Scope (optional repository)</span>
            <input
              list="context-pack-repos"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="Leave blank for all repositories (owner/name)"
              disabled={busy}
            />
            {repos.length > 0 && (
              <datalist id="context-pack-repos">
                {repos.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            )}
          </label>
        </div>
        <label className="field">
          <span>Description (optional)</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short summary of what this guideline covers"
            disabled={busy}
          />
        </label>
        <label className="field">
          <span>Guidelines Markdown</span>
          <textarea
            rows={7}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Paste AGENTS.md, architecture rules, testing requirements, or style conventions…"
            required
            disabled={busy}
          />
        </label>
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button type="submit" className="button primary" disabled={busy || !name.trim() || !content.trim()}>
            <PlusIcon size={14} />
            {busy ? 'Publishing…' : 'Publish version'}
          </button>
        </div>
      </form>

      <div className="row-between">
        <h3>{showHistory ? `All versions (${packs.length})` : `Active context packs (${packs.length})`}</h3>
        <button type="button" className="button small" onClick={() => setShowHistory((v) => !v)}>
          {showHistory ? 'Show active only' : 'Show version history'}
        </button>
      </div>

      {packsRes.error && <ErrorNote error={packsRes.error} />}
      {!packsRes.loading && packs.length === 0 && (
        <Empty title="No context packs published yet.">
          Publish a pack above to automatically share project guidelines (such as AGENTS.md) across managed agent runs.
        </Empty>
      )}

      <div className="stack">
        {packs.map((pack) => (
          <article key={pack.id} className="card message">
            <header className="message-head">
              <strong>{pack.name}</strong>
              <span className="badge mono">v{pack.version}</span>
              <code className="muted small">{pack.sha256.slice(0, 8)}</code>
              <span className="badge">{pack.repo ?? 'all repositories'}</span>
              {!pack.active && <span className="badge status">archived</span>}
              <span className="spacer" />
              <span className="muted small">
                by <ActorName actor={pack.createdBy} /> <Time iso={pack.createdAt} />
              </span>
              <button type="button" className="button small" onClick={() => loadIntoEditor(pack)}>
                New version from this
              </button>
              {pack.active && (
                <button type="button" className="button small danger" onClick={() => setArchiving(pack.name)}>
                  <TrashIcon size={13} />
                  Archive
                </button>
              )}
            </header>
            {pack.description && <p className="muted small">{pack.description}</p>}
            <Disclosure title="View guidelines content">
              <pre className="verification-output">{pack.content}</pre>
            </Disclosure>
          </article>
        ))}
      </div>

      <ConfirmDialog
        open={archiving !== null}
        title={`Archive context pack ${archiving ?? ''}?`}
        message="It will no longer be injected into future agent runs. Historical versions remain immutable for audit traceability."
        confirmLabel="Archive"
        danger
        busy={busy}
        onConfirm={() => void confirmArchive()}
        onCancel={() => setArchiving(null)}
      />
    </div>
  );
}
