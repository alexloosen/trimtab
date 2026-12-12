import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { ErrorNote } from './page.tsx';

export function ExecutionHolds() {
  const { version } = useRefresh();
  const holds = useResource('execution-holds:' + version, api.executionHolds, 30000);
  if (holds.error) return <ErrorNote error={holds.error} />;
  if (!holds.data?.length) return null;
  return (
    <aside className="callout warn" role="status">
      <strong>Required integrations unavailable</strong>
      <p>Approved work waits for a real connector for {holds.data.join(', ')}. An administrator must restore the integration before execution can resume.</p>
    </aside>
  );
}
