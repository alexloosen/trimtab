import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { XIcon } from './Icons.tsx';

export interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}

/** Accessible centered modal dialog replacing browser-native confirm/prompt popups. */
export function Modal({ open, title, subtitle, wide, onClose, footer, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    // React can detach the dialog before close() restores the trigger.
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="overlay-backdrop"
      aria-label={title}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={wide ? 'modal-panel wide' : 'modal-panel'}>
        <header className="modal-head">
          <div>
            <h2 className="modal-title">{title}</h2>
            {subtitle && <p className="modal-subtitle">{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={busy ? () => undefined : onCancel}
      footer={
        <>
          <button type="button" className="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={danger ? 'button danger-solid' : 'button primary'} onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </>
      }
    >
      <p className="muted">{message}</p>
    </Modal>
  );
}

function PromptDialogBody({
  description,
  label,
  placeholder,
  confirmLabel,
  danger,
  required,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  description: string;
  label: string;
  placeholder: string;
  confirmLabel: string;
  danger: boolean;
  required: boolean;
  busy: boolean;
  error?: string | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (required && !trimmed) return;
    onSubmit(trimmed);
  }

  return (
    <form className="stack" onSubmit={handleSubmit}>
      <p className="muted">{description}</p>
      <label className="field">
        <span>{label}</span>
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} autoFocus required={required} disabled={busy} />
      </label>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className={danger ? 'button danger-solid' : 'button primary'} disabled={busy || (required && !value.trim())}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </form>
  );
}

export function PromptDialog({
  open,
  title,
  description,
  label = 'Reason',
  placeholder = 'Explain why…',
  confirmLabel = 'Confirm',
  danger = false,
  required = true,
  busy = false,
  error,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  label?: string;
  placeholder?: string;
  confirmLabel?: string;
  danger?: boolean;
  required?: boolean;
  busy?: boolean;
  error?: string | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  return (
    <Modal open={open} title={title} onClose={busy ? () => undefined : onCancel}>
      {open && (
        <PromptDialogBody
          description={description}
          label={label}
          placeholder={placeholder}
          confirmLabel={confirmLabel}
          danger={danger}
          required={required}
          busy={busy}
          error={error}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      )}
    </Modal>
  );
}
