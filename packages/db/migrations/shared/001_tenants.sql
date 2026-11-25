-- The installation's tenants (ADR 0021). Each tenant's data lives in a schema of its own; the
-- default tenant's is public, where a single-tenant installation always kept it.
CREATE TABLE tenants (
  id          text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_]{1,39}$'),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO tenants (id, name) VALUES ('default', 'Default tenant');
