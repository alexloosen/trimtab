/**
 * The settings people change in the console (ADR 0031), by their environment names, grouped as the
 * setup page shows them. Installation settings (database, port, cookies, anchoring) stay in the
 * environment: they must be known before the database is.
 */
export type SettingKind =
  | { type: 'text' }
  | { type: 'number' }
  | { type: 'secret' }
  /** One of the options. */
  | { type: 'choice'; options: readonly string[] }
  /** Any of the options, comma-separated; `none` is stored when nothing is picked. */
  | { type: 'set'; options: readonly string[]; none: string };

export interface SettingDescriptor {
  key: string;
  /** The setup page's area it belongs to. */
  area: string;
  label: string;
  kind: SettingKind;
  help?: string;
}

const text = { type: 'text' } as const;
const number = { type: 'number' } as const;
const secret = { type: 'secret' } as const;
const trueFalse = { type: 'choice', options: ['true', 'false'] } as const;
const onOff = { type: 'choice', options: ['on', 'off'] } as const;

export const SETTINGS: readonly SettingDescriptor[] = [
  { key: 'TRIMTAB_SMTP_ENABLED', area: 'Outgoing mail', label: 'Outgoing mail', kind: onOff, help: 'off: disables SMTP even if configured in the environment' },
  { key: 'TRIMTAB_SMTP_HOST', area: 'Outgoing mail', label: 'SMTP server', kind: text, help: 'Leave empty to keep mail simulated' },
  { key: 'TRIMTAB_SMTP_PORT', area: 'Outgoing mail', label: 'Port', kind: number, help: '465 for TLS, 587 for STARTTLS' },
  { key: 'TRIMTAB_SMTP_SECURE', area: 'Outgoing mail', label: 'TLS from the start', kind: trueFalse },
  { key: 'TRIMTAB_SMTP_USER', area: 'Outgoing mail', label: 'User', kind: text },
  { key: 'TRIMTAB_SMTP_PASSWORD', area: 'Outgoing mail', label: 'Password', kind: secret },
  { key: 'TRIMTAB_MAIL_FROM', area: 'Outgoing mail', label: 'Sender', kind: text, help: 'Support <support@example.com>' },
  { key: 'TRIMTAB_SIMULATE_MAIL', area: 'Outgoing mail', label: "Keep agents' mail simulated", kind: trueFalse, help: 'Approvers are notified either way' },

  { key: 'TRIMTAB_IMAP_ENABLED', area: 'Inbound mail', label: 'Inbound mail', kind: onOff, help: 'off: disables IMAP even if configured in the environment' },
  { key: 'TRIMTAB_IMAP_HOST', area: 'Inbound mail', label: 'IMAP server', kind: text, help: 'Leave empty to read no mail' },
  { key: 'TRIMTAB_IMAP_PORT', area: 'Inbound mail', label: 'Port', kind: number, help: '993 with TLS' },
  { key: 'TRIMTAB_IMAP_SECURE', area: 'Inbound mail', label: 'TLS', kind: trueFalse },
  { key: 'TRIMTAB_IMAP_USER', area: 'Inbound mail', label: 'User', kind: text },
  { key: 'TRIMTAB_IMAP_PASSWORD', area: 'Inbound mail', label: 'Password', kind: secret },
  { key: 'TRIMTAB_IMAP_MAILBOX', area: 'Inbound mail', label: 'Mailbox', kind: text, help: 'INBOX by default' },
  { key: 'TRIMTAB_IMAP_DRAFTS_MAILBOX', area: 'Inbound mail', label: 'Drafts folder', kind: text, help: 'Where mail.draft saves drafts' },
  { key: 'TRIMTAB_MAIL_POLL_SECONDS', area: 'Inbound mail', label: 'Check every (seconds)', kind: number },
  { key: 'TRIMTAB_MAIL_CASES', area: 'Inbound mail', label: 'New mail opens cases', kind: onOff, help: 'off: only replies to approval notifications' },

  { key: 'TRIMTAB_GITHUB_ENABLED', area: 'GitHub', label: 'GitHub', kind: onOff, help: 'off: keeps GitHub simulated even if configured in the environment' },
  { key: 'TRIMTAB_GITHUB_TOKEN', area: 'GitHub', label: 'Token', kind: secret, help: 'Fine-grained, limited to the repositories below' },
  { key: 'TRIMTAB_GITHUB_REPOS', area: 'GitHub', label: 'Repositories', kind: text, help: 'owner/name, comma-separated' },
  { key: 'TRIMTAB_GITHUB_POLL_SECONDS', area: 'GitHub', label: 'Check pull requests every (seconds)', kind: number },
  { key: 'TRIMTAB_GITHUB_ISSUES', area: 'GitHub', label: 'Sync GitHub issues into cases', kind: onOff, help: 'on: open GitHub issues open cases and sync comments' },
  { key: 'TRIMTAB_GITHUB_ISSUE_LABELS', area: 'GitHub', label: 'Issue labels filter', kind: text, help: 'Comma-separated labels (leave empty to sync all open issues)' },
  { key: 'TRIMTAB_GITHUB_API_URL', area: 'GitHub', label: 'API address', kind: text, help: 'Only for GitHub Enterprise' },
  { key: 'TRIMTAB_GITHUB_GIT_URL', area: 'GitHub', label: 'Git address', kind: text, help: 'Only for GitHub Enterprise' },

  { key: 'TRIMTAB_N8N_ENABLED', area: 'n8n', label: 'n8n workflows', kind: onOff, help: 'off: disables n8n webhooks without deleting workflow definitions' },
  { key: 'TRIMTAB_N8N_SECRET', area: 'n8n', label: 'Shared webhook secret', kind: secret, help: 'Used to sign webhook calls (x-trimtab-signature)' },
  { key: 'TRIMTAB_N8N_TOKEN', area: 'n8n', label: 'Header auth token', kind: secret, help: 'Optional x-trimtab-token header for n8n Webhook Header Auth' },

  { key: 'TRIMTAB_RUNNER', area: 'Agent runs', label: 'Runtimes on this server', kind: { type: 'set', options: ['claude-code', 'codex', 'gemini'], none: 'off' }, help: 'Installed programs; each also needs a key or a login' },
  { key: 'TRIMTAB_ANTHROPIC_API_KEY', area: 'Agent runs', label: 'Anthropic API key (Claude Code)', kind: secret, help: 'Or the login of the account the server runs as' },
  { key: 'TRIMTAB_OPENAI_API_KEY', area: 'Agent runs', label: 'OpenAI API key (Codex CLI)', kind: secret, help: 'Or a codex login of the account the server runs as' },
  { key: 'TRIMTAB_GEMINI_API_KEY', area: 'Agent runs', label: 'Gemini API key (Gemini CLI)', kind: secret, help: 'From Google AI Studio; or Vertex AI in the environment' },
  { key: 'TRIMTAB_RUN_CONCURRENCY', area: 'Agent runs', label: 'Runs at a time', kind: number },
  { key: 'TRIMTAB_RUN_TIMEOUT_MINUTES', area: 'Agent runs', label: 'Time limit per run (minutes)', kind: number },
  { key: 'TRIMTAB_RUN_MAX_USD', area: 'Agent runs', label: 'Cost limit per run (USD)', kind: text, help: 'A number, or none' },
  { key: 'TRIMTAB_SANDBOX_ENABLED', area: 'Agent runs', label: 'Container sandbox (default for workspace roles)', kind: onOff, help: 'on: run workspace roles inside an isolated Docker container' },
  { key: 'TRIMTAB_SANDBOX_IMAGE', area: 'Agent runs', label: 'Sandbox container image', kind: text, help: 'Docker image with agent CLI and toolchain (e.g. trimtab-agent-sandbox:latest)' },
  { key: 'TRIMTAB_SANDBOX_CPUS', area: 'Agent runs', label: 'Sandbox CPU limit', kind: number },
  { key: 'TRIMTAB_SANDBOX_MEMORY', area: 'Agent runs', label: 'Sandbox memory limit', kind: text, help: 'e.g. 2g or 512m' },
  { key: 'TRIMTAB_SANDBOX_PIDS', area: 'Agent runs', label: 'Sandbox process limit', kind: number },
  { key: 'TRIMTAB_SANDBOX_NETWORK', area: 'Agent runs', label: 'Sandbox Docker network', kind: text, help: 'Optional internal Docker network or "none"' },

  { key: 'TRIMTAB_PIPELINE', area: 'Pipeline', label: 'Pipeline', kind: onOff, help: 'Needs agent runs' },

  { key: 'TRIMTAB_SLACK_WEBHOOK_URL', area: 'Chat approvals', label: 'Slack incoming webhook URL', kind: secret, help: 'Delivers T2 approval cards and T3 console links to Slack' },
  { key: 'TRIMTAB_SLACK_SIGNING_SECRET', area: 'Chat approvals', label: 'Slack signing secret', kind: secret, help: 'Verifies HMAC signatures on interactive Slack Approve/Reject callbacks' },
  { key: 'TRIMTAB_TEAMS_WEBHOOK_URL', area: 'Chat approvals', label: 'Microsoft Teams webhook URL', kind: secret, help: 'Delivers Adaptive Card approval requests to Teams' },
  { key: 'TRIMTAB_TEAMS_SIGNING_SECRET', area: 'Chat approvals', label: 'Teams callback signing secret', kind: secret, help: 'Verifies HMAC signatures on interactive Teams Approve/Reject callbacks' },

  { key: 'TRIMTAB_SHADOW_MODE', area: 'Governance', label: 'Shadow Mode (observe-only onboarding)', kind: onOff, help: 'on: evaluates and logs what Trimtab would queue/deny without blocking traffic (never bypasses policy.change or halt)' },
  { key: 'TRIMTAB_SHADOW_MATCH', area: 'Governance', label: 'Shadow Mode action patterns', kind: text, help: 'Optional comma-separated action globs (e.g. mail.*,ticket.*); empty applies to all non-governance actions' },
];

const BY_KEY = new Map(SETTINGS.map((setting) => [setting.key, setting]));

export function settingDescriptor(key: string): SettingDescriptor | undefined {
  return BY_KEY.get(key);
}

/** A variable that n8n files and tenant files refer to as `${NAME}`, set in the console as a secret. */
export const VARIABLE_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** Keys of settings stored as secrets: secret settings and every variable. */
export function isSecretKey(key: string): boolean {
  return key.startsWith('var:') || settingDescriptor(key)?.kind.type === 'secret';
}
