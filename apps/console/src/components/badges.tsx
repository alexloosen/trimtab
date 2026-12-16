import type { ActionStatus, AgentStatus, IncidentStatus, RiskTier } from '@trimtab/core';
import { SpinnerIcon } from './CaseSignals.tsx';

const TIER_LABELS: Record<RiskTier, string> = {
  T0: 'Read',
  T1: 'Internal',
  T2: 'External',
  T3: 'Critical',
};

export function TierBadge({ tier }: { tier: RiskTier | null }) {
  if (!tier) return <span className="badge">unrated</span>;
  return (
    <span className={`badge tier tier-${tier.toLowerCase()}`} title={`${tier}: ${TIER_LABELS[tier]}`}>
      {tier} · {TIER_LABELS[tier]}
    </span>
  );
}

export function StatusBadge({ status }: { status: ActionStatus }) {
  return (
    <span className={`badge status status-${status}`}>
      {status === 'executing' && <SpinnerIcon size={12} />}
      {status}
    </span>
  );
}

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  return <span className={`badge status agent-${status}`}>{status}</span>;
}

const INCIDENT_CLASSES: Record<IncidentStatus, string> = {
  open: 'status-failed',
  contained: 'status-queued',
  resolved: 'status-executed',
  reviewed: 'status-approved',
};

export function IncidentStatusBadge({ status }: { status: IncidentStatus }) {
  return <span className={`badge status ${INCIDENT_CLASSES[status]}`}>{status}</span>;
}
