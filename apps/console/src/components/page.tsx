import type { ReactNode } from 'react';

/** Page-level building blocks: header, empty state, error message. */

export function PageHeader({
  title,
  beforeTitle,
  subtitle,
  actions,
  children,
}: {
  title: string;
  beforeTitle?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-main">
        {beforeTitle}
        <h1>{title}</h1>
        {subtitle && <div className="page-header-subtitle">{subtitle}</div>}
        {children && <div className="page-header-subtitle">{children}</div>}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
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
