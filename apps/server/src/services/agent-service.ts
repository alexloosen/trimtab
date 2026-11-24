import { AuthenticationError, isActorId, PermissionError, ValidationError, type Actor, type Agent, type AgentRun } from '@trimtab/core';
import {
  findAgentByTokenHash,
  findRunByTokenHash,
  getAgent,
  listAgents,
  registerAgent,
  replaceAgentToken,
  setAgentStatus,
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

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async register(id: string, description: string, by: Actor): Promise<AgentWithToken> {
    if (!isActorId(id)) throw new ValidationError(`"${id}" is not a valid agent id: use lower case letters, digits, ".", "_" or "-"`);
    const token = newToken(TOKEN_PREFIX);
    const agent = await registerAgent(this.#pool, { id, description: description.trim(), tokenHash: hashToken(token), by });
    return { agent, token };
  }

  get(id: string): Promise<Agent> {
    return getAgent(this.#pool, id);
  }

  list(): Promise<Agent[]> {
    return listAgents(this.#pool);
  }

  pause(id: string, by: Actor): Promise<Agent> {
    return setAgentStatus(this.#pool, id, 'paused', by);
  }

  resume(id: string, by: Actor): Promise<Agent> {
    return setAgentStatus(this.#pool, id, 'active', by);
  }

  /** Issues a new token; the previous one stops working at once. */
  async rotateToken(id: string, by: Actor): Promise<AgentWithToken> {
    const token = newToken(TOKEN_PREFIX);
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
