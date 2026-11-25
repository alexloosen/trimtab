import type { TrackRecordWithRamp } from '@trimtab/core';
import { api } from '../api.ts';
import { AgentStatusBadge, StatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { useResource } from '../lib/resource.ts';

/** One agent: what it is, and how people decided on its actions, per type (ADR 0020). */
export function AgentView({ id }: { id: string }) {
  const agent = useResource(`agent-${id}`, () => api.agent(id));
  const records = useResource(`track-record-${id}`, () => api.trackRecord(id));
  if (agent.error) return <ErrorNote error={agent.error} />;
  if (!agent.data) return <p className="muted">Loading…</p>;

  return (
    <>
      <p className="breadcrumb">
        <a href="#/agents">Agents</a> /
      </p>
      <PageHeader title={agent.data.id}>
        <AgentStatusBadge status={agent.data.status} />
      </PageHeader>
      {agent.data.description && <p className="lead">{agent.data.description}</p>}
      {agent.data.pausedReason && <p className="hint">Paused: {agent.data.pausedReason}</p>}

      <section className="section">
        <h2>Track record</h2>
        <p className="muted small">
          How people decided on this agent's actions that waited for them. A streak counts approvals in a row without a change, and ends with an
          amendment, a rejection, a failure, an undo or an incident. Where the policy has a trust ramp for the type, Trimtab proposes letting the
          agent's actions of that type through once the streak is long enough; another person approves that change.
        </p>
        {records.error && <ErrorNote error={records.error} />}
        {records.data && records.data.length === 0 && <Empty title="No decisions yet">Nothing this agent proposed has waited for a person so far.</Empty>}
        {records.data && records.data.length > 0 && <TrackRecordTable records={records.data} />}
      </section>
    </>
  );
}

function TrackRecordTable({ records }: { records: TrackRecordWithRamp[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Action type</th>
            {/* What matters most comes first, so it stays in view where the table scrolls on a phone. */}
            <th>Streak</th>
            <th>Trust ramp</th>
            <th className="num">Approved unchanged</th>
            <th className="num">Amended</th>
            <th className="num">Rejected</th>
            <th className="num">Failed</th>
            <th className="num">Undone</th>
            <th className="num">In incidents</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={record.type}>
              <td>
                <code>{record.type}</code>
              </td>
              <td className="nowrap">{record.ramp.after === null ? record.streak.count : `${record.streak.count} of ${record.ramp.after}`}</td>
              <td>
                <RampState record={record} />
              </td>
              <td className="num">{record.approvedUnchanged}</td>
              <td className="num">{record.amended}</td>
              <td className="num">{record.rejected}</td>
              <td className="num">{record.failed}</td>
              <td className="num">{record.undone}</td>
              <td className="num">{record.inIncident}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RampState({ record }: { record: TrackRecordWithRamp }) {
  const { after, proposal } = record.ramp;
  if (proposal) {
    return (
      <span className="nowrap">
        <a href={`#/cases/${proposal.caseId}`}>proposed</a> <StatusBadge status={proposal.status} />
      </span>
    );
  }
  if (after === null) return <span className="muted">not for this type</span>;
  return <span className="muted">{after - record.streak.count} more to go</span>;
}
