export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 4100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://trimtab:trimtab@localhost:5432/trimtab',
    // Loopback only until there is authentication (Phase 1).
    host: env.HOST ?? '127.0.0.1',
    port,
  };
}
