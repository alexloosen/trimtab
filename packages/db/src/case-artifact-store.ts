import { randomUUID } from 'node:crypto';
import {
  commitsIn,
  externalLinkLabel,
  githubBranchUrl,
  githubCommitUrl,
  githubCompareUrl,
  githubRepoUrl,
  shortSha,
  type CaseArtifact,
  type CaseArtifactKind,
  type JsonObject,
} from '@trimtab/core';
import { getCase, listActionsForCase } from './case-action-store.ts';
import { listPullRequestsOfCase } from './pull-request-store.ts';
import { listRunsOfCase } from './run-store.ts';
import type { Pool, PoolClient } from './pool.ts';

interface CaseArtifactRow {
  id: string;
  case_id: string;
  kind: CaseArtifactKind;
  label: string;
  url: string | null;
  meta: JsonObject;
  source: string;
  action_id: string | null;
  created_at: Date;
}

function toArtifact(row: CaseArtifactRow): CaseArtifact {
  return {
    id: row.id,
    caseId: row.case_id,
    kind: row.kind,
    label: row.label,
    url: row.url,
    meta: row.meta ?? {},
    source: row.source,
    actionId: row.action_id,
    createdAt: row.created_at.toISOString(),
  };
}

export interface UpsertCaseArtifactInput {
  caseId: string;
  kind: CaseArtifactKind;
  label: string;
  url?: string | null;
  meta?: JsonObject;
  source?: string;
  actionId?: string | null;
}

const WEB_URL = /^https?:\/\/\S+$/;

function safeUrl(value: unknown): string | null {
  return typeof value === 'string' && WEB_URL.test(value.trim()) ? value.trim() : null;
}

/** Idempotently records an external or Git artifact on a case, merging metadata on repeat writes. */
export async function upsertCaseArtifact(db: Pool | PoolClient, input: UpsertCaseArtifactInput): Promise<CaseArtifact> {
  const url = safeUrl(input.url);
  const result = await db.query<CaseArtifactRow>(
    `INSERT INTO case_artifacts (id, case_id, kind, label, url, meta, source, action_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     ON CONFLICT (case_id, kind, label) DO UPDATE
       SET url = COALESCE(EXCLUDED.url, case_artifacts.url),
           meta = case_artifacts.meta || EXCLUDED.meta,
           action_id = COALESCE(EXCLUDED.action_id, case_artifacts.action_id)
     RETURNING *`,
    [
      randomUUID(),
      input.caseId,
      input.kind,
      input.label.trim(),
      url,
      JSON.stringify(input.meta ?? {}),
      input.source ?? 'action',
      input.actionId ?? null,
    ],
  );
  return toArtifact(result.rows[0]!);
}

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Returns every structured artifact of a case: persisted `case_artifacts` merged with artifacts
 * derived from the case's own external link, pull requests, workspace runs, and executed actions
 * (so historical cases from before migration 026 show full traceability too).
 */
