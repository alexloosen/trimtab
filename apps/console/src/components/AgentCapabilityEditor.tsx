import type { PolicyActionTypeInfo } from '@trimtab/core';
import type { AgentGrant, Capability } from '@trimtab/policy';
import { matchesActionType, TYPE_PATTERN } from '@trimtab/policy/codec';
import { useState } from 'react';
import { PlusIcon, SearchIcon, TrashIcon, XIcon } from './ui/Icons.tsx';

const DOMAIN_ORDER = [
  'Plan',
  'Git & PR',
  'GitHub Issues',
  'Tickets',
  'Mail',
  'Deploy',
  'n8n / Custom',
  'CRM & Payments',
  'Governance & Undo',
  'Other',
] as const;

function domainOf(spec: PolicyActionTypeInfo): string {
  if (spec.isUndo || spec.type === 'policy.change') return 'Governance & Undo';
  if (spec.connectorId === 'n8n') return 'n8n / Custom';
  const prefix = spec.type.split('.')[0];
  switch (prefix) {
    case 'plan':
      return 'Plan';
    case 'git':
    case 'pr':
      return 'Git & PR';
    case 'issue':
      return 'GitHub Issues';
    case 'ticket':
      return 'Tickets';
    case 'mail':
      return 'Mail';
    case 'deploy':
      return 'Deploy';
    case 'crm':
    case 'payment':
      return 'CRM & Payments';
    default:
      return 'Other';
  }
}

function TargetConstraintsEditor({
  target,
  availableFields,
  disabled,
  onChange,
}: {
  target: Record<string, string>;
  availableFields: readonly string[];
  disabled?: boolean;
  onChange: (nextTarget: Record<string, string>) => void;
}) {
  const entries = Object.entries(target);
  const [adding, setAdding] = useState(false);
  const unusedFields = availableFields.filter((f) => !(f in target));
  const [field, setField] = useState(unusedFields[0] ?? availableFields[0] ?? '');
  const [pattern, setPattern] = useState('');

  function commitAdd() {
    const cleanField = field.trim();
    const cleanPattern = pattern.trim();
    if (!cleanField || !cleanPattern) return;
    onChange({ ...target, [cleanField]: cleanPattern });
    setPattern('');
    setAdding(false);
  }

  return (
    <div className="cap-constraints">
      {entries.map(([key, value]) => (
        <span key={key} className="cap-constraint-chip">
          <code className="cap-constraint-key">{key}:</code>
          <input
            aria-label={`Target pattern for ${key}`}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange({ ...target, [key]: e.target.value })}
            placeholder="pattern e.g. agent/*"
            className="cap-constraint-input"
          />
          {!disabled && (
            <button
              type="button"
              className="icon-btn cap-constraint-remove"
              aria-label={`Remove ${key} constraint`}
              onClick={() => {
                const rest = { ...target };
                delete rest[key];
                onChange(rest);
              }}
            >
              <XIcon size={12} />
            </button>
          )}
        </span>
      ))}

      {!disabled &&
        (adding ? (
          <span className="cap-constraint-adder">
            {availableFields.length > 0 ? (
              <select value={field} onChange={(e) => setField(e.target.value)} aria-label="Target field">
                {availableFields.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {candidate}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={field}
                onChange={(e) => setField(e.target.value)}
                placeholder="field"
                className="mono"
                style={{ width: 96 }}
                aria-label="Target field name"
              />
            )}
            <input
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder={field === 'branch' || field === 'head' ? 'agent/*' : '*'}
              className="mono"
              style={{ width: 120 }}
              aria-label="Target value pattern"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitAdd();
                } else if (e.key === 'Escape') {
                  setAdding(false);
                }
              }}
            />
            <button type="button" className="button small" disabled={!field.trim() || !pattern.trim()} onClick={commitAdd}>
              Add
            </button>
            <button type="button" className="button small ghost" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="button small ghost"
            onClick={() => {
              setField(unusedFields[0] ?? availableFields[0] ?? '');
              setPattern('');
              setAdding(true);
            }}
          >
            <PlusIcon size={12} /> Scope target
          </button>
        ))}
    </div>
  );
}

export interface AgentCapabilityEditorProps {
  agentId: string;
  grant: AgentGrant;
  actionTypes: readonly PolicyActionTypeInfo[];
  disabled?: boolean;
  onChange: (nextGrant: AgentGrant) => void;
}

