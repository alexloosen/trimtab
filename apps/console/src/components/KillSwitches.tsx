import type { EngagedSwitch, Switches } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import type { Resource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';
import { PromptDialog } from './ui/Modal.tsx';
import { useToast } from './ui/Toast.tsx';
import { ActorName, Time } from './values.tsx';

function useFlip(switches: Resource<Switches>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flip = async (task: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await task();
      switches.reload();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, flip };
}

/** The buttons in the top bar: pause the pipeline (approvers) and halt everything (admins). */
export function KillSwitchButtons({ switches }: { switches: Resource<Switches> }) {
  const { user } = useSession();
  const toast = useToast();
  const { busy, error, setError, flip } = useFlip(switches);
  const [dialog, setDialog] = useState<'pipeline' | 'halt' | null>(null);
  const state = switches.data;
  if (!state || state.halt) return null;

  return (
    <div className="switch-buttons">
      {can(user, 'approver') && !state.pipeline && (
        <button
          type="button"
          className="button small"
          onClick={() => {
            setError(null);
            setDialog('pipeline');
          }}
        >
          Pause pipeline
        </button>
      )}
      {can(user, 'admin') && (
        <button
          type="button"
          className="button small danger"
          onClick={() => {
            setError(null);
            setDialog('halt');
          }}
        >
          Halt everything
        </button>
      )}

      <PromptDialog
        open={dialog === 'pipeline'}
        title="Pause pipeline"
        description="The pipeline will stop starting new agent runs until resumed. Runs already in progress finish normally."
        label="Reason (recorded in the audit log)"
        placeholder="Investigating unexpected behavior…"
        confirmLabel="Pause pipeline"
        busy={busy}
        error={error}
        onCancel={() => setDialog(null)}
        onSubmit={(reason) => {
          void flip(() => api.pausePipeline(reason)).then((ok) => {
            if (ok) {
              setDialog(null);
              toast.info('Pipeline paused.');
            }
          });
        }}
      />

      <PromptDialog
        open={dialog === 'halt'}
        title="Halt everything"
        description="Every running agent stops immediately, no approved actions execute, and anything the policy would allow waits in the inbox until you resume."
        label="Reason (recorded in the audit log)"
        placeholder="Emergency stop…"
        confirmLabel="Halt everything"
        danger
        busy={busy}
        error={error}
        onCancel={() => setDialog(null)}
        onSubmit={(reason) => {
          void flip(() => api.halt(reason)).then((ok) => {
            if (ok) {
              setDialog(null);
              toast.error('Trimtab is halted.');
            }
          });
        }}
      />
    </div>
  );
}

function Engaged({ engaged }: { engaged: EngagedSwitch }) {
  return (
    <span className="muted">
      {' '}
      By <ActorName actor={engaged.by} /> <Time iso={engaged.at} />: “{engaged.reason}”
    </span>
  );
}

/**
 * What is stopped, on every page, so nobody wonders why nothing happens (ADR 0014). A halt wins
 * over a paused pipeline: it stops that too.
 */
export function KillSwitchBanner({ switches }: { switches: Resource<Switches> }) {
  const { user } = useSession();
  const toast = useToast();
  const { busy, error, flip } = useFlip(switches);
  const state = switches.data;
  if (!state || (!state.halt && !state.pipeline)) return null;
  return (
    <div className={`switch-banner ${state.halt ? 'halted' : 'paused'}`} role="status">
      <p>
        {state.halt ? (
          <>
            <strong>Trimtab is halted.</strong> No agent runs, nothing executes, and what the policy would allow waits in the inbox.
            <Engaged engaged={state.halt} />
          </>
        ) : (
          state.pipeline && (
            <>
              <strong>The pipeline is paused.</strong> It starts no agent runs; runs in progress go on.
              <Engaged engaged={state.pipeline} />
            </>
          )
        )}
      </p>
      {error && (
        <p className="error-text small" role="alert">
          {error}
        </p>
      )}
      {state.halt && can(user, 'admin') && (
        <button
          type="button"
          className="button small"
          disabled={busy}
          onClick={() => void flip(() => api.releaseHalt()).then((ok) => ok && toast.success('Trimtab resumed.'))}
        >
          Resume
        </button>
      )}
      {!state.halt && state.pipeline && can(user, 'approver') && (
        <button
          type="button"
          className="button small"
          disabled={busy}
          onClick={() => void flip(() => api.resumePipeline()).then((ok) => ok && toast.success('Pipeline resumed.'))}
        >
          Resume pipeline
        </button>
      )}
    </div>
  );
}
