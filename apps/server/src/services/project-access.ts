import {
  hasRole, isActorId, isTenantId, isWorkerAction, NotFoundError, PermissionError, ROLES, TRIMTAB_AGENT_ID, ValidationError,
  type Actor, type JsonObject, type Role, type User,
} from '@trimtab/core';
import { boundRepositories, getUser, repositoryOf, type Pool, type ProjectResource } from '@trimtab/db';

interface RepositoryGrants {
  users: Readonly<Record<string, Role>>;
  agents: readonly string[];
  twoApprovals?: readonly string[];
}

export interface ProjectRules {
  administrators: readonly string[];
  repositories: Readonly<Record<string, RepositoryGrants>>;
}

type Principal = { kind: 'human'; user: Pick<User, 'id' | 'role'> } | { kind: 'agent'; agent: { id: string } };
export type Boundary = 'self' | 'tenant' | 'work' | ProjectResource;
const repoActions = ['git.push', 'pr.open', 'pr.comment', 'pr.review', 'issue.comment'];
const caseActions = ['plan.propose', 'plan.review'];

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function ids(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && isActorId(id)) && new Set(value).size === value.length;
}

/** Deployment configuration, outside the settings editable by a tenant administrator. */
export function projectAccess(raw?: string): Map<string, ProjectRules> {
  const result = new Map<string, ProjectRules>();
  if (raw === undefined) return result;
  const invalid = new ValidationError('Invalid TRIMTAB_PROJECT_ACCESS. Check tenant IDs, repositories, grants and approval types.');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid; }
  if (!record(parsed) || !Object.keys(parsed).length) throw invalid;
  for (const [tenant, rules] of Object.entries(parsed)) {
    if (!isTenantId(tenant) || !record(rules) || Object.keys(rules).length !== 2 ||
        !ids(rules.administrators) || !rules.administrators.length || !record(rules.repositories) ||
        !Object.keys(rules.repositories).length) throw invalid;
    const repositories: Record<string, RepositoryGrants> = {};
    const assigned = new Set<string>();
    for (const [repo, grants] of Object.entries(rules.repositories)) {
      if (!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9._-]*$/.test(repo) || !record(grants) ||
          Object.keys(grants).some(key => !['users', 'agents', 'twoApprovals'].includes(key)) ||
          !record(grants.users) || !ids(grants.agents)) throw invalid;
      const users: Record<string, Role> = {};
      for (const [id, role] of Object.entries(grants.users)) {
        const valid = ROLES.find(candidate => candidate === role);
        if (!isActorId(id) || !valid || rules.administrators.includes(id)) throw invalid;
        users[id] = valid;
      }
      for (const id of grants.agents) {
        if (assigned.has(id) || id === TRIMTAB_AGENT_ID) throw invalid;
        assigned.add(id);
      }
      const twoApprovals = grants.twoApprovals === undefined ? [] : grants.twoApprovals;
      if (!ids(twoApprovals) || twoApprovals.some(type => !repoActions.includes(type) && !caseActions.includes(type) && !isWorkerAction(type))) throw invalid;
      repositories[repo] = { users, agents: grants.agents, twoApprovals };
    }
    result.set(tenant, { administrators: rules.administrators, repositories });
  }
  return result;
}

/** A missing deployment setting must never silently expose already restricted cases. */
export async function checkProjectConfiguration(pool: Pool, rules?: ProjectRules) {
  for (const repo of await boundRepositories(pool)) {
    if (!rules?.repositories[repo]) throw new ValidationError('Restore TRIMTAB_PROJECT_ACCESS for all repositories with existing work before startup.');
  }
}

export class ProjectAccess {
  readonly #pool: Pool;
  readonly #rules?: ProjectRules;

  constructor(pool: Pool, rules?: ProjectRules) {
    this.#pool = pool;
    this.#rules = rules;
  }

