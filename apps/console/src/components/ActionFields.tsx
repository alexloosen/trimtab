import type { JsonObject, JsonValue } from '@trimtab/core';
import { useState } from 'react';

const fieldNames: Record<string, string> = {
  repo: 'Repository', pr: 'Pull request', taskUrl: 'Ticket URL', taskId: 'Ticket ID',
  taskName: 'Ticket', headSha: 'Commit', creatorId: 'Creator ID', url: 'Link',
  draft: 'Draft', assign: 'Assign for follow-up', kind: 'Type',
};

function fieldName(key: string) {
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
  return Object.hasOwn(fieldNames, key) ? fieldNames[key] : words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/** Keeps verbose worker prose readable by showing a preview first and expanding full text on demand. */
export function ExpandableText({
  text,
  maxChars = 360,
  maxLines = 6,
  label = 'full text',
  className = 'mail-body',
}: {
  text: string;
  maxChars?: number;
  maxLines?: number;
  label?: string;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split('\n');
  const isLong = text.length > maxChars || lines.length > maxLines;
  if (!isLong) return <p className={className}>{text}</p>;
  const preview = lines.length > maxLines
    ? lines.slice(0, maxLines).join('\n').slice(0, maxChars).trimEnd() + '…'
    : text.slice(0, maxChars).trimEnd() + '…';
  return (
    <div className="expandable-text">
      <p className={className}>{expanded ? text : preview}</p>
      <button type="button" className="link-button small" onClick={() => setExpanded(open => !open)}>
        {expanded ? 'Show less' : `Show ${label}`}
      </button>
    </div>
  );
}

function FieldValue({ value }: { value: JsonValue }) {
  if (value === null) return <span className="muted">Not set</span>;
  if (value === '') return <span className="muted">Empty</span>;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    if (!value.length) return 'None';
    return <ol>{value.map((item, index) => <li key={index}><FieldValue value={item} /></li>)}</ol>;
  }
  if (typeof value === 'object') return <Fields value={value} />;
  if (typeof value === 'string' && /^https?:\/\/\S+$/i.test(value)) {
    return <a href={value} target="_blank" rel="noreferrer">{value}</a>;
  }
  if (typeof value === 'string' && (value.length > 360 || value.split('\n').length > 6)) {
    return <ExpandableText text={value} className="field-prose" />;
  }
  return value;
}

/** Preserve every proposed field, including nested destinations, without JSON punctuation. */
export function Fields({ value }: { value: JsonObject }) {
  if (!Object.keys(value).length) return <span className="muted small">None</span>;
  return (
    <dl className="data-fields">
      {Object.entries(value).map(([name, item]) => {
        const block = (typeof item === 'object' && item !== null) ||
          (typeof item === 'string' && (item.length > 100 || item.includes('\n')));
        return (
          <div key={name} className={block ? 'data-field block' : 'data-field'}>
            <dt>{fieldName(name)}</dt>
            <dd><FieldValue value={item} /></dd>
          </div>
        );
      })}
    </dl>
  );
}

export function ProposedContent({ target, payload }: { target: JsonObject; payload: JsonObject }) {
  return (
    <div className="action-data">
      {Object.keys(target).length > 0 && <div><h4>Destination</h4><Fields value={target} /></div>}
      {Object.keys(payload).length > 0 && <div><h4>Content</h4><Fields value={payload} /></div>}
    </div>
  );
}
