import { createHash, randomBytes } from 'node:crypto';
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

/** Prefix that makes Trimtab tokens recognizable, e.g. for secret scanners. */
const TOKEN_PREFIX = 'tt_';

/** An agent together with its token, which exists only in this result and is never stored. */
export interface AgentWithToken {
  agent: Agent;
  token: string;
}

function newToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

/** Tokens are high-entropy random values, so a fast hash without salt is enough (unlike passwords). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Registering agents, managing their tokens, and authenticating them. */
export class AgentService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async register(id: string, description: string, by: Actor): Promise<AgentWithToken> {
    if (!isActorId(id)) throw new ValidationError(`"${id}" is not a valid agent id: use lower case letters, digits, ".", "_" or "-"`);
    const token = newToken();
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
    const token = newToken();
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
