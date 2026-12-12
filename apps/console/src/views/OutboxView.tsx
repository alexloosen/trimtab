import type { OutboxEntry } from '@trimtab/core';
import { api } from '../api.ts';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { Json, Time } from '../components/values.tsx';
import { ExecutionHolds } from '../components/ExecutionHolds.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Mails as the customer would see them; everything else as its summary with the details folded away. */
function EntryBody({ entry }: { entry: OutboxEntry }) {
  if (entry.type === 'mail.send' || entry.type === 'mail.draft') {
    return (
      <div className="mail-preview">
        <dl className="mail-headers">
          <dt>To</dt>
          <dd>{text(entry.target.to)}</dd>
          <dt>Subject</dt>
          <dd>{text(entry.payload.subject)}</dd>
        </dl>
        <p className="mail-body">{text(entry.payload.body)}</p>
      </div>
    );
  }
  return (
    <details>
      <summary className="muted small">Details</summary>
      <div className="action-data">
        <div>
          <h4>Target</h4>
          <Json value={entry.target} />
        </div>
        <div>
          <h4>Payload</h4>
          <Json value={entry.payload} />
        </div>
      </div>
    </details>
  );
}

/** What the simulated connector has "done": nothing left the building, but this is what would have. */
export function OutboxView() {
  const { version } = useRefresh();
  const outbox = useResource(`outbox:${version}`, api.outbox, 5000);

  return (
    <>
      <PageHeader title="Outbox">
        <span className="muted">Effects of executed actions. Simulated: nothing here has left Trimtab. Newest first.</span>
      </PageHeader>
      <ExecutionHolds />
      {outbox.error && <ErrorNote error={outbox.error} />}
      {outbox.data?.length === 0 && (
        <Empty title="No simulated effects.">Real deliveries do not appear in this list.</Empty>
      )}
      <div className="stack">
        {outbox.data?.map((entry) => (
          <article key={entry.actionId} className="card outbox-entry">
            <header className="action-head">
              <code className="action-type">{entry.type}</code>
              <span className="badge">Simulated</span>
              <span>{entry.summary}</span>
              <span className="spacer" />
              <span className="muted small">
                <Time iso={entry.recordedAt} /> · <a href={`#/cases/${entry.caseId}`}>case</a>
              </span>
            </header>
            <EntryBody entry={entry} />
          </article>
        ))}
      </div>
    </>
  );
}
