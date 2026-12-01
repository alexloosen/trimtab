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
  { key: 'TRIMTAB_SMTP_HOST', area: 'Outgoing mail', label: 'SMTP server', kind: text, help: 'Leave empty to keep mail simulated' },
  { key: 'TRIMTAB_SMTP_PORT', area: 'Outgoing mail', label: 'Port', kind: number, help: '465 for TLS, 587 for STARTTLS' },
  { key: 'TRIMTAB_SMTP_SECURE', area: 'Outgoing mail', label: 'TLS from the start', kind: trueFalse },
  { key: 'TRIMTAB_SMTP_USER', area: 'Outgoing mail', label: 'User', kind: text },
  { key: 'TRIMTAB_SMTP_PASSWORD', area: 'Outgoing mail', label: 'Password', kind: secret },
  { key: 'TRIMTAB_MAIL_FROM', area: 'Outgoing mail', label: 'Sender', kind: text, help: 'Support <support@example.com>' },
  { key: 'TRIMTAB_SIMULATE_MAIL', area: 'Outgoing mail', label: "Keep agents' mail simulated", kind: trueFalse, help: 'Approvers are notified either way' },

  { key: 'TRIMTAB_IMAP_HOST', area: 'Inbound mail', label: 'IMAP server', kind: text, help: 'Leave empty to read no mail' },
  { key: 'TRIMTAB_IMAP_PORT', area: 'Inbound mail', label: 'Port', kind: number, help: '993 with TLS' },
  { key: 'TRIMTAB_IMAP_SECURE', area: 'Inbound mail', label: 'TLS', kind: trueFalse },
  { key: 'TRIMTAB_IMAP_USER', area: 'Inbound mail', label: 'User', kind: text },
  { key: 'TRIMTAB_IMAP_PASSWORD', area: 'Inbound mail', label: 'Password', kind: secret },
  { key: 'TRIMTAB_IMAP_MAILBOX', area: 'Inbound mail', label: 'Mailbox', kind: text, help: 'INBOX by default' },
  { key: 'TRIMTAB_IMAP_DRAFTS_MAILBOX', area: 'Inbound mail', label: 'Drafts folder', kind: text, help: 'Where mail.draft saves drafts' },
  { key: 'TRIMTAB_MAIL_POLL_SECONDS', area: 'Inbound mail', label: 'Check every (seconds)', kind: number },
  { key: 'TRIMTAB_MAIL_CASES', area: 'Inbound mail', label: 'New mail opens cases', kind: onOff, help: 'off: only replies to approval notifications' },

  { key: 'TRIMTAB_GITHUB_TOKEN', area: 'GitHub', label: 'Token', kind: secret, help: 'Fine-grained, limited to the repositories below' },
  { key: 'TRIMTAB_GITHUB_REPOS', area: 'GitHub', label: 'Repositories', kind: text, help: 'owner/name, comma-separated' },
  { key: 'TRIMTAB_WORKSPACE_DIR', area: 'GitHub', label: 'Working copies', kind: text, help: 'A folder on the server' },
  { key: 'TRIMTAB_GITHUB_POLL_SECONDS', area: 'GitHub', label: 'Check pull requests every (seconds)', kind: number },
  { key: 'TRIMTAB_GITHUB_API_URL', area: 'GitHub', label: 'API address', kind: text, help: 'Only for GitHub Enterprise' },
  { key: 'TRIMTAB_GITHUB_GIT_URL', area: 'GitHub', label: 'Git address', kind: text, help: 'Only for GitHub Enterprise' },

  { key: 'TRIMTAB_RUNNER', area: 'Agent runs', label: 'Runtimes on this server', kind: { type: 'set', options: ['claude-code', 'codex', 'gemini'], none: 'off' }, help: 'Installed programs; each also needs a key or a login' },
  { key: 'TRIMTAB_ANTHROPIC_API_KEY', area: 'Agent runs', label: 'Anthropic API key (Claude Code)', kind: secret, help: 'Or the login of the account the server runs as' },
  { key: 'TRIMTAB_OPENAI_API_KEY', area: 'Agent runs', label: 'OpenAI API key (Codex CLI)', kind: secret, help: 'Or a codex login of the account the server runs as' },
  { key: 'TRIMTAB_GEMINI_API_KEY', area: 'Agent runs', label: 'Gemini API key (Gemini CLI)', kind: secret, help: 'From Google AI Studio; or Vertex AI in the environment' },
  { key: 'TRIMTAB_RUN_CONCURRENCY', area: 'Agent runs', label: 'Runs at a time', kind: number },
  { key: 'TRIMTAB_RUN_TIMEOUT_MINUTES', area: 'Agent runs', label: 'Time limit per run (minutes)', kind: number },
  { key: 'TRIMTAB_RUN_MAX_USD', area: 'Agent runs', label: 'Cost limit per run (USD)', kind: text, help: 'A number, or none' },
  { key: 'TRIMTAB_CLAUDE_COMMAND', area: 'Agent runs', label: 'Claude Code program', kind: text },
  { key: 'TRIMTAB_CODEX_COMMAND', area: 'Agent runs', label: 'Codex CLI program', kind: text },
  { key: 'TRIMTAB_GEMINI_COMMAND', area: 'Agent runs', label: 'Gemini CLI program', kind: text },

  { key: 'TRIMTAB_PIPELINE', area: 'Pipeline', label: 'Pipeline', kind: onOff, help: 'Needs agent runs' },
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
