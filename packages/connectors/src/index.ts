export * from './connector.ts';
export * from './catalog.ts';
export * from './outbox-connector.ts';

import { ConnectorCatalog } from './catalog.ts';
import { OutboxConnector } from './outbox-connector.ts';

/** The connectors a server runs with until real ones are configured: everything simulated. */
export function defaultCatalog(): ConnectorCatalog {
  return new ConnectorCatalog([new OutboxConnector()]);
}
