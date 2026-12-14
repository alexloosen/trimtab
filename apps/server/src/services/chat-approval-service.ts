import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  actorOf,
  AuthenticationError,
  caseReference,
  CHAT_CHANNELS,
  fieldsAsText,
  hasRole,
  PermissionError,
  ValidationError,
  type Action,
  type Actor,
  type Case,
  type ChatChannel,
  type ChatLinkState,
  type User,
} from '@trimtab/core';
import {
  findUserBySlackId,
  findUserByTeamsId,
  getAction,
  getCase,
  confirmChatLink,
  pendingChatLinks,
  proveChatLink,
  revokeChatLink,
  startChatLink,
  recordChatApprovalSent,
  recordRefusedChatApproval,
  type Pool,
} from '@trimtab/db';
import type { ActionService } from './action-service.ts';
import { deliverFollowups } from './followup-service.ts';
import { hashToken, newToken } from './secrets.ts';

const NOTIFIER: Actor = { type: 'system', id: 'notifier' };
const MAX_REPLAY_SKEW_SECONDS = 300;
const MAX_EXCERPT_CHARS = 1200;

export interface ChatApprovalOptions {
  slack: {
    webhookUrl: string | null;
    signingSecret: string | null;
  };
  teams: {
    webhookUrl: string | null;
    signingSecret: string | null;
  };
  publicUrl: string;
  onError: (error: unknown) => void;
}

export const DEFAULT_CHAT_APPROVAL_OPTIONS: ChatApprovalOptions = {
  slack: { webhookUrl: null, signingSecret: null },
  teams: { webhookUrl: null, signingSecret: null },
  publicUrl: 'http://127.0.0.1:4100',
  onError: (error) => console.error('Chat approval error:', error),
};

function truncate(text: string, max = MAX_EXCERPT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function summarizeActionExcerpt(action: Action): string {
  if (action.type === 'mail.send' || action.type === 'mail.draft') {
    const to = typeof action.target.to === 'string' ? action.target.to : '';
    const subject = typeof action.payload.subject === 'string' ? action.payload.subject : '';
    const body = typeof action.payload.body === 'string' ? action.payload.body : '';
    return truncate([`To: ${to}`, `Subject: ${subject}`, '', body].join('\n').trim());
  }
  const sections: string[] = [];
  if (Object.keys(action.target).length > 0) sections.push(`Target:\n${fieldsAsText(action.target)}`);
  if (Object.keys(action.payload).length > 0) sections.push(`Payload:\n${fieldsAsText(action.payload)}`);
  return truncate(sections.join('\n\n') || '(no parameters)');
}

function caseUrlFor(publicUrl: string, caseId: string): string {
  return `${publicUrl.replace(/\/$/, '')}/#/cases/${caseId}`;
}

/**
 * Formats a Slack Block Kit message for a queued action.
 * T2 (and lower) actions include interactive Approve and Reject buttons; T3 actions link to the
 * console only so four-eyes verification always happens in the console.
 */
export function buildSlackApprovalMessage(action: Action, caseInfo: Pick<Case, 'id' | 'number' | 'title'>, publicUrl: string): Record<string, unknown> {
  const ref = caseReference(caseInfo.number);
  const tier = action.riskTier ?? 'T2';
  const interactive = tier !== 'T3';
  const url = caseUrlFor(publicUrl, caseInfo.id);
  const excerpt = summarizeActionExcerpt(action);
  const fallbackText = interactive
    ? `[${tier}] ${action.agentId} proposes ${action.type} in ${ref} "${caseInfo.title}"`
    : `[${tier}] Critical action ${action.type} in ${ref} "${caseInfo.title}" requires console four-eyes review`;

  const actionElements: Record<string, unknown>[] = [];
  if (interactive) {
    actionElements.push(
      {
        type: 'button',
        action_id: 'trimtab_approve',
        style: 'primary',
        text: { type: 'plain_text', text: 'Approve' },
        value: JSON.stringify({ actionId: action.id, revision: action.revision, decision: 'approve' }),
      },
      {
        type: 'button',
        action_id: 'trimtab_reject',
        style: 'danger',
        text: { type: 'plain_text', text: 'Reject' },
        value: JSON.stringify({ actionId: action.id, revision: action.revision, decision: 'reject' }),
      },
    );
  }
  actionElements.push({
    type: 'button',
    action_id: 'trimtab_open_console',
    text: { type: 'plain_text', text: interactive ? 'Open in Console' : 'Review in Console (T3)' },
    url,
  });

  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: truncate(`${tier} Approval · ${action.type} (${ref})`, 150),
      },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Case:*\n<${url}|${ref} — ${caseInfo.title}>` },
        { type: 'mrkdwn', text: `*Agent:*\n\`${action.agentId}\`` },
      ],
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Reason:* ${truncate(action.reason, 400)}\n\n\`\`\`\n${excerpt}\n\`\`\``,
      },
    },
    {
      type: 'actions',
      elements: actionElements,
    },
  ];

  if (!interactive) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: 'Critical (T3) actions require four-eyes review in the Trimtab console and cannot be approved from chat.',
        },
      ],
    });
  }

  return { text: fallbackText, blocks };
}

