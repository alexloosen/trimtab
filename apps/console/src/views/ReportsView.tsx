import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useSession } from '../lib/session.ts';
import { PageHeader } from '../components/page.tsx';

const isoDate = (date: Date) => date.toISOString().slice(0, 10);

/** The first of this month to today, in UTC: the period most reviews start with. */
function thisMonth(): { from: string; to: string } {
  const today = new Date();
  return { from: isoDate(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))), to: isoDate(today) };
}

/**
 * Evidence reports for auditors (ADR 0025): pick a period, read the report here, or download it as
 * HTML or PDF. Each report made is recorded in the audit log with its hash.
 */
export function ReportsView() {
  const { tenant } = useSession();
  const [period, setPeriod] = useState(thisMonth);
  const [preview, setPreview] = useState<{ url: string; sha256: string } | null>(null);
  const [busy, setBusy] = useState<'html' | 'pdf' | 'show' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Object URLs hold the report in memory until they are revoked.
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);

  async function run(kind: 'html' | 'pdf' | 'show') {
    setBusy(kind);
    setError(null);
    try {
      const file = await api.reportFile(period.from, period.to, kind === 'pdf' ? 'pdf' : 'html');
      const url = URL.createObjectURL(file.blob);
      if (kind === 'show') {
        setPreview({ url, sha256: file.sha256 });
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = `trimtab-report-${period.from}-to-${period.to}.${kind}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Reports" subtitle={tenant.name + ' · ' + period.from + ' to ' + period.to + ' UTC'} />
      <a href="#/audit?event=report.generated">Find report hashes in Audit</a> · <a href="#/audit">Look up an entry by number</a>
      <p className="lead">
        Evidence for a period: the agents and what they may do, the policy's versions with who proposed and approved them, how decisions went, the
        incidents and their postmortems, and whether the audit log is intact. Every figure names the audit entries it counts.
      </p>
      <form
        className="card form-card"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run('show');
        }}
      >
        <div className="form-grid">
          <label className="field">
            <span>From</span>
            <input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} required disabled={busy !== null} />
          </label>
          <label className="field">
            <span>To</span>
            <input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} required disabled={busy !== null} />
          </label>
        </div>
        <div className="row">
          <button type="submit" className="button primary" disabled={busy !== null}>
            {busy === 'show' ? 'Making…' : 'Show report'}
          </button>
          <button type="button" className="button" onClick={() => void run('html')} disabled={busy !== null}>
            Download HTML
          </button>
          <button type="button" className="button" onClick={() => void run('pdf')} disabled={busy !== null}>
            {busy === 'pdf' ? 'Making…' : 'Download PDF'}
          </button>
        </div>
        <p className="muted small">Dates are in UTC and both included. Making a report is recorded in the audit log.</p>
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
      {preview && (
        <section className="section">
          <p className="muted small report-hash">
            SHA-256 <code>{preview.sha256}</code>
          </p>
          {/* sandbox: the report is our own HTML, but it needs no scripts or access to the console. */}
          <iframe className="report-frame" title="Report" src={preview.url} sandbox="" />
        </section>
      )}
    </>
  );
}
