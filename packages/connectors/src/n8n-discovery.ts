import { createHash } from 'node:crypto';
import {
  canonicalize, ConflictError, redactSensitiveText, suggestStepRole, ValidationError, type DiscoveredNode, type DiscoveredWorkflow,
} from '@trimtab/core';

const pageBytes = 8 * 1024 * 1024;
const identifier = /^[a-zA-Z0-9_-]{1,128}$/;
const invalid = () => new ConflictError('n8n returned an incomplete workflow. Check the API version and read permissions.');

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  return input as Record<string, unknown>;
}

function id(input: unknown) {
  if (typeof input !== 'string' || !identifier.test(input)) throw invalid();
  return input;
}

function label(value: unknown, key: string, fallback: string) {
  if (typeof value !== 'string' || !value.trim() || value.includes(key) || /[\p{Cc}\p{Cf}]|https?:|@|bearer\s|(?:password|token|key|secret)\s*[:=]/iu.test(value)) return fallback;
  return redactSensitiveText(value.trim()).slice(0, 100);
}

/** Only an allowlisted projection leaves the connector. Never return parameters, samples, errors or credential references. */
function project(raw: unknown, base: string, key: string): DiscoveredWorkflow {
  const value = record(raw);
  if (typeof value.active !== 'boolean') throw invalid();
  const workflow = id(value.id);
  if (workflow === key || redactSensitiveText(workflow) !== workflow) throw invalid();
  // n8n may expose a newer, unpublished draft beside the running definition.
  const definition = value.active && value.activeVersion ? record(value.activeVersion) : value;
  if (!Array.isArray(definition.nodes) || definition.nodes.length > 2000 ||
      (value.active && value.activeVersionId && definition.versionId !== value.activeVersionId)) throw invalid();
  const seen = new Set<string>();
  const nodes: DiscoveredNode[] = [];
  for (const [index, item] of definition.nodes.entries()) {
    const node = record(item);
    // Older imports may lack stable IDs. Never use a mutable name or position to attach a gate.
    const nodeId = node.id;
    if (typeof nodeId !== 'string' || !identifier.test(nodeId) || nodeId === key || redactSensitiveText(nodeId) !== nodeId) continue;
    if (seen.has(nodeId) || typeof node.type !== 'string') throw invalid();
    seen.add(nodeId);
    const params = record(node.parameters ?? {});
    const identity = createHash('sha256').update(JSON.stringify([base, workflow, nodeId, node.type])).digest('hex');
    nodes.push({ id: nodeId, identity, name: label(node.name, key, 'Step ' + (index + 1)), disabled: node.disabled === true,
      role: suggestStepRole(node.type, params.operation, params.method) });
  }
  const revision = createHash('sha256').update(canonicalize([
    base, workflow, value.name ?? null, definition.versionId ?? null, value.active, definition.nodes, definition.connections ?? null,
  ])).digest('hex');
  return { id: workflow, name: label(value.name, key, 'Unnamed workflow'), active: value.active, nodes, revision,
    unavailableNodes: definition.nodes.length - nodes.length };
}

async function json(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) throw new ConflictError('n8n refused access. Check the discovery key and workflow read permissions.');
    throw new ConflictError('Could not read the n8n workflow. Check the configured URL and workflow access.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let body = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > pageBytes) {
      await reader.cancel();
      throw new ConflictError('The discovery page exceeds 8 MiB. Narrow the discovery account’s workflow access.');
    }
    body += decoder.decode(value, { stream: true });
  }
  return record(JSON.parse(body + decoder.decode()));
}

export class N8nDiscovery {
  readonly #base: string;
  readonly #key: string;

  constructor(settings: { url: string; apiKey: string }) {
    const url = URL.parse(settings.url);
    if (!url || url.username || url.password || url.search || url.hash || !settings.apiKey.trim() ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new ValidationError('Use an HTTPS n8n discovery URL without credentials or query parameters. HTTP is limited to loopback.');
    }
    this.#base = url.href.replace(/\/$/, '') + '/api/v1/workflows';
    this.#key = settings.apiKey;
  }

  async #read(url: URL, signal: AbortSignal) {
    try {
      return await json(await fetch(url, { method: 'GET', redirect: 'error', signal,
        headers: { 'X-N8N-API-KEY': this.#key, accept: 'application/json' } }));
    } catch (error) {
      if (error instanceof ConflictError) throw error;
      throw new ConflictError('Could not reach the configured n8n API. Check access, TLS and the service address.');
    }
  }

  async list() {
    const signal = AbortSignal.timeout(20_000);
    const workflows = new Map<string, DiscoveredWorkflow>();
    const cursors = new Set<string>();
    const url = new URL(this.#base);
    url.searchParams.set('limit', '25');
    url.searchParams.set('excludePinnedData', 'true');
    for (let page = 0; page < 40; page++) {
      const result = await this.#read(url, signal);
      if (!Array.isArray(result.data) || result.data.length > 250) throw invalid();
      for (const raw of result.data) {
        const workflow = project(raw, this.#base, this.#key);
        workflows.set(workflow.id, workflow);
      }
      const cursor = result.nextCursor;
      if (cursor === null || cursor === undefined) return [...workflows.values()];
      if (typeof cursor !== 'string' || !cursor || cursor.length > 4096 || cursors.has(cursor)) throw invalid();
      cursors.add(cursor);
      url.searchParams.set('cursor', cursor);
    }
    throw new ConflictError('Too many discovery pages. Narrow the discovery account’s workflow access.');
  }

  async get(workflowId: string) {
    const url = new URL(this.#base + '/' + id(workflowId));
    url.searchParams.set('excludePinnedData', 'true');
    const workflow = project(await this.#read(url, AbortSignal.timeout(8000)), this.#base, this.#key);
    if (workflow.id !== workflowId) throw invalid();
    return workflow;
  }
}