/**
 * Formats a Microsoft Teams Adaptive Card envelope for a queued action.
 * T2 actions include Approve/Reject submit actions; T3 actions only link into the console.
 */
export function buildTeamsApprovalCard(action: Action, caseInfo: Pick<Case, 'id' | 'number' | 'title'>, publicUrl: string): Record<string, unknown> {
  const ref = caseReference(caseInfo.number);
  const tier = action.riskTier ?? 'T2';
  const interactive = tier !== 'T3';
  const url = caseUrlFor(publicUrl, caseInfo.id);
  const excerpt = summarizeActionExcerpt(action);

  const actions: Record<string, unknown>[] = [];
  if (interactive) {
    actions.push(
      {
        type: 'Action.Submit',
        title: 'Approve',
        style: 'positive',
        data: { actionId: action.id, revision: action.revision, decision: 'approve' },
      },
      {
        type: 'Action.Submit',
        title: 'Reject',
        style: 'destructive',
        data: { actionId: action.id, revision: action.revision, decision: 'reject' },
      },
    );
  }
  actions.push({
    type: 'Action.OpenUrl',
    title: interactive ? 'Open in Console' : 'Review in Console (T3)',
    url,
  });

  const body: Record<string, unknown>[] = [
    {
      type: 'TextBlock',
      size: 'Medium',
      weight: 'Bolder',
      text: `${tier} Approval · ${action.type} (${ref})`,
    },
    {
      type: 'FactSet',
      facts: [
        { title: 'Case', value: `${ref} — ${caseInfo.title}` },
        { title: 'Agent', value: action.agentId },
        { title: 'Risk tier', value: tier },
        { title: 'Reason', value: truncate(action.reason, 400) },
      ],
    },
    {
      type: 'TextBlock',
      wrap: true,
      fontType: 'Monospace',
      text: excerpt,
    },
  ];

  if (!interactive) {
    body.push({
      type: 'TextBlock',
      wrap: true,
      isSubtle: true,
      text: 'Critical (T3) actions require four-eyes review in the Trimtab console and cannot be approved from chat.',
    });
  }

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body,
          actions,
        },
      },
    ],
  };
}

function timingSafeHexEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Verifies Slack's `x-slack-signature` (`v0=<hmac-sha256>`) and 5-minute replay timestamp window. */
export function verifySlackSignature(
  rawBody: string,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  signingSecret: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signingSecret || !timestampHeader || !signatureHeader) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(nowMs / 1000) - ts) > MAX_REPLAY_SKEW_SECONDS) return false;
  const base = `v0:${timestampHeader}:${rawBody}`;
  const expected = `v0=${createHmac('sha256', signingSecret).update(base, 'utf8').digest('hex')}`;
  return timingSafeHexEqual(expected, signatureHeader);
}

/** Verifies Teams interactive callback HMAC signature (`x-trimtab-teams-signature: sha256=<hmac>`). */
export function verifyTeamsSignature(
  rawBody: string,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  signingSecret: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signingSecret || !timestampHeader || !signatureHeader) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(nowMs / 1000) - ts) > MAX_REPLAY_SKEW_SECONDS) return false;
  const base = `${timestampHeader}:${rawBody}`;
  const expected = `sha256=${createHmac('sha256', signingSecret).update(base, 'utf8').digest('hex')}`;
  return timingSafeHexEqual(expected, signatureHeader);
}

