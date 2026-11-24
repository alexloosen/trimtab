import type { ActionStatus, Actor, JsonValue, RiskTier } from '@trimtab/core';
import type { ReactNode } from 'react';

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
  return <span className={`badge status status-${status}`}>{status}</span>;
}

export function ActorName({ actor }: { actor: Actor }) {
  return (
    <span className={`actor actor-${actor.type}`} title={`${actor.type}: ${actor.id}`}>
      {actor.id}
    </span>
  );
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const absolute = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' });

export function formatRelative(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return Math.abs(seconds) < 10 ? 'just now' : relative.format(seconds, 'second');
}

export function Time({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={absolute.format(new Date(iso))}>
      {formatRelative(iso)}
    </time>
  );
}

export function Hash({ value, length = 10 }: { value: string; length?: number }) {
  return (
    <code className="hash" title={value}>
      {value.slice(0, length)}
    </code>
  );
}

export function Json({ value }: { value: JsonValue }) {
  return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

export function ErrorNote({ error }: { error: Error }) {
  return (
    <div className="error-note" role="alert">
      {error.message}
    </div>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="page-header">
      <h1>{title}</h1>
      {children && <div className="page-header-aside">{children}</div>}
    </header>
  );
}
