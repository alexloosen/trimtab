import { AuthenticationError, isActorId, PermissionError, ValidationError, type Actor, type Agent } from '@trimtab/core';
import {
  findAgentByTokenHash,
  getAgent,
  listAgents,
  registerAgent,
  replaceAgentToken,
  setAgentStatus,
  type Pool,
} from '@trimtab/db';
import { hashToken, newToken } from './secrets.ts';

const TOKEN_PREFIX = 'tt_';

/** An agent together with its token, which exists only in this result and is never stored. */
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

  /** Resolves a bearer token to its agent. Unknown tokens and paused agents are refused. */
  async authenticate(token: string): Promise<Agent> {
    const agent = token.startsWith(TOKEN_PREFIX) ? await findAgentByTokenHash(this.#pool, hashToken(token)) : null;
    if (!agent) throw new AuthenticationError('Invalid agent token');
    if (agent.status !== 'active') throw new PermissionError(`Agent ${agent.id} is ${agent.status}`);
    return agent;
  }
}