  get restricted() { return !!this.#rules; }

  allowsActionType(type: string): boolean {
    return !this.#rules || repoActions.includes(type) || caseActions.includes(type);
  }

  agentRepository(id: string): string | undefined {
    return this.repositories({ kind: 'agent', agent: { id } })?.[0];
  }

  sessionUser(user: User): User {
    if (!this.#rules) return user;
    const principal = { kind: 'human', user } as const;
    const tenantWide = !this.repositories(principal);
    const repositories: Record<string, Role> = {};
    for (const role of ROLES) {
      for (const repo of this.repositories(principal, role) ?? Object.keys(this.#rules.repositories)) repositories[repo] = role;
    }
    return { ...user, projects: { tenantWide, repositories } };
  }

  /** Undefined means tenant-wide. An empty grant never means unrestricted. */
  repositories(principal: Principal, role: Role = 'auditor'): string[] | undefined {
    if (!this.#rules) return undefined;
    if (principal.kind === 'human') {
      if (!hasRole(principal.user.role, role)) return [];
      if (principal.user.role === 'admin' && this.#rules.administrators.includes(principal.user.id)) return undefined;
    }
    return Object.entries(this.#rules.repositories).filter(([, grants]) => {
      if (principal.kind === 'agent') return grants.agents.includes(principal.agent.id);
      const grant = grants.users[principal.user.id];
      return grant && hasRole(grant, role);
    }).map(([repo]) => repo);
  }

  async authorize(principal: Principal, role: Role, boundary: Boundary, id?: string): Promise<void> {
    if (!this.#rules || boundary === 'self') return;
    const allowed = this.repositories(principal, role);
    if (!allowed) return;
    if (boundary === 'tenant' || !allowed.length) throw new PermissionError('This operation is outside your project access');
    if (boundary === 'work') return;
    if (!id || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new ValidationError('Expected a resource UUID');
    const repo = await repositoryOf(this.#pool, boundary, id);
    if (!repo || !allowed.includes(repo)) throw new NotFoundError(boundary, id);
  }

  async human(by: Actor): Promise<Principal> {
    if (by.type !== 'human') throw new PermissionError('A person must make this decision');
    const user = await getUser(this.#pool, by.id);
    if (user.status !== 'active') throw new PermissionError('This account is disabled');
    return { kind: 'human', user };
  }

  async forNewCase(by: Actor, requested?: string): Promise<string | undefined> {
    if (!this.#rules) {
      if (requested && by.type !== 'system') throw new ValidationError('Repository access is not configured');
      return undefined;
    }
    const allowed = by.type === 'system' ? undefined
      : this.repositories(by.type === 'agent' ? { kind: 'agent', agent: by } : await this.human(by), 'approver');
    if (!allowed && !requested) return undefined;
    const repo = requested ?? (allowed?.length === 1 ? allowed[0] : undefined);
    if (!repo || !Object.hasOwn(this.#rules.repositories, repo) || (allowed && !allowed.includes(repo))) {
      throw new PermissionError('Select a repository you can open work in');
    }
    return repo;
  }

  async agentCase(agentId: string, caseId: string): Promise<void> {
    await this.authorize({ kind: 'agent', agent: { id: agentId } }, 'auditor', 'case', caseId);
  }

  /** Compound operations must check the proposed launch before recording a note or cancelling runs. */
  async checkRun(caseId: string, agentId: string, repo?: string) {
    if (!this.#rules) return;
    await this.agentCase(agentId, caseId);
    if (repo && this.agentRepository(agentId) !== repo) throw new PermissionError('The workspace must use the case repository');
  }

  /** The case owns the boundary. An action target or an amendment can never move it. */
  async checkProposal(input: { agentId: string; caseId: string; type: string; target: JsonObject; payload: JsonObject; callbackUrl?: string | null }) {
    if (!this.#rules) return false;
    const { agentId, caseId, type, target, payload } = input;
    const repo = await repositoryOf(this.#pool, 'case', caseId);
    if (agentId === TRIMTAB_AGENT_ID && !repo) return false;
    if (repo && agentId === TRIMTAB_AGENT_ID && isWorkerAction(type)) return this.requiresTwo(repo, type);
    if (!repo || !this.#rules.repositories[repo]?.agents.includes(agentId)) throw new NotFoundError('case', caseId);
    if (input.callbackUrl || (!caseActions.includes(type) && (!repoActions.includes(type) || target.repo !== repo)) ||
        (type === 'pr.open' && payload.draft === false)) {
      throw new PermissionError('Use a project action with the case repository and draft pull requests only');
    }
    return this.requiresTwo(repo, type);
  }

  requiresTwo(repo: string | null, type: string) {
    return !!repo && this.#rules?.repositories[repo]?.twoApprovals?.includes(type) === true;
  }

  mayApprove(repo: string | null, id: string, role: Role): boolean {
    if (!this.#rules || !repo) return false;
    const allowed = this.repositories({ kind: 'human', user: { id, role } }, 'approver');
    return !allowed || allowed.includes(repo);
  }
}
