import type { Actor } from '@trimtab/core';
import { api } from '../api.ts';
import { ActionCard } from '../components/ActionCard.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

/** The queue of actions the policy holds back for a human, oldest first. */
export function InboxView({ operator }: { operator: Actor | null }) {
  const { version } = useRefresh();
  const queue = useResource(`queue:${version}`, () => api.actions('queued'), 5000);
  const cases = useResource(`cases:${version}`, api.cases);
  const titles = new Map((cases.data ?? []).map((c) => [c.id, c.title]));

  return (
    <>
      <PageHeader title="Inbox">
        <span className="muted">Actions the policy holds back for a human, oldest first.</span>
      </PageHeader>
      {queue.error && <ErrorNote error={queue.error} />}
      {queue.data?.length === 0 && (
        <Empty title="Nothing waits for you.">
          Reads and internal, reversible actions run on their own. Anything visible outside or hard to undo lands here.
        </Empty>
      )}
      <div className="stack">
        {queue.data?.map((action) => (
          <ActionCard key={action.id} action={action} caseTitle={titles.get(action.caseId) ?? 'Unknown case'} operator={operator} />
        ))}
      </div>
    </>
  );
}
