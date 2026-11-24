import { api } from '../api.ts';
import { AgentStatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

/** Registered agents. Read-only until humans log in; managing them happens through the CLI. */
export function AgentsView() {
  const { version } = useRefresh();
  const agents = useResource(`agents:${version}`, api.agents, 10000);

  return (
    <>
      <PageHeader title="Agents">
        <span className="muted">Every agent proposes actions with its own token; a paused agent's token is refused.</span>
      </PageHeader>
      {agents.error && <ErrorNote error={agents.error} />}
      {agents.data?.length === 0 && (
        <Empty title="No agents registered.">
          Register one with <code>npm run trimtab -- agent add &lt;id&gt;</code>; it prints the agent's token once.
        </Empty>
      )}
      {agents.data && agents.data.length > 0 && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Description</th>
                  <th>Status</th>
                  <th>Token</th>
                  <th>Registered</th>
                </tr>
              </thead>
              <tbody>
                {agents.data.map((agent) => (
                  <tr key={agent.id}>
                    <td>
                      <code>{agent.id}</code>
                    </td>
                    <td className="wide">{agent.description || <span className="muted">—</span>}</td>
                    <td>
                      <AgentStatusBadge status={agent.status} />
                    </td>
                    <td className="muted nowrap">{agent.hasToken && agent.tokenCreatedAt ? <>issued <Time iso={agent.tokenCreatedAt} /></> : 'none'}</td>
                    <td className="muted nowrap">
                      <Time iso={agent.createdAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint section">
            Manage agents with the CLI: <code>agent add</code>, <code>pause</code>, <code>resume</code> and <code>rotate</code> (see{' '}
            <code>npm run trimtab -- help</code>). They move into the console once people log in.
          </p>
        </>
      )}
    </>
  );
}
