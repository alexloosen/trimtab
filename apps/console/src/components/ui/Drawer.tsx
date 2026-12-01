import { useEffect, type ReactNode } from 'react';
import { XIcon } from './Icons.tsx';

export interface DrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  narrow?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}

/** Right-side slide-over drawer for editing integrations, workflows, roles, and forms in context. */
export function Drawer({ open, title, subtitle, narrow, onClose, footer, children }: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="overlay-backdrop drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={narrow ? 'drawer-panel narrow' : 'drawer-panel'}>
        <header className="drawer-head">
          <div>
            <h2 className="drawer-title">{title}</h2>
            {subtitle && <p className="drawer-subtitle">{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </div>
    </div>
  );
}
