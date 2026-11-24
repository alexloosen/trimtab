import { defaultCatalog, GithubConnector, MailConnector, type Connector, type ConnectorCatalog } from '@trimtab/connectors';
import type { Config } from './config.ts';

export interface ConfiguredConnectors {
  catalog: ConnectorCatalog;
  /** Which action types are carried out for real; everything else is simulated in the outbox. */
  real: string[];
  /** Releases connections the real connectors hold. */
  close(): void;
}

/** The real connectors the configuration enables, with the outbox simulating every other type. */
export function connectorsFrom(config: Config): ConfiguredConnectors {
  const mail =
    config.smtp && config.mailFrom && !config.simulateMail
      ? new MailConnector({
          smtp: config.smtp,
          from: config.mailFrom,
          drafts: config.imap ? { ...config.imap, mailbox: config.draftsMailbox } : undefined,
        })
      : null;
  const github = config.github ? new GithubConnector(config.github) : null;
  const real: Connector[] = [mail, github].filter((connector) => connector !== null);
  return {
    catalog: defaultCatalog(real),
    real: real.flatMap((connector) => connector.actionTypes.map((spec) => spec.type)),
    close: () => mail?.close(),
  };
}
