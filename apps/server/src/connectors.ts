import { defaultCatalog, GithubConnector, MailConnector, N8nConnector, type Connector, type ConnectorCatalog, type N8nSettings } from '@trimtab/connectors';
import type { Config } from './config.ts';

export interface ConfiguredConnectors {
  catalog: ConnectorCatalog;
  /** Which action types are carried out for real; everything else is simulated in the outbox. */
  real: string[];
  /** The n8n connector, if the tenant has one; it also sends the workflows' callbacks (ADR 0024). */
  n8n: N8nConnector | null;
  /** Releases connections the real connectors hold. */
  close(): void;
}

/** The real connectors the configuration enables, with the outbox simulating every other type. */
export function connectorsFrom(config: Config, n8nSettings: N8nSettings | null = null): ConfiguredConnectors {
  const mail =
    config.smtp && config.mailFrom && !config.simulateMail
      ? new MailConnector({
          smtp: config.smtp,
          from: config.mailFrom,
          drafts: config.imap ? { ...config.imap, mailbox: config.draftsMailbox } : undefined,
        })
      : null;
  const github = config.github ? new GithubConnector(config.github) : null;
  const n8n = n8nSettings ? new N8nConnector(n8nSettings) : null;
  const real: Connector[] = [mail, github, n8n].filter((connector) => connector !== null);
  return {
    catalog: defaultCatalog(real),
    real: real.flatMap((connector) => connector.actionTypes.map((spec) => spec.type)),
    n8n,
    close: () => mail?.close(),
  };
}