/** Searchable, domain-grouped capability checklist with inline target-constraint chips for one agent. */
export function AgentCapabilityEditor({ agentId, grant, actionTypes, disabled, onChange }: AgentCapabilityEditorProps) {
  const [query, setQuery] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [customPattern, setCustomPattern] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  const knownSet = new Set(actionTypes.map((spec) => spec.type));
  const wildcardOrCustom = grant.may
    .map((cap, index) => ({ cap, index }))
    .filter(({ cap }) => cap.match.includes('*') || !knownSet.has(cap.match));

  const normalized = query.trim().toLowerCase();
  const visibleTypes = actionTypes.filter((spec) => {
    if (!showSystem && (spec.isUndo || spec.type === 'policy.change')) return false;
    if (!normalized) return true;
    return (
      spec.type.toLowerCase().includes(normalized) ||
      spec.description.toLowerCase().includes(normalized) ||
      domainOf(spec).toLowerCase().includes(normalized)
    );
  });

  const grouped = DOMAIN_ORDER.map((domain) => ({
    domain,
    items: visibleTypes.filter((spec) => domainOf(spec) === domain),
  })).filter((group) => group.items.length > 0);

  function toggleExact(type: string, checked: boolean) {
    if (checked) {
      onChange({ may: [...grant.may, { match: type, target: {} }] });
    } else {
      onChange({ may: grant.may.filter((cap) => cap.match !== type) });
    }
  }

  function updateCapabilityAt(index: number, next: Capability) {
    onChange({ may: grant.may.map((cap, i) => (i === index ? next : cap)) });
  }

  function removeCapabilityAt(index: number) {
    onChange({ may: grant.may.filter((_, i) => i !== index) });
  }

  function addWildcard() {
    const cleaned = customPattern.trim();
    if (!cleaned) return;
    if (!TYPE_PATTERN.test(cleaned)) {
      setCustomError('Use lowercase segments and * / ** wildcards, e.g. mail.* or ticket.*');
      return;
    }
    setCustomError(null);
    onChange({ may: [...grant.may, { match: cleaned, target: {} }] });
    setCustomPattern('');
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <div className="search-box" style={{ flex: '1 1 220px' }}>
          <SearchIcon size={15} />
          <input
            type="search"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter action types for ${agentId}…`}
            aria-label={`Filter action types for ${agentId}`}
          />
        </div>
        <label className="check small">
          <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
          <span>Show undo &amp; governance types</span>
        </label>
      </div>

      {grouped.length === 0 ? (
        <p className="hint">No action types match "{query}".</p>
      ) : (
        <div className="cap-groups">
          {grouped.map((group) => (
            <div key={group.domain} className="cap-group">
              <div className="cap-group-head">
                <span className="cap-group-title">{group.domain}</span>
                <span className="muted small">{group.items.length}</span>
              </div>
              <div className="cap-group-items">
                {group.items.map((spec) => {
                  const exactMatches = grant.may
                    .map((cap, index) => ({ cap, index }))
                    .filter(({ cap }) => cap.match === spec.type);
                  const wildcardMatch = grant.may.find((cap) => cap.match !== spec.type && matchesActionType(cap.match, spec.type));
                  const granted = exactMatches.length > 0;

                  return (
                    <div key={spec.type} className={granted || wildcardMatch ? 'cap-item granted' : 'cap-item'}>
                      <label className="cap-item-check">
                        <input
                          type="checkbox"
                          checked={granted}
                          disabled={disabled}
                          onChange={(e) => toggleExact(spec.type, e.target.checked)}
                        />
                        <span className="cap-item-main">
                          <span className="row" style={{ gap: 6 }}>
                            <code>{spec.type}</code>
                            {spec.readOnly && <span className="badge">read-only</span>}
                            {spec.connectorId === 'n8n' && <span className="badge pill-info">n8n</span>}
                            {wildcardMatch && <span className="badge">via {wildcardMatch.match}</span>}
                          </span>
                          <span className="muted small">{spec.description}</span>
                        </span>
                      </label>

                      {exactMatches.map(({ cap, index }) => (
                        <div key={index} className="cap-item-scopes">
                          <TargetConstraintsEditor
                            target={cap.target}
                            availableFields={spec.targetFields}
                            disabled={disabled}
                            onChange={(nextTarget) => updateCapabilityAt(index, { ...cap, target: nextTarget })}
                          />
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card card-pad stack-sm">
        <div>
          <h4>Wildcard &amp; custom patterns</h4>
          <p className="muted small">Match multiple action types with <code>*</code> (one segment) or <code>**</code> (any depth), e.g. <code>mail.*</code>.</p>
        </div>
        {wildcardOrCustom.length > 0 && (
          <div className="stack-sm">
            {wildcardOrCustom.map(({ cap, index }) => (
              <div key={`${cap.match}-${index}`} className="cap-wildcard-row">
                <div className="row" style={{ gap: 8 }}>
                  <code>{cap.match}</code>
                  <TargetConstraintsEditor
                    target={cap.target}
                    availableFields={[]}
                    disabled={disabled}
                    onChange={(nextTarget) => updateCapabilityAt(index, { ...cap, target: nextTarget })}
                  />
                </div>
                {!disabled && (
                  <button
                    type="button"
                    className="button small ghost"
                    aria-label={`Remove ${cap.match}`}
                    onClick={() => removeCapabilityAt(index)}
                  >
                    <TrashIcon size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {!disabled && (
          <div className="row">
            <input
              value={customPattern}
              onChange={(e) => {
                setCustomPattern(e.target.value);
                if (customError) setCustomError(null);
              }}
              placeholder="e.g. mail.* or **.read"
              className="mono"
              style={{ flex: '1 1 200px', maxWidth: 280 }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addWildcard();
                }
              }}
            />
            <button type="button" className="button small" disabled={!customPattern.trim()} onClick={addWildcard}>
              <PlusIcon size={13} /> Add pattern
            </button>
          </div>
        )}
        {customError && <p className="error-text small">{customError}</p>}
      </div>
    </div>
  );
}
