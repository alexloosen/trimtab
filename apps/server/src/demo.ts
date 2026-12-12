import { NotFoundError, type Actor, type JsonObject } from '@trimtab/core';
import type { Services } from './services/index.ts';

const SEED: Actor = { type: 'system', id: 'demo-seed' };

/** One agent per role of the reference pipeline (see docs/concepts.md and agents/roles). */
export const DEMO_AGENTS: Record<string, string> = {
  intake: 'Reads customer mail and turns requests into tickets.',
  clarifier: 'Asks the customer until a requirement is testable.',
  planner: 'Writes the specification with acceptance criteria.',
  implementer: 'Implements a ticket on its own branch.',
  reviewer: 'Reviews pull requests independently of the implementer.',
  release: 'Merges and deploys once checks and reviews pass.',
};

interface DemoAction {
  agentId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject;
}

interface DemoCase {
  title: string;
  source: string;
  actions: DemoAction[];
}

/** Three customer requests at different stages of the reference pipeline (see docs/concepts.md). */
const DEMO_CASES: DemoCase[] = [
  {
    title: 'Export workouts as CSV',
    source: 'mail',
    actions: [
      {
        agentId: 'intake',
        type: 'mail.read',
        target: { mailbox: 'support', messageId: '<demo-1001@example.com>' },
        payload: {},
        reason: 'New customer email in the support mailbox.',
      },
      {
        agentId: 'intake',
        type: 'ticket.create',
        target: { board: 'fitness-app' },
        payload: { title: 'Export workouts as CSV', labels: ['feature-request'] },
        reason: 'The email asks for a feature; structuring it as a ticket.',
        compensation: { type: 'ticket.close', reason: 'Created by mistake' },
      },
      {
        agentId: 'clarifier',
        type: 'mail.send',
        target: { to: 'customer@example.com', inReplyTo: '<demo-1001@example.com>' },
        payload: {
          subject: 'Re: Export my workouts',
          body: 'Thanks for your request! Which period should the export cover, and do you need sets and reps or only totals per workout?',
        },
        reason: 'The request does not say which data or which period the export should contain, so it is not testable yet.',
      },
    ],
  },
  {
    title: 'Dark mode for the app',
    source: 'mail',
    actions: [
      {
        agentId: 'planner',
        type: 'ticket.comment',
        target: { board: 'fitness-app', ticket: 'FIT-42' },
        payload: { body: 'Spec: dark theme following the system setting. Acceptance: all screens readable at WCAG AA contrast.' },
        reason: 'Requirement clarified with the customer; recording the spec with acceptance criteria.',
      },
      {
        agentId: 'implementer',
        type: 'git.push',
        target: { repo: 'fitness-app', branch: 'agent/fit-42-dark-mode' },
        payload: { commit: '3f9d1c2a7b8e4f6051d2c3b4a5968778899aabbc' },
        reason: 'Implementation of FIT-42 on the agent branch.',
        compensation: { type: 'git.branch.delete', branch: 'agent/fit-42-dark-mode' },
      },
      {
        agentId: 'implementer',
        type: 'pr.open',
        target: { repo: 'fitness-app', base: 'main', head: 'agent/fit-42-dark-mode' },
        payload: { title: 'Dark mode (FIT-42)', draft: true },
        reason: 'Opening a draft PR for review.',
        compensation: { type: 'pr.close' },
      },
      {
        agentId: 'release',
        type: 'pr.merge',
        target: { repo: 'fitness-app', pr: 17, base: 'main', headSha: 'a'.repeat(40) },
        payload: { method: 'squash' },
        reason: 'Checks are green and the independent review found no blocking issues.',
      },
      {
        agentId: 'release',
        type: 'deploy.production',
        target: { app: 'fitness-app', environment: 'production' },
        payload: { version: '1.8.0' },
        reason: 'The customer accepted the change on staging.',
      },
    ],
  },
  {
    title: 'Premium plan for my gym',
    source: 'mail',
    actions: [
      {
        agentId: 'intake',
        type: 'payment.card.charge',
        target: { provider: 'stripe' },
        payload: { amountEur: 49 },
        reason: 'The customer asked to upgrade to the premium plan.',
      },
      {
        agentId: 'intake',
        type: 'crm.contact.update',
        target: { contact: 'customer@example.com' },
        payload: { plan: 'premium' },
        reason: 'Recording the requested plan.',
      },
    ],
  },
];

export interface SeedResult {
  /** Agents registered by this run; their tokens are discarded (rotate one to use it). */
  agents: number;
  cases: number;
  actions: number;
  queued: number;
}

/**
 * Registers the demo agents if they don't exist yet, then plays the demo cases through the policy,
 * as the agents would. Adds new cases on every run.
 */
export async function seedDemo({ agents, cases, actions }: Pick<Services, 'agents' | 'cases' | 'actions'>): Promise<SeedResult> {
  const result: SeedResult = { agents: 0, cases: 0, actions: 0, queued: 0 };
  for (const [id, description] of Object.entries(DEMO_AGENTS)) {
    try {
      await agents.get(id);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      await agents.register(id, description, SEED);
      result.agents += 1;
    }
  }
  for (const demo of DEMO_CASES) {
    const { case: opened } = await cases.open({ title: demo.title, source: demo.source, openedBy: SEED });
    result.cases += 1;
    for (const action of demo.actions) {
      const created = await actions.propose({ ...action, caseId: opened.id });
      result.actions += 1;
      if (created.status === 'queued') result.queued += 1;
    }
  }
  return result;
}
