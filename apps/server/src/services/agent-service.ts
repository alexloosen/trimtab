import {
  AuthenticationError,
  ConflictError,
  DEFAULT_TENANT_ID,
  isActorId,
  isModelName,
  NotFoundError,
  PermissionError,
  redactSensitiveText,
  TRIMTAB_AGENT_ID,
  ValidationError,
  type Actor,
  type Agent,
  type AgentRun,
  type AgentRuntime,
} from '@trimtab/core';
import {
  findAgentByTokenHash,
  findRunByTokenHash,
  getAgent,
  listAgents,
  registerAgent,
  replaceAgentToken,
  type Pool,
} from '@trimtab/db';
import { hashToken, newToken } from './secrets.ts';

const TOKEN_PREFIX = 'tt_';
/** Tokens Trimtab issues for one run of an agent it started (ADR 0010). */
export const RUN_TOKEN_PREFIX = 'ttr_';

/** An agent together with its token, which exists only in this result and is never stored. */
/** Who a bearer token belongs to: an agent, and the run if it is a run token. */
export interface AuthenticatedAgent {
  agent: Agent;
  /** Set for run tokens: the caller may act on this run's case only. */
  run: AgentRun | null;
}

export interface AgentWithToken {
  agent: Agent;
  token: string;
}

/** Registering agents, managing their tokens, and authenticating them. */
export class AgentService {
  readonly #pool: Pool;
  /** The tenant this service works in; its tokens name it (ADR 0022). */
  readonly #tenantId: string;

  constructor(pool: Pool, tenantId: string = DEFAULT_TENANT_ID) {
    this.#pool = pool;
    this.#tenantId = tenantId;
  }

  /**
   * Registers Trimtab's own agent the first time it is needed (ADR 0017), with an audit entry like
   * any agent. It proposes undo actions and policy changes for people; its token is never shown,
   * since nobody authenticates as Trimtab.
   */
  async ensureTrimtab(): Promise<void> {
    try {
      await getAgent(this.#pool, TRIMTAB_AGENT_ID);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      await this.register(TRIMTAB_AGENT_ID, 'Trimtab itself: proposes undoing actions and changing the policy when a person asks for it.', {
        type: 'system',
        id: 'trimtab',
      }).catch((race: unknown) => {
        if (!(race instanceof ConflictError)) throw race;
      });
    }
  }

  /** Registers an agent and issues its token; `worksWith` records what it runs on (ADR 0028), in the same step. */
  async register(id: string, description: string, by: Actor, worksWith?: { runtime: AgentRuntime; model: string | null }): Promise<AgentWithToken> {
    if (!isActorId(id)) throw new ValidationError(`"${id}" is not a valid agent id: use lower case letters, digits, ".", "_" or "-"`);
    const model = worksWith?.model?.trim() || null;
    if (model !== null && !isModelName(model)) throw new ValidationError(`"${model}" is not a model name`);
    const token = newToken(TOKEN_PREFIX, this.#tenantId);
    const agent = await registerAgent(this.#pool, {
      id,
      description: redactSensitiveText(description.trim()),
      tokenHash: hashToken(token),
      by,
      ...(worksWith ? { worksWith: { runtime: worksWith.runtime, model } } : {}),
    });
    return { agent, token };
  }

  get(id: string): Promise<Agent> {
    return getAgent(this.#pool, id);
  }

  list(): Promise<Agent[]> {
    return listAgents(this.#pool);
  }

  /** Issues a new token; the previous one stops working at once. */
  async rotateToken(id: string, by: Actor): Promise<AgentWithToken> {
    const token = newToken(TOKEN_PREFIX, this.#tenantId);
    const agent = await replaceAgentToken(this.#pool, id, hashToken(token), by);
    return { agent, token };
  }

  /**
   * Resolves a bearer token to its agent, and for run tokens to the run. Unknown tokens, tokens of
   * ended or expired runs, and paused agents are refused.
   */
  async authenticate(token: string): Promise<AuthenticatedAgent> {
    let found: AuthenticatedAgent | null = null;
    if (token.startsWith(RUN_TOKEN_PREFIX)) {
      const run = await findRunByTokenHash(this.#pool, hashToken(token));
      if (run) found = { agent: await getAgent(this.#pool, run.agentId), run };
    } else if (token.startsWith(TOKEN_PREFIX)) {
      const agent = await findAgentByTokenHash(this.#pool, hashToken(token));
      if (agent) found = { agent, run: null };
    }
    if (!found) throw new AuthenticationError('Invalid agent token');
    if (found.agent.status !== 'active') throw new PermissionError(`Agent ${found.agent.id} is ${found.agent.status}`);
    return found;
  }
}
