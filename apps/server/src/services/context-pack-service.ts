import { ValidationError, type Actor, type ContextPack } from '@trimtab/core';
import { requireSafeFields } from './data-boundary.ts';
import {
  activeContextPacksForRepo,
  archiveContextPack,
  listContextPacks,
  loadContextPackVersions,
  publishContextPack,
  type Pool,
} from '@trimtab/db';

const PACK_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_CONTENT_LENGTH = 200_000;

export interface PublishContextPackCommand {
  name: string;
  repo?: string | null;
  description?: string;
  content: string;
  by: Actor;
}

/**
 * Manages versioned shared project context packs (such as AGENTS.md, architecture conventions,
 * and coding guidelines) injected automatically into managed agent runs (Phase 8.4).
 */
export class ContextPackService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  list(options: { activeOnly?: boolean } = {}): Promise<ContextPack[]> {
    return listContextPacks(this.#pool, options);
  }

  activeForRepo(repo: string | null): Promise<ContextPack[]> {
    return activeContextPacksForRepo(this.#pool, repo);
  }

  loadVersions(refs: readonly { name: string; version: number }[]): Promise<ContextPack[]> {
    return loadContextPackVersions(this.#pool, refs);
  }

  async publish(command: PublishContextPackCommand): Promise<ContextPack> {
    requireSafeFields(command.name, command.repo, command.description, command.content);
    const name = command.name.trim();
    if (!PACK_NAME.test(name)) {
      throw new ValidationError(`Context pack name "${name}" must use lowercase letters, digits, ".", "_" or "-"`);
    }
    const repo = command.repo?.trim() || null;
    if (repo !== null && !REPO_NAME.test(repo)) {
      throw new ValidationError(`Repository "${repo}" must be in "owner/name" format`);
    }
    const content = command.content.trim();
    if (!content) throw new ValidationError('Context pack content must not be empty');
    if (content.length > MAX_CONTENT_LENGTH) {
      throw new ValidationError(`Context pack content exceeds ${MAX_CONTENT_LENGTH} characters`);
    }
    return publishContextPack(this.#pool, {
      name,
      repo,
      description: command.description,
      content,
      by: command.by,
    });
  }

  archive(name: string, by: Actor): Promise<ContextPack> {
    const clean = name.trim();
    if (!PACK_NAME.test(clean)) {
      throw new ValidationError(`Context pack name "${clean}" is not valid`);
    }
    return archiveContextPack(this.#pool, clean, by);
  }
}
