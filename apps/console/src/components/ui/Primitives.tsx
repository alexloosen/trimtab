import { useState, type ReactNode } from 'react';
import { ChevronIcon } from './Icons.tsx';

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label className={disabled ? 'switch-row disabled' : 'switch-row'}>
      <span className="switch-copy">
        <span className="switch-label">{label}</span>
        {description && <span className="switch-desc">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className="switch-track"
        onClick={() => !disabled && onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </label>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
  icon?: ReactNode;
}

export function Tabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: readonly TabItem<T>[];
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={active === tab.id}
          className={active === tab.id ? 'tab-btn active' : 'tab-btn'}
          onClick={() => onChange(tab.id)}
        >
          {tab.icon}
          <span>{tab.label}</span>
          {tab.count !== undefined && <span className="tab-count">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Disclosure({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={open ? 'disclosure open' : 'disclosure'}>
      <button type="button" className="disclosure-trigger" aria-expanded={open} onClick={() => setOpen((prev) => !prev)}>
        <span>{title}</span>
        <ChevronIcon size={15} className="disclosure-chevron" />
      </button>
      {open && <div className="disclosure-body">{children}</div>}
    </div>
  );
}

export type PillTone = 'connected' | 'simulated' | 'warning' | 'error' | 'info' | 'off';

export function StatusPill({ tone, label }: { tone: PillTone; label: string }) {
  const cls =
    tone === 'connected'
      ? 'badge pill-connected'
      : tone === 'warning'
        ? 'badge pill-warning'
        : tone === 'error'
          ? 'badge pill-error'
          : tone === 'info'
            ? 'badge pill-info'
            : 'badge';
  return (
    <span className={cls}>
      <span className="pill-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
