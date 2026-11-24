import type { Actor, JsonValue } from '@trimtab/core';

/** Small renderers for values that appear everywhere: actors, times, hashes, JSON. */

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
