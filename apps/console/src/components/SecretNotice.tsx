import { useState } from 'react';

/** Shows a token or password that the server returns exactly once, with a copy button. */
export function SecretNotice({ title, secret, onDone }: { title: string; secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="secret-notice" role="status">
      <p className="secret-title">{title}</p>
      <p className="muted small">Shown only this once. Copy it now and hand it over securely; it cannot be displayed again.</p>
      <code className="secret-value">{secret}</code>
      <div className="row">
        <button type="button" className="button primary" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="button" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
