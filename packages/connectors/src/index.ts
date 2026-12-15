export * from './connector.ts';
export * from './conditional-lock.ts';
export * from './docker-staging-connector.ts';
export * from './action-types.ts';
export * from './catalog.ts';
export * from './outbox-connector.ts';
export * from './mail-connector.ts';
export * from './github-api.ts';
export * from './github-connector.ts';
export * from './git-workspace.ts';

import { ConnectorCatalog } from './catalog.ts';
import type { Connector } from './connector.ts';
import { OutboxConnector } from './outbox-connector.ts';

/**
 * The catalog a server runs with: the given real connectors for their action types, and the
 * simulated outbox for every other type. Without real connectors, everything is simulated.
 */
export function defaultCatalog(real: readonly Connector[] = []): ConnectorCatalog {
  const covered = real.flatMap((connector) => connector.actionTypes.map((spec) => spec.type));
  return new ConnectorCatalog([...real, new OutboxConnector(covered)]);
}
export * from './n8n-connector.ts';
export * from './n8n-discovery.ts';
