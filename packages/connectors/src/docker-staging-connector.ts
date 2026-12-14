import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ConflictError, DOCKER_STAGING, type Action } from '@trimtab/core';
import type { ActionTypeSpec, Connector, ConnectorResult } from './connector.ts';

export interface DockerSlots {
  baseline: string;
  candidate: string;
}

export function isDockerSlots(value: unknown): value is DockerSlots {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false;
  const { baseline, candidate } = value as Partial<DockerSlots>;
  return typeof baseline === 'string' && typeof candidate === 'string' && baseline !== candidate &&
    /^[a-f0-9]{64}$/.test(baseline) && /^[a-f0-9]{64}$/.test(candidate);
}

const digest = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' };
const release = {
  repo: { type: 'string' }, environment: { const: 'staging' }, artifact: digest,
  commit: { type: 'string', pattern: '^[a-f0-9]{40}([a-f0-9]{24})?$' },
};

function spec(type: string, description: string, fields: Record<string, unknown>): ActionTypeSpec {
  const properties = { ...release, ...fields };
  return {
    type, description,
    target: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) },
    payload: { type: 'object', additionalProperties: false, properties: {} },
  };
}

const run = promisify(execFile);

// Never capture environment variables, health logs or stdout from the application.
const format = [
  '{{.Id}}', '{{.Image}}', '{{.State.Status}}', '{{with index .State "Health"}}{{.Status}}{{end}}',
  '{{index .Config.Labels "io.trimtab.environment"}}', '{{index .Config.Labels "io.trimtab.repository"}}',
  '{{index .Config.Labels "io.trimtab.tenant"}}', '{{with index .Config "Healthcheck"}}{{index .Test 0}}{{end}}',
  '{{.HostConfig.Privileged}}', '{{.HostConfig.RestartPolicy.Name}}', '{{.HostConfig.ReadonlyRootfs}}',
].join('|');

async function docker(...args: string[]) {
  try {
    const { stdout } = await run('docker', args, { timeout: 15_000, windowsHide: true, maxBuffer: 8192 });
    return stdout.trim();
  } catch {
    // CLI diagnostics can include host connection details.
    throw new ConflictError('Could not ' + args[0] + ' the enrolled Docker staging container. Check the engine and slot state.');
  }
}

/** A single-use candidate and an operator-provisioned fallback. No shell, pulls or caller-supplied Docker arguments. */
export class DockerStagingConnector implements Connector {
  readonly id = DOCKER_STAGING;
  readonly actionTypes = [
    spec('deployment.promote', 'Replace the healthy Docker staging version with the tested image and observe health.', { previousArtifact: digest }),
    spec('deployment.rollback', 'Restore the previous Docker staging image for a linked incident. Git stays unchanged.', {
      restoredArtifact: digest, incidentId: { type: 'string', pattern: '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' },
    }),
  ];
  readonly deploymentId: string;
  readonly #tenant: string;
  readonly #repo: string;
  readonly #slots: DockerSlots;
  #busy = false;

  constructor(tenant: string, repo: string, slots: DockerSlots) {
    if (!isDockerSlots(slots)) throw new Error('Invalid Docker staging slots');
    this.#tenant = tenant;
    this.#repo = repo;
    this.#slots = { ...slots };
    this.deploymentId = createHash('sha256').update(slots.baseline + slots.candidate).digest('hex');
  }

  describe() {
    return { name: 'Docker staging', real: true, details: [
      { label: 'Repository', value: this.#repo }, { label: 'Environment', value: 'staging' },
    ] };
  }

  async #inspect(id: string) {
    const fields = (await docker('inspect', '--type', 'container', '--format', format, id)).split('|');
    const [actual, image, status, health, environment, repo, tenant, probe, privileged, restart, readOnly] = fields;
    if (fields.length !== 11 || id !== actual || !image || !/^sha256:[0-9a-f]{64}$/.test(image) ||
        environment !== 'staging' || repo !== this.#repo || tenant !== this.#tenant ||
        (probe !== 'CMD' && probe !== 'CMD-SHELL') || privileged !== 'false' || restart !== 'no' || readOnly !== 'true') {
      throw new ConflictError('Docker staging requires the enrolled tenant, repository, read-only slots, health checks and no automatic restarts');
    }
    return { image, status, health };
  }

  async #pair() {
    const [baseline, candidate] = await Promise.all([this.#inspect(this.#slots.baseline), this.#inspect(this.#slots.candidate)]);
    if (baseline.image === candidate.image) throw new ConflictError('Staging requires two different image IDs');
    return { baseline, candidate };
  }

  async check() {
    const { baseline, candidate } = await this.#pair();
    return 'Docker staging baseline ' + baseline.status + ', candidate ' + candidate.status;
  }

  async prepare(artifact: string) {
    const { baseline, candidate } = await this.#pair();
    if (artifact !== candidate.image || baseline.status !== 'running' || baseline.health !== 'healthy' || candidate.status !== 'created') {
      throw new ConflictError('Expected a healthy baseline and an unused staging container matching the tested image');
    }
    return baseline.image;
  }

  async #start(id: string) {
    await docker('start', id);
    const deadline = Date.now() + 30_000;
    do {
      const { status, health } = await this.#inspect(id);
      if (status === 'exited' || health === 'unhealthy') return 'unhealthy';
      if (status === 'running' && health === 'healthy') return 'healthy';
      await wait(300);
    } while (Date.now() < deadline);
    throw new ConflictError('No confirmed Docker health outcome within 30 seconds. Inspect staging before continuing.');
  }

  async execute(action: Action): Promise<ConnectorResult> {
    const target = action.target;
    if (this.#busy || action.decision?.by.type !== 'human' || target.repo !== this.#repo ||
        target.environment !== 'staging' || typeof target.artifact !== 'string') {
      throw new ConflictError('Expected an available staging pair and an approved staging change');
    }
    this.#busy = true;
    try {
      if (action.type === 'deployment.promote') {
        const previous = await this.prepare(target.artifact);
        if (previous !== target.previousArtifact) throw new ConflictError('The staging baseline changed');
        await docker('stop', '--time', '5', this.#slots.baseline);
        const health = await this.#start(this.#slots.candidate);
        return {
          summary: health === 'healthy' ? 'Staging passed its health check.' : 'Staging failed its health check. Link an incident to recover.',
          health, artifact: target.artifact, deploymentId: this.deploymentId,
        };
      }
      const { baseline, candidate } = await this.#pair();
      if (action.type !== 'deployment.rollback' || !target.incidentId || target.artifact !== candidate.image ||
          target.restoredArtifact !== baseline.image || baseline.status !== 'exited' ||
          (candidate.status !== 'running' && candidate.status !== 'exited')) {
        throw new ConflictError('The current staging pair does not match the approved recovery');
      }
      if (candidate.status === 'running') await docker('stop', '--time', '5', this.#slots.candidate);
      const health = await this.#start(this.#slots.baseline);
      if (health !== 'healthy') throw new ConflictError('The restored staging image failed its health check. Inspect both slots.');
      return { summary: 'Staging restored and healthy. Git was unchanged.', health, artifact: baseline.image, deploymentId: this.deploymentId };
    } finally {
      this.#busy = false;
    }
  }
}
