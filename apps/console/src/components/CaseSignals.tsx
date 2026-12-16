import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Case, CaseStatus } from '@trimtab/core';
import { caseProgress, contactLost, hasPause, runningSteps, staleObservation, ticketMismatch, type Activity } from '../lib/case-progress.ts';
import { useOnline } from '../lib/resource.ts';
import { Time } from './values.tsx';
import '../styles/case-signals.css';

const motionKey = 'trimtab.activityMotion';
const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
function subscribe(listener: () => void) {
  preference.addEventListener('change', listener);
  return () => preference.removeEventListener('change', listener);
}
function storedChoice() {
  try {
    return localStorage.getItem(motionKey);
  } catch {
    // Browsers that disable storage still support a choice for the current page.
    return null;
  }
}

function applyActivityMotion(choice: string | null = storedChoice()) {
  const playing = choice ? choice === 'play' : !preference.matches;
  document.documentElement.dataset.activityMotion = playing ? 'play' : 'pause';
}

// Ensure animations initialize even on routes that do not render <MotionPreference />.
applyActivityMotion();
preference.addEventListener('change', () => applyActivityMotion());

export function MotionPreference() {
  const reduced = useSyncExternalStore(subscribe, () => preference.matches);
  const [choice, setChoice] = useState(storedChoice);
  const playing = choice ? choice === 'play' : !reduced;
  const label = playing ? 'Pause activity animations' : 'Play activity animations';
  useEffect(() => {
    document.documentElement.dataset.activityMotion = playing ? 'play' : 'pause';
  }, [playing]);
  return <button type="button" className="button small ghost" aria-label={label} title={label} onClick={() => {
    const next = playing ? 'pause' : 'play';
    setChoice(next);
    try {
      localStorage.setItem(motionKey, next);
    } catch {
      // Retain the in-memory preference.
    }
  }}>
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path d={playing ? 'M3 2h3v12H3zm7 0h3v12h-3z' : 'M3 2v12l11-6z'} />
    </svg>
    Motion
  </button>;
}

const shapes = {
  open: <circle cx="12" cy="12" r="9" />,
  closed: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
  wait: <><circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" /></>,
  revise: <path d="M9 5 3 11l6 6M4 11h10a7 7 0 0 1 7 7v2" />,
  pause: <path d="M8 5v14m8-14v14" strokeWidth="4" />,
  failed: <path d="M12 3 2 21h20L12 3zm0 6v5m0 3v.2" />,
  lost: <path d="m14 6 2-2a3 3 0 0 1 5 5l-3 3M6 12 3 15a4 4 0 0 0 6 6l3-3M8 3v4M3 8h4m10 8h4m-5 1v4" />,
};
type Step = ReturnType<typeof runningSteps>[number] | null;

function SymbolIcon({ name }: { name: keyof typeof shapes }) {
  return <svg aria-hidden="true"
    width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">{shapes[name]}</svg>;
}

/** Smooth circular turning spinner used across every actively running indicator. */
export function SpinnerIcon({ size = 15, className = 'spinner-motion' }: { size?: number; className?: string }) {
  return (
    <svg
      className={`${className} step-spinner`}
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9" opacity="0.24" />
      <path d="M12 3a9 9 0 0 1 7.79 13.5" />
    </svg>
  );
}

export function StepIcon({ step, size = 15 }: { step: Step; size?: number }) {
  return step && <SpinnerIcon size={size} className="step-motion" />;
}

export function CaseStatusLabel({ status }: { status: CaseStatus }) {
  return <span className={'case-state ' + status}><SymbolIcon name={status} />{status === 'closed' ? 'Closed' : 'Open'}</span>;
}

export function CaseSignals({ item, stale }: { item: Activity; stale: boolean }) {
  const online = useOnline();
  const outdated = stale || !online;
  const external = (item.externalRuns ?? []).filter(run => !run.superseded);
  const runs = [...(item.latestRun ? [item.latestRun] : []), ...external];
  const steps = runningSteps(item, outdated);
  const lost = item.latestRun?.runnerState === 'unconfirmed' || external.some(run => contactLost(run)) ||
    (item.status === 'open' && item.ticketClose?.status === 'executing' && !steps.length) || item.ticketClose?.uncertain;
  const failed = item.failedCount || item.attention?.failedChecks || item.delivery?.events.at(-1)?.stage === 'failed' ||
    caseProgress(item).external.some(run => run.status === 'failed') || item.latestRun?.status === 'failed';
  const changes = item.changesRequested || item.decisionHolds?.some(hold => hold.kind === 'changes_requested');
  const reviewing = steps.some(step => step.label === 'Reviewing');
  const reviewStalled = item.decisionHolds?.some(hold => hold.kind === 'review' && hold.stalled);
  const awaitingReview = item.decisionHolds?.some(hold => hold.kind === 'review');
  const waiting = runs.some(run => run.status === 'waiting' || run.status === 'queued');
  const waitLabel = item.queuedCount ? 'Waiting for decision'
    : reviewStalled ? null
    : awaitingReview ? reviewing ? null : 'Awaiting review'
    : item.decisionHolds?.length ? 'On hold'
    : waiting ? 'Waiting' : null;
  return <span className="case-signals" aria-live="polite">
    <CaseStatusLabel status={item.status} />
    {steps.length > 1 && <span className="small">{steps.length} running</span>}
    {steps.map(step => <span key={step.id} className="case-state working">
      <StepIcon step={step} />{step.workflow && 'Workflow · '}<span>{step.label}</span>
    </span>)}
    {outdated ? <span className="case-state pending"><SymbolIcon name="lost" />Last known</span> : <>
      {lost && <span className="case-state pending"><SymbolIcon name="lost" />Unconfirmed</span>}
      {item.status === 'open' && item.unconfirmedCallback && <span className="case-state problem"><SymbolIcon name="failed" />Handoff failed</span>}
      {item.status === 'open' && (reviewStalled
        ? <span className="case-state problem"><SymbolIcon name="failed" />Review stalled</span>
        : changes
        ? <span className="case-state pending"><SymbolIcon name="revise" />Changes requested</span>
        : waitLabel && <span className="case-state pending"><SymbolIcon name="wait" />{waitLabel}</span>)}
      {hasPause(item) && <span className="case-state pending"><SymbolIcon name="pause" />Starts paused</span>}
      {!!failed && item.status === 'open' && <span className="case-state problem"><SymbolIcon name="failed" />Failed</span>}
    </>}
  </span>;
}

export function TicketStatus({ item }: { item: Case & Pick<Activity, 'ticketClose'> }) {
  if (!item.externalRef?.startsWith('clickup:')) return null;
  const ticket = item.ticket;
  return <span className="ticket-observation small">
    {ticket ? <>ClickUp · {ticket.status} · {staleObservation(ticket.confirmedAt) ? 'Last known' : 'Last checked'} <Time iso={ticket.confirmedAt} /></>
      : 'ClickUp · Status unknown'}
    {item.ticketClose?.uncertain && <strong> · Closure unconfirmed</strong>}
    {ticketMismatch(item) && <strong> · Status mismatch</strong>}
    {item.ticketIssue && <strong> · {item.ticketIssue}</strong>}
  </span>;
}