export interface ChatInteractionOutcome {
  ok: boolean;
  decision?: 'approved' | 'rejected';
  actionId?: string;
  text: string;
}

interface ParsedChatDecision {
  revision?: number;
  externalUserId: string;
  actionId: string;
  approve: boolean;
  comment: string | null;
}

function parseSlackPayload(rawBody: string, contentType: string): ParsedChatDecision {
  let payloadText = rawBody;
  if (contentType.includes('application/x-www-form-urlencoded') || rawBody.startsWith('payload=')) {
    const params = new URLSearchParams(rawBody);
    const extracted = params.get('payload');
    if (!extracted) throw new ValidationError('Missing Slack interaction payload');
    payloadText = extracted;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(payloadText);
  } catch {
    throw new ValidationError('Invalid Slack interaction JSON payload');
  }
  if (typeof doc !== 'object' || doc === null) throw new ValidationError('Invalid Slack payload');
  const record = doc as Record<string, unknown>;
  const userObj = record.user as Record<string, unknown> | undefined;
  const externalUserId = typeof userObj?.id === 'string' ? userObj.id.trim() : '';
  const actions = Array.isArray(record.actions) ? record.actions : [];
  const first = actions[0] as Record<string, unknown> | undefined;
  if (!externalUserId || !first || typeof first.value !== 'string') {
    throw new ValidationError('Slack interaction is missing user.id or actions[0].value');
  }
  let parsedValue: unknown;
  try {
    parsedValue = JSON.parse(first.value);
  } catch {
    throw new ValidationError('Slack action value must be JSON');
  }
  if (typeof parsedValue !== 'object' || parsedValue === null) throw new ValidationError('Invalid Slack action value');
  const val = parsedValue as Record<string, unknown>;
  const actionId = typeof val.actionId === 'string' ? val.actionId : '';
  const decision = val.decision;
  if (!actionId || (decision !== 'approve' && decision !== 'reject')) {
    throw new ValidationError('Slack action value must contain actionId and decision (approve|reject)');
  }
  const comment = typeof val.comment === 'string' && val.comment.trim() ? val.comment.trim() : null;
  return { externalUserId, actionId, revision: typeof val.revision === 'number' ? val.revision : undefined, approve: decision === 'approve', comment };
}

function parseTeamsPayload(rawBody: string): ParsedChatDecision {
  let doc: unknown;
  try {
    doc = JSON.parse(rawBody);
  } catch {
    throw new ValidationError('Invalid Teams interaction JSON payload');
  }
  if (typeof doc !== 'object' || doc === null) throw new ValidationError('Invalid Teams payload');
  const record = doc as Record<string, unknown>;
  const fromObj = record.from as Record<string, unknown> | undefined;
  const externalUserId =
    typeof record.userId === 'string'
      ? record.userId.trim()
      : typeof fromObj?.aadObjectId === 'string'
        ? fromObj.aadObjectId.trim()
        : typeof fromObj?.id === 'string'
          ? fromObj.id.trim()
          : '';
  const dataObj = (typeof record.value === 'object' && record.value !== null ? record.value : record) as Record<string, unknown>;
  const actionId = typeof dataObj.actionId === 'string' ? dataObj.actionId : '';
  const decision = dataObj.decision;
  if (!externalUserId || !actionId || (decision !== 'approve' && decision !== 'reject')) {
    throw new ValidationError('Teams interaction must include userId (or from.id), actionId, and decision (approve|reject)');
  }
  const comment = typeof dataObj.comment === 'string' && dataObj.comment.trim() ? dataObj.comment.trim() : null;
  return { externalUserId, actionId, revision: typeof dataObj.revision === 'number' ? dataObj.revision : undefined, approve: decision === 'approve', comment };
}

/**
 * Delivers approval cards to Slack and Microsoft Teams and processes signed interactive T2
 * Approve/Reject callbacks with verified Trimtab user mapping (Phase 9.2).
 */
export class ChatApprovalService {
  readonly #pool: Pool;
  readonly #actions: ActionService;
  readonly #options: ChatApprovalOptions;
  readonly #pending = new Set<Promise<void>>();

