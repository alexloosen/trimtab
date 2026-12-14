import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidIban, isValidLuhn, redactSecretsInPayload, scanPayloadForGuardrails } from '../src/guardrails.ts';

test('detects AWS, GitHub, OpenAI, Anthropic, Google, Slack, Trimtab, JWT, and PEM secrets without returning raw values', () => {
  const secretSamples = [
    { rule: 'aws_access_key', value: 'AKIAIOSFODNN7EXAMPLE' },
    { rule: 'github_token', value: 'ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD' },
    { rule: 'anthropic_api_key', value: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456' },
    { rule: 'openai_api_key', value: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456' },
    { rule: 'google_api_key', value: 'AIzaSyA1234567890abcdefghijklmnopqrstuv' },
    { rule: 'slack_token', value: 'xoxb-1234567890-abcdef123456' },
    { rule: 'trimtab_token', value: 'tt_abcdefghijklmnopqrstuvwxyz1234567890' },
    { rule: 'trimtab_token', value: 'ttl_abcdefghijklmnopqrstuvwxyz1234567890' },
    { rule: 'jwt_token', value: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDUifQ.signaturevalue123456' },
    { rule: 'private_key_pem', value: '-----BEGIN RSA PRIVATE KEY-----\nMIIE...' },
  ];

  for (const sample of secretSamples) {
    const findings = scanPayloadForGuardrails({
      target: { to: 'customer@example.com' },
      payload: { body: `Here is the credential: ${sample.value}` },
    });
    assert.ok(
      findings.some((f) => f.kind === 'secret' && f.rule === sample.rule && f.fieldPath === 'payload.body'),
      `expected ${sample.rule} to be detected`,
    );
    for (const f of findings) {
      assert.equal(f.redacted.includes(sample.value), false, 'redacted preview must never contain the raw secret');
    }

    const redacted = redactSecretsInPayload({
      target: { to: 'customer@example.com' },
      payload: { body: `Here is the credential: ${sample.value}` },
    });
    assert.equal(JSON.stringify(redacted).includes(sample.value), false, 'redacted payload must not contain raw secret');
  }
});

test('redaction removes the contents of complete and interrupted private keys and named credentials', () => {
  const { payload } = redactSecretsInPayload({ target: {}, payload: {
    body: 'start\n-----BEGIN PRIVATE KEY-----\nPRIVATE_FIXTURE\n-----END PRIVATE KEY-----\nsafe suffix',
    interrupted: '-----BEGIN OPENSSH PRIVATE KEY-----\nPARTIAL_FIXTURE',
    diagnostic: 'password="two words" https://worker:URL_FIXTURE@example.test/ health',
    nested: [{ apiKey: 'OPAQUE_FIXTURE' }, { Authorization: 'Basic AUTH_FIXTURE' }],
  } });
  assert.doesNotMatch(JSON.stringify(payload), /FIXTURE|two words|PRIVATE KEY/);
  assert.match(String(payload.body), /safe suffix/);
  assert.match(String(payload.diagnostic), /health/);
});

test('a credential used as a property name cannot escape through a finding or redacted data', () => {
  const marker = 'tt_' + 's'.repeat(43);
  const input = { target: {}, payload: { [marker]: 'bearer ' + 'q'.repeat(31) } };
  const findings = scanPayloadForGuardrails(input);
  assert.ok(findings.some(f => f.rule === 'trimtab_token'));
  assert.ok(!JSON.stringify({ findings, data: redactSecretsInPayload(input) }).includes(marker));
});

test('validates Luhn credit cards, ISO 13616 IBANs, and US SSNs while ignoring non-PII numbers and commit SHAs', () => {
  assert.equal(isValidLuhn('4532015112830366'), true);
  assert.equal(isValidLuhn('4532015112830367'), false);
  assert.equal(isValidIban('DE89 3704 0044 0532 0130 00'), true);
  assert.equal(isValidIban('DE00 3704 0044 0532 0130 00'), false);

  const piiFindings = scanPayloadForGuardrails({
    target: { to: 'customer@example.com' },
    payload: {
      body: 'Card 4532-0151-1283-0366, IBAN DE89 3704 0044 0532 0130 00, SSN 123-45-6789',
    },
  });
  const rules = new Set(piiFindings.map((f) => f.rule));
  assert.ok(rules.has('credit_card'));
  assert.ok(rules.has('iban'));
  assert.ok(rules.has('us_ssn'));

  // Clean technical text & commit SHAs produce zero findings.
  const clean = scanPayloadForGuardrails({
    target: { repo: 'acme/app', pr: 42 },
    payload: { body: 'Merged commit 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b for order #9999999999999.' },
  });
  assert.deepEqual(clean, []);
});

test('supports custom guardrail patterns and skipPiiPaths', () => {
  const findings = scanPayloadForGuardrails(
    {
      target: { to: 'CUST-998877' },
      payload: { body: 'Internal token ACME_SECRET_99887766 and customer CUST-123456' },
    },
    {
      skipPiiPaths: ['target.to'],
      customPatterns: [
        { name: 'acme_secret', kind: 'secret', pattern: 'ACME_SECRET_[0-9]{8}' },
        { name: 'customer_id', kind: 'pii', pattern: 'CUST-[0-9]{6}' },
      ],
    },
  );
  assert.equal(findings.length, 2);
  assert.ok(findings.some((f) => f.rule === 'acme_secret' && f.fieldPath === 'payload.body'));
  assert.ok(findings.some((f) => f.rule === 'customer_id' && f.fieldPath === 'payload.body'));
});
