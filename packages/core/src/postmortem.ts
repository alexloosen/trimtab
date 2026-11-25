import type { Actor, Incident } from './domain.ts';

/** The sections of a postmortem, in the order they are written and read. */
export const POSTMORTEM_SECTIONS = [
  { key: 'summary', title: 'Summary', hint: 'What happened, in two or three sentences.' },
  { key: 'impact', title: 'Impact', hint: 'Who or what was affected, and how much.' },
  { key: 'timeline', title: 'Timeline', hint: 'Drafted from the audit log; keep what matters.' },
  { key: 'cause', title: 'Cause', hint: 'Why it happened, not only what triggered it.' },
  { key: 'helped', title: 'What helped', hint: 'What stopped it, or made it easy to see.' },
  { key: 'hurt', title: "What didn't help", hint: 'What made it worse, slower or harder to see.' },
  { key: 'followUps', title: 'Follow-ups', hint: 'What changes now; a policy change can be proposed below.' },
] as const;

export type PostmortemSection = (typeof POSTMORTEM_SECTIONS)[number]['key'];

/** What people write about an incident once it is resolved; afterwards it is reviewed. */
export type PostmortemText = Record<PostmortemSection, string>;

export interface Postmortem extends PostmortemText {
  writtenBy: Actor;
  writtenAt: string;
}

/** A postmortem as Markdown, to keep or share outside Trimtab. */
export function postmortemMarkdown(reference: string, incident: Pick<Incident, 'title' | 'createdAt'>, postmortem: Postmortem): string {
  const lines = [
    `# Postmortem ${reference}: ${incident.title}`,
    '',
    `Opened ${incident.createdAt.slice(0, 10)}; written by ${postmortem.writtenBy.id} on ${postmortem.writtenAt.slice(0, 10)}.`,
  ];
  for (const section of POSTMORTEM_SECTIONS) {
    lines.push('', `## ${section.title}`, '', postmortem[section.key].trim() || '—');
  }
  return `${lines.join('\n')}\n`;
}
