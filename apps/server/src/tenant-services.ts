import { DEFAULT_TENANT_ID, NotFoundError } from '@trimtab/core';
import type { Installation, Pool } from '@trimtab/db';
import { createServices, StoredPolicy, type ServiceOptions, type Services } from './services/index.ts';

/** Builds a tenant's services from its pool. */
export type ServicesFactory = (tenantId: string, pool: Pool) => Services;

/**
 * The services of every tenant the server serves (ADR 0022), built on first use and kept. The
 * default tenant's services are given; the others come from the installation, if there is one.
 */
export class TenantServices {
  readonly #default: Services;
  readonly #installation: Installation | null;
  readonly #factory: ServicesFactory;
  readonly #built = new Map<string, Services>();
  /** Called once for each tenant's services when they are built, e.g. to start their background jobs. */
  readonly #onBuilt: (services: Services) => void;

  constructor(options: { default: Services; installation: Installation | null; factory: ServicesFactory; onBuilt?: (services: Services) => void }) {
    this.#default = options.default;
    this.#installation = options.installation;
    this.#factory = options.factory;
    this.#onBuilt = options.onBuilt ?? (() => undefined);
  }

  get default(): Services {
    return this.#default;
  }

  /** A tenant's services; NotFoundError for a tenant the installation doesn't have. */
  async get(tenantId: string): Promise<Services> {
    if (tenantId === DEFAULT_TENANT_ID) return this.#default;
    const built = this.#built.get(tenantId);
    if (built) return built;
    if (!this.#installation) throw new NotFoundError('Tenant', tenantId);
    await this.#installation.tenant(tenantId);
    // Another request may have built them while we checked.
    const raced = this.#built.get(tenantId);
    if (raced) return raced;
    const services = this.#factory(tenantId, this.#installation.pool(tenantId));
    this.#built.set(tenantId, services);
    this.#onBuilt(services);
    return services;
  }

  /** A tenant's id and name, as people see it. */
  async describe(tenantId: string): Promise<{ id: string; name: string }> {
    if (!this.#installation) return { id: DEFAULT_TENANT_ID, name: 'Default tenant' };
    const tenant = await this.#installation.tenant(tenantId);
    return { id: tenant.id, name: tenant.name };
  }

  /** Builds the services of every tenant the installation has now (and so starts their jobs). */
  async loadAll(): Promise<Services[]> {
    const ids = this.#installation ? (await this.#installation.tenants()).map((tenant) => tenant.id) : [DEFAULT_TENANT_ID];
    return Promise.all(ids.map((id) => this.get(id)));
  }

  /** The services built so far, the default tenant's first. */
  all(): Services[] {
    return [this.#default, ...this.#built.values()];
  }
}

/**
 * A tenant's services outside the server, e.g. for the CLI: on the tenant's pool and policy, and
 * knowing their tenant, so the tokens they issue name it (ADR 0022).
 */
export function servicesForTenant(installation: Installation, tenantId: string, options: Partial<ServiceOptions> = {}): Services {
  const pool = installation.pool(tenantId);
  return createServices(pool, new StoredPolicy(pool), { ...options, tenantId });
}
