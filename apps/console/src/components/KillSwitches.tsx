import type { EngagedSwitch, Switches } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import type { Resource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';
import { ActorName, Time } from './values.tsx';

/** Asks for the reason a kill switch needs; null if the person cancels or gives none. */
function askReason(question: string): string | null {
  const reason = window.prompt(question)?.trim();
  return reason ? reason : null;
}

function useFlip(switches: Resource<Switches>) {
  const [error, setError] = useState<string | null>(null);
  const flip = async (task: () => Promise<unknown>) => {
    setError(null);
    try {
      await task();
      switches.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return { error, flip };
}

/** The buttons in the top bar: pause the pipeline (approvers) and halt everything (admins). */
export function KillSwitchButtons({ switches }: { switches: Resource<Switches> }) {
  const { user } = useSession();
  const { error, flip } = useFlip(switches);
  const state = switches.data;
  if (!state || state.halt) return null;
  return (
    <div className="switch-buttons">
      {error && (
        <span className="error-text small" role="alert">
          {error}
        </span>
      )}
      {can(user, 'approver') && !state.pipeline && (
        <button
          type="button"
          className="button small"
          onClick={() => {
            const reason = askReason('Pause the pipeline: it starts no agent runs until it is resumed. Why?');
            if (reason) void flip(() => api.pausePipeline(reason));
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
            const reason = askReason('Halt everything: every agent run stops, and nothing starts or executes until you resume. Why?');
            if (reason) void flip(() => api.halt(reason));
          }}
        >
          Halt everything
        </button>
      )}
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
  const { error, flip } = useFlip(switches);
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
        <button type="button" className="button small" onClick={() => void flip(() => api.releaseHalt())}>
          Resume
        </button>
      )}
      {!state.halt && state.pipeline && can(user, 'approver') && (
        <button type="button" className="button small" onClick={() => void flip(() => api.resumePipeline())}>
          Resume pipeline
        </button>
      )}
    </div>
  );
}
