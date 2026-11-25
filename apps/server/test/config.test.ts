import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';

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