export async function listCaseArtifacts(pool: Pool, caseId: string): Promise<CaseArtifact[]> {
  const caseRecord = await getCase(pool, caseId);
  const [storedRows, pulls, runs, actions] = await Promise.all([
    pool.query<CaseArtifactRow>('SELECT * FROM case_artifacts WHERE case_id = $1 ORDER BY created_at, id', [caseId]),
    listPullRequestsOfCase(pool, caseId),
    listRunsOfCase(pool, caseId),
    listActionsForCase(pool, caseId),
  ]);

  const byKey = new Map<string, CaseArtifact>();
  const add = (artifact: CaseArtifact) => {
    const key = `${artifact.kind}:${artifact.label}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, artifact);
      return;
    }
    byKey.set(key, {
      ...existing,
      url: existing.url ?? artifact.url,
      meta: { ...artifact.meta, ...existing.meta },
    });
  };

  for (const row of storedRows.rows) add(toArtifact(row));

  // 1. Primary external ticket / ClickUp / GitHub issue link from the case record.
  if (caseRecord.url || caseRecord.externalRef) {
    const info = externalLinkLabel(caseRecord.url, caseRecord.externalRef);
    add({
      id: `derived:case-ticket:${caseRecord.id}`,
      caseId,
      kind: 'ticket',
      label: info.label,
      url: caseRecord.url,
      meta: { provider: info.provider, ...(caseRecord.externalRef ? { externalRef: caseRecord.externalRef } : {}) },
      source: caseRecord.source ?? 'case',
      actionId: null,
      createdAt: caseRecord.createdAt,
    });
  }

  // 2. Pull requests, their repos, branches (with tree + compare links), and review URLs.
  for (const pr of pulls) {
    const webBase = pr.url.startsWith('https://github.com/') ? 'https://github.com' : undefined;
    add({
      id: `derived:repo:${pr.repo}`,
      caseId,
      kind: 'repo',
      label: pr.repo,
      url: githubRepoUrl(pr.repo, webBase),
      meta: { repo: pr.repo },
      source: 'pull_request',
      actionId: pr.openedByActionId,
      createdAt: pr.createdAt,
    });
    add({
      id: `derived:branch:${pr.repo}:${pr.head}`,
      caseId,
      kind: 'branch',
      label: pr.head,
      url: githubBranchUrl(pr.repo, pr.head, webBase),
      meta: {
        repo: pr.repo,
        branch: pr.head,
        base: pr.base,
        compareUrl: githubCompareUrl(pr.repo, pr.base, pr.head, webBase),
      },
      source: 'pull_request',
      actionId: pr.openedByActionId,
      createdAt: pr.createdAt,
    });
    add({
      id: `derived:pr:${pr.id}`,
      caseId,
      kind: 'pull_request',
      label: `${pr.repo}#${pr.number}`,
      url: pr.url,
      meta: {
        repo: pr.repo,
        number: pr.number,
        state: pr.state,
        reviewStatus: pr.reviewStatus,
        head: pr.head,
        base: pr.base,
      },
      source: 'pull_request',
      actionId: pr.openedByActionId,
      createdAt: pr.createdAt,
    });
    for (const ev of pr.events) {
      if (ev.kind === 'review' && ev.url) {
        add({
          id: `derived:review:${ev.id}`,
          caseId,
          kind: 'review',
          label: `${pr.repo}#${pr.number} review by ${ev.author}`,
          url: ev.url,
          meta: {
            repo: pr.repo,
            number: pr.number,
            author: ev.author,
            ...(ev.verdict ? { verdict: ev.verdict } : {}),
          },
          source: ev.fromTrimtab ? 'agent' : 'github',
          actionId: null,
          createdAt: ev.occurredAt,
        });
      }
    }
  }

  // 3. Worktree repos & branches from agent runs.
  for (const run of runs) {
    if (!run.workspace || !REPO_NAME.test(run.workspace.repo)) continue;
    add({
      id: `derived:run-repo:${run.workspace.repo}`,
      caseId,
      kind: 'repo',
      label: run.workspace.repo,
      url: githubRepoUrl(run.workspace.repo),
      meta: { repo: run.workspace.repo },
      source: 'run',
      actionId: null,
      createdAt: run.createdAt,
    });
    if (run.workspace.branch) {
      add({
        id: `derived:run-branch:${run.workspace.repo}:${run.workspace.branch}`,
        caseId,
        kind: 'branch',
        label: run.workspace.branch,
        url: githubBranchUrl(run.workspace.repo, run.workspace.branch),
        meta: { repo: run.workspace.repo, branch: run.workspace.branch },
        source: 'run',
        actionId: null,
        createdAt: run.createdAt,
      });
    }
  }

  // 4. Executed actions: commits, pushed branches, and external ticket URLs.
  for (const action of actions) {
    if (action.status !== 'executed') continue;
    const result = action.execution?.result ?? null;
    if (action.type === 'git.push' && typeof action.target.repo === 'string' && typeof action.target.branch === 'string') {
      const repo = action.target.repo;
      const branch = action.target.branch;
      if (REPO_NAME.test(repo)) {
        add({
          id: `derived:push-repo:${repo}`,
          caseId,
          kind: 'repo',
          label: repo,
          url: githubRepoUrl(repo),
          meta: { repo },
          source: 'git.push',
          actionId: action.id,
          createdAt: action.createdAt,
        });
        add({
          id: `derived:push-branch:${repo}:${branch}`,
          caseId,
          kind: 'branch',
          label: branch,
          url: githubBranchUrl(repo, branch),
          meta: { repo, branch },
          source: 'git.push',
          actionId: action.id,
          createdAt: action.createdAt,
        });
      }
    }
    const role = action.type === 'pr.merge' ? 'merge' : action.type === 'pr.merge.undo' ? 'revert' : 'push';
    for (const commit of commitsIn(result)) {
      add({
        id: `derived:commit:${commit.sha}`,
        caseId,
        kind: 'commit',
        label: shortSha(commit.sha),
        url: commit.url ?? (REPO_NAME.test(commit.repo) ? githubCommitUrl(commit.repo, commit.sha) : null),
        meta: {
          repo: commit.repo,
          sha: commit.sha,
          subject: commit.subject,
          role,
        },
        source: action.type,
        actionId: action.id,
        createdAt: commit.committedAt ?? action.execution?.finishedAt ?? action.createdAt,
      });
    }
    // External ticket URLs returned by ticket/clickup/n8n actions.
    const ticketUrl = safeUrl(result?.ticketUrl) ?? (action.type.startsWith('ticket.') || action.type.startsWith('clickup.') ? safeUrl(result?.url) : null);
    if (ticketUrl) {
      const info = externalLinkLabel(ticketUrl, typeof result?.externalRef === 'string' ? result.externalRef : null);
      add({
        id: `derived:action-ticket:${action.id}`,
        caseId,
        kind: 'ticket',
        label: info.label,
        url: ticketUrl,
        meta: { provider: info.provider },
        source: action.type,
        actionId: action.id,
        createdAt: action.execution?.finishedAt ?? action.createdAt,
      });
    }
  }

  return [...byKey.values()];
}
