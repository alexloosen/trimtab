import { Component, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches errors thrown while rendering a page, so one broken page shows its error inside the
 * shell instead of React unmounting the whole console and leaving a blank screen. React logs the
 * error with its component stack to the browser console. Give it a new
 * `key` per route, so navigating away from a broken page renders the next one afresh.
 */
export class PageErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-note" role="alert">
        <p>This page could not be shown: {error.message}</p>
        <p className="small">
          The other pages still work, and the browser console has the details. If the console was updated while the API kept running, restart the
          API and apply migrations (<code>npm run db:migrate</code>).
        </p>
      </div>
    );
  }
}
