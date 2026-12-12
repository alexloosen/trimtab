import type { PolicyValidationResult, PolicyVersionWithSource } from '@trimtab/core';
import { applyPolicyDraft, parsePolicyDraft, validatePolicyDraft, type PolicyDraft } from '@trimtab/policy/codec';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { useResource } from './resource.ts';

interface Edit {
  text: string;
  draft: PolicyDraft | null;
  anchor: string;
}

async function currentVersion() {
  const [newest] = await api.policyVersions();
  if (!newest) throw new Error('No policy is active yet.');
  return api.policyVersion(newest.seq);
}

function useLeaveWarning(dirty: boolean) {
  const finished = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      if (!finished.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    // popstate precedes hashchange. Restore the original location before React reads the new route.
    const original = window.location.href;
    function navigate(event: PopStateEvent) {
      if (finished.current || window.confirm('Discard the unsaved policy draft?')) return;
      event.stopImmediatePropagation();
      window.history.pushState(null, '', original);
    }
    window.addEventListener('beforeunload', warn);
    window.addEventListener('popstate', navigate, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('popstate', navigate, true);
    };
  }, [dirty]);
  return () => { finished.current = true; };
}

/** The authenticated tenant owns this in-memory draft. No source or reason goes into browser storage. */
export function usePolicyDraft(activeVersion: string, restoreSeq?: number) {
  const initial = useResource('policy-base', async () => {
    const base = await currentVersion();
    if (activeVersion !== base.version) throw new Error('The active policy changed. Refresh and compare again.');
    if (restoreSeq && restoreSeq >= base.seq) throw new Error('Choose an earlier version from version history.');
    const historical = restoreSeq ? await api.policyVersion(restoreSeq) : null;
    return { base, historical };
  });
  const [compared, setCompared] = useState<PolicyVersionWithSource>();
  const [newer, setNewer] = useState<PolicyVersionWithSource>();
  const [edit, setEdit] = useState<Edit>();
  const [summary, setSummary] = useState(restoreSeq ? `Rollback to version ${restoreSeq}` : '');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ text: string; result?: PolicyValidationResult; error?: string }>();
  const base = compared ?? initial.data?.base;
  const start = initial.data?.historical?.source ?? base?.source ?? '';
  const text = edit?.text ?? start;
  const hasChanges = !!base && text !== base.source;
  const finish = useLeaveWarning(!!edit && hasChanges || summary !== (restoreSeq ? `Rollback to version ${restoreSeq}` : ''));
  const parsedDraft = useMemo(() => {
    if (edit) return edit.draft;
    return start ? parsePolicyDraft(start) : null;
  }, [edit, start]);
  const localValidation = useMemo(() => text ? validatePolicyDraft(text) : null, [text]);
  const validation = checked?.text === text ? checked : null;
  const serverValidation = validation?.result;
  const validationError = localValidation?.error ?? validation?.error ?? serverValidation?.error;
  const isValid = localValidation?.valid === true && serverValidation?.valid === true && !newer;

  useEffect(() => {
    if (!text || !localValidation?.valid) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.validatePolicy(text).then(
        result => { if (!cancelled) setChecked({ text, result }); },
        error => { if (!cancelled) setChecked({ text, error: String(error) }); },
      );
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text, localValidation]);

  function applyDraft(update: (current: PolicyDraft) => PolicyDraft) {
    if (!parsedDraft || restoreSeq) return;
    const draft = update(parsedDraft);
    const anchor = edit?.anchor ?? start;
    const next = applyPolicyDraft(anchor, draft);
    // Keep the last parseable source while a form field is temporarily empty.
    setEdit({ draft, text: next, anchor: validatePolicyDraft(next).valid ? next : anchor });
    setSubmitError(null);
  }

  function handleRawYamlChange(next: string) {
    if (restoreSeq) return;
    try {
      setEdit({ draft: parsePolicyDraft(next), text: next, anchor: next });
    } catch {
      // The local validator shows the exact error. Disable structured editing until repaired.
      setEdit({ draft: null, text: next, anchor: edit?.anchor ?? start });
    }
    setSubmitError(null);
  }

  async function failed(error: unknown) {
    setSubmitError(error instanceof Error ? error.message : String(error));
    if (error instanceof ApiError && error.status === 409) {
      try {
        const active = await currentVersion();
        if (active.seq !== base?.seq) setNewer(active);
      } catch (refreshError) {
        setSubmitError(`Could not compare the changed policy. ${String(refreshError)}`);
      }
    }
  }

  function acceptComparison() {
    setCompared(newer);
    setNewer(undefined);
    setSubmitError(null);
  }

  function resetEdits() {
    setEdit(undefined);
    setSubmitError(null);
  }

  return {
    error: initial.error, base, newer, acceptComparison, text, summary, setSummary, parsedDraft,
    hasChanges, isValid, localValidation, serverValidation, validationError,
    applyDraft, handleRawYamlChange, resetEdits, submitError, failed, setSubmitError, finish,
  };
}
