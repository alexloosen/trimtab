import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, loadInstallationConfig } from '../src/config.ts';
import { environmentWith } from '../src/tenant-config.ts';
import { NOTHING_STORED } from '../src/settings/stored.ts';

const SMTP = { TRIMTAB_SMTP_HOST: 'mail.example.com', TRIMTAB_MAIL_FROM: 'bot@example.com' };

test('SMTP on port 465 uses TLS from the start unless told otherwise', () => {
  // Port 465 only speaks TLS from the first byte; a plain connection there just times out.
  assert.equal(loadConfig({ ...SMTP, TRIMTAB_SMTP_PORT: '465' }).smtp?.secure, true);
  assert.equal(loadConfig({ ...SMTP, TRIMTAB_SMTP_PORT: '465', TRIMTAB_SMTP_SECURE: 'false' }).smtp?.secure, false);
});

test('SMTP defaults to STARTTLS on 587, and TRIMTAB_SMTP_SECURE=true alone means 465', () => {
  assert.deepEqual([loadConfig(SMTP).smtp?.port, loadConfig(SMTP).smtp?.secure], [587, false]);
  const secure = loadConfig({ ...SMTP, TRIMTAB_SMTP_SECURE: 'true' }).smtp;
  assert.deepEqual([secure?.port, secure?.secure], [465, true]);
});

test('loadInstallationConfig ignores incomplete tenant settings in the environment so split env+DB config never crashes startup', () => {
  const install = loadInstallationConfig({ PORT: '4200', TRIMTAB_SMTP_HOST: 'smtp.example.com', TRIMTAB_GITHUB_TOKEN: 'ghp_partial' });
  assert.equal(install.port, 4200);
  assert.equal(install.runnerMcpUrl, 'http://127.0.0.1:4200/mcp');
});

test('requiring a provisioned settings key is opt-in and rejects invalid flags', () => {
  assert.equal(loadInstallationConfig({}).requireSettingsKey, false);
  assert.equal(loadInstallationConfig({ TRIMTAB_REQUIRE_SETTINGS_KEY: 'on' }).requireSettingsKey, true);
  assert.throws(() => loadInstallationConfig({ TRIMTAB_REQUIRE_SETTINGS_KEY: 'yes' }), /TRIMTAB_REQUIRE_SETTINGS_KEY/);
});

test('explicit enabled=off flags disable env-backed integrations cleanly', () => {
  const cfg = loadConfig({
    ...SMTP,
    TRIMTAB_SMTP_ENABLED: 'off',
    TRIMTAB_IMAP_HOST: 'imap.example.com',
    TRIMTAB_IMAP_ENABLED: 'off',
    TRIMTAB_GITHUB_TOKEN: 'ghp_x',
    TRIMTAB_GITHUB_ENABLED: 'off',
  });
  assert.deepEqual([cfg.smtp, cfg.imap, cfg.github], [null, null, null]);
});

test('console variables (var:*) never override installation or provider settings in environmentWith', () => {
  const merged = environmentWith(
    { PORT: '4100', HOST: '127.0.0.1' },
    { ...NOTHING_STORED, variables: { PORT: '9999', HOST: '0.0.0.0', ANTHROPIC_API_KEY: 'injected' } },
  );
  assert.equal(merged.PORT, '4100');
  assert.equal(merged.HOST, '127.0.0.1');
  assert.equal(merged.ANTHROPIC_API_KEY, undefined);
});
