import type { Action } from '@trimtab/core';
import { PolicyEditor } from './PolicyEditor.tsx';

/**
 * Policy change form used by incident follow-ups (ADR 0019): wraps the full structured PolicyEditor
 * and submits changes through the provided T3 `propose` handler.
 */
export function ProposeChangeForm({
  onCancel,
  propose,
}: {
  onCancel: () => void;
  propose: (source: string, summary: string) => Promise<Action>;
}) {
  return <PolicyEditor initialTab="rules" allowDirectActivate={false} propose={propose} onCancel={onCancel} />;
}