  constructor(pool: Pool, actions: ActionService, options: Partial<ChatApprovalOptions> = {}) {
    this.#pool = pool;
    this.#actions = actions;
    this.#options = {
      slack: options.slack ?? DEFAULT_CHAT_APPROVAL_OPTIONS.slack,
      teams: options.teams ?? DEFAULT_CHAT_APPROVAL_OPTIONS.teams,
      publicUrl: options.publicUrl ?? DEFAULT_CHAT_APPROVAL_OPTIONS.publicUrl,
      onError: options.onError ?? DEFAULT_CHAT_APPROVAL_OPTIONS.onError,
    };
  }

  async links(user: User, token: string): Promise<ChatLinkState[]> {
    const pending = await pendingChatLinks(this.#pool, { userId: user.id, sessionHash: hashToken(token) });
    return CHAT_CHANNELS.map(channel => ({
      channel, enabled: Boolean(this.#options[channel].signingSecret),
      linkedId: channel === 'slack' ? user.slackUserId : user.teamsUserId,
      pending: pending.get(channel),
    }));
  }

  #checkLinking(channel: ChatChannel) {
    if (!this.#options[channel].signingSecret) throw new PermissionError('Chat linking is unavailable. Use console decisions.');
  }

  async startLink(userId: string, token: string, channel: ChatChannel) {
    this.#checkLinking(channel);
    const code = newToken('ttl_');
    const challenge = await startChatLink(this.#pool, { userId, sessionHash: hashToken(token) }, channel, hashToken(code));
    return { ...challenge, code };
  }

  async confirmLink(userId: string, token: string, channel: ChatChannel, id: string) {
    this.#checkLinking(channel);
    await confirmChatLink(this.#pool, { userId, sessionHash: hashToken(token) }, channel, id);
    return { ok: true };
  }

  async unlink(userId: string, channel: ChatChannel, by: Actor) {
    await revokeChatLink(this.#pool, userId, channel, by);
    return { ok: true };
  }

  /** Authenticate the original bytes before parsing the provider's sender or reading the challenge. */
  async proveLink(channel: ChatChannel, raw: string, timestamp?: string, signature?: string) {
    const verify = channel === 'slack' ? verifySlackSignature : verifyTeamsSignature;
    if (!verify(raw, timestamp, signature, this.#options[channel].signingSecret)) throw new AuthenticationError('Invalid signature');
    let code: unknown;
    let external: unknown;
    if (channel === 'slack') {
      const form = new URLSearchParams(raw);
      if (form.get('command') !== '/trimtab-link') throw new ValidationError('Use the private link command');
      code = form.get('text')?.trim();
      external = form.get('user_id');
    } else {
      let payload: unknown;
      try { payload = JSON.parse(raw); } catch { throw new ValidationError('Invalid Teams link request'); }
      if (!payload || typeof payload !== 'object' || !('command' in payload) || payload.command !== 'trimtab-link' ||
          !('code' in payload) || !('userId' in payload)) throw new ValidationError('Invalid Teams link request');
      code = payload.code;
      external = payload.userId;
    }
    const identity = channel === 'slack' ? /^[A-Za-z0-9._-]{2,64}$/ : /^[A-Za-z0-9._:@-]{2,200}$/;
    if (typeof code !== 'string' || !/^ttl_[A-Za-z0-9_-]{43}$/.test(code) ||
        typeof external !== 'string' || !identity.test(external)) throw new ValidationError('Invalid link code or account');
    await proveChatLink(this.#pool, channel, hashToken(code), external);
    return { response_type: 'ephemeral', text: 'Return to your Trimtab Account to confirm this identity. No decision has been made.' };
  }

  /** Pin a queue entry to the original channel without persisting the webhook URL. */
  #destinations() {
    return (['slack', 'teams'] as const).flatMap(channel => {
      const url = this.#options[channel].webhookUrl;
      if (!url) return [];
      const recipient = channel + ':' + createHash('sha256').update(url).digest('hex');
      return [{ recipient, url, channel }];
    });
  }

  recipients(): string[] {
    return this.#destinations().map(item => item.recipient);
  }

  notifyQueued(action: Action): Promise<void> {
    if (!this.#destinations().length) return Promise.resolve();
    const task = this.deliver(action.id).catch(this.#options.onError);
    this.#pending.add(task);
    return task.finally(() => this.#pending.delete(task));
  }

  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  async deliver(actionId?: string) {
    await deliverFollowups(this.#pool, ['approval_chat'], async (action, task) => {
      const destination = this.#destinations().find(candidate => candidate.recipient === task.recipient);
      if (!destination || action.status !== 'queued') return 'obsolete';
      if (!(await this.#actions.readyForNotice(action))) return 'deferred';
      const { channel, url } = destination;
      const item = await getCase(this.#pool, action.caseId);
      const build = channel === 'slack' ? buildSlackApprovalMessage : buildTeamsApprovalCard;
      const res = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(build(action, item, this.#options.publicUrl)),
      });
      if (!res.ok) throw new Error(`${channel} webhook responded ${res.status}`);
      await recordChatApprovalSent(this.#pool, {
        actionId: action.id, caseId: action.caseId, channel, interactive: action.riskTier !== 'T3', by: NOTIFIER,
      });
      return 'sent';
    }, this.#options.onError, actionId);
  }

  async handleSlackInteraction(input: {
    rawBody: string;
    contentType: string;
    timestamp: string | undefined;
    signature: string | undefined;
  }): Promise<ChatInteractionOutcome> {
    if (!verifySlackSignature(input.rawBody, input.timestamp, input.signature, this.#options.slack.signingSecret)) {
      throw new AuthenticationError('Invalid Slack signature');
    }
    const parsed = parseSlackPayload(input.rawBody, input.contentType);
    return this.#decideFromChat('slack', parsed);
  }

  async handleTeamsInteraction(input: {
    rawBody: string;
    timestamp: string | undefined;
    signature: string | undefined;
  }): Promise<ChatInteractionOutcome> {
    if (!verifyTeamsSignature(input.rawBody, input.timestamp, input.signature, this.#options.teams.signingSecret)) {
      throw new AuthenticationError('Invalid Teams signature');
    }
    const parsed = parseTeamsPayload(input.rawBody);
    return this.#decideFromChat('teams', parsed);
  }

  async #decideFromChat(channel: 'slack' | 'teams', parsed: ParsedChatDecision): Promise<ChatInteractionOutcome> {
    const action = await getAction(this.#pool, parsed.actionId);
    const user =
      channel === 'slack'
        ? await findUserBySlackId(this.#pool, parsed.externalUserId)
        : await findUserByTeamsId(this.#pool, parsed.externalUserId);

    if (!user) {
      await recordRefusedChatApproval(this.#pool, {
        actionId: action.id,
        caseId: action.caseId,
        channel,
        externalUserId: parsed.externalUserId,
        reason: 'unmapped_user',
        by: NOTIFIER,
      });
      throw new PermissionError(`No Trimtab account is linked to ${channel} user ${parsed.externalUserId}`);
    }

    if (user.status !== 'active' || !hasRole(user.role, 'approver')) {
      await recordRefusedChatApproval(this.#pool, {
        actionId: action.id,
        caseId: action.caseId,
        channel,
        externalUserId: parsed.externalUserId,
        reason: user.status !== 'active' ? 'user_disabled' : 'insufficient_role',
        by: NOTIFIER,
      });
      throw new PermissionError(`User ${user.id} is not an active approver`);
    }

    if (action.riskTier === 'T3') {
      await recordRefusedChatApproval(this.#pool, {
        actionId: action.id,
        caseId: action.caseId,
        channel,
        externalUserId: parsed.externalUserId,
        reason: 't3_console_only',
        by: NOTIFIER,
      });
      throw new PermissionError('Critical (T3) actions require four-eyes review in the Trimtab console');
    }

    const decided = await this.#actions.decide(action.id, {
      approve: parsed.approve,
      revision: parsed.revision,
      by: actorOf(user),
      comment: parsed.comment,
      channel,
      viaExternalUserId: parsed.externalUserId,
    });

    const verb = decided.status === 'approved' ? 'Approved' : 'Rejected';
    return {
      ok: true,
      decision: decided.status === 'approved' ? 'approved' : 'rejected',
      actionId: decided.id,
      text: `${verb} ${decided.type} by ${user.displayName} (${user.id}) via ${channel}.`,
    };
  }
}
