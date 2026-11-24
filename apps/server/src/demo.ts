import type { JsonObject } from '@trimtab/core';
import { openCase, proposeAction, type Pool } from '@trimtab/db';
import { evaluate, type Policy } from '@trimtab/policy';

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
        payload: { commits: 3 },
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
        target: { repo: 'fitness-app', pr: 17 },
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
  cases: number;
  actions: number;
  queued: number;
}

/** Plays the demo cases through the policy, as the agents would. Adds new cases on every run. */
export async function seedDemo(pool: Pool, policy: Policy): Promise<SeedResult> {
  const result: SeedResult = { cases: 0, actions: 0, queued: 0 };
  for (const demo of DEMO_CASES) {
    const opened = await openCase(pool, { title: demo.title, source: demo.source, openedBy: { type: 'system', id: 'demo-seed' } });
    result.cases += 1;
    for (const action of demo.actions) {
      const input = { ...action, caseId: opened.id };
      const created = await proposeAction(pool, input, evaluate(policy, input));
      result.actions += 1;
      if (created.status === 'queued') result.queued += 1;
    }
  }
  return result;
}
