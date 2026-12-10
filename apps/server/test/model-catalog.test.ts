import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverRuntimeModels, ModelCatalogCache, parseGeminiListModels } from '../src/runner/model-catalog.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('discovers live Anthropic models and keeps Claude aliases at the top', async () => {
  const catalog = await discoverRuntimeModels(
    'claude-code',
    { apiKey: 'sk-ant-test', command: 'claude', commandArgs: [] },
    {
      fetch: async (url, init) => {
        assert.match(String(url), /api\.anthropic\.com\/v1\/models/);
        assert.equal((init?.headers as Record<string, string>)['x-api-key'], 'sk-ant-test');
        return jsonResponse({
          data: [
            { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
            { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
          ],
        });
      },
    },
  );
  assert.equal(catalog.source, 'api');
  assert.equal(catalog.error, null);
  assert.deepEqual(
    catalog.models.map((m) => m.id),
    ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5'],
  );
});

test('discovers live OpenAI models and filters out non-coding models like embeddings and tts', async () => {
  const catalog = await discoverRuntimeModels(
    'codex',
    { apiKey: 'sk-openai-test', command: 'codex', commandArgs: [] },
    {
      fetch: async () =>
        jsonResponse({
          data: [
            { id: 'text-embedding-3-large', created: 300 },
            { id: 'gpt-6.2-sol', created: 200 },
            { id: 'gpt-4o-realtime-preview', created: 250 },
            { id: 'o4-mini', created: 150 },
          ],
        }),
    },
  );
  assert.equal(catalog.source, 'api');
  assert.deepEqual(
    catalog.models.map((m) => m.id),
    ['gpt-6.2-sol', 'o4-mini'],
  );
});

test('discovers live Gemini API models and falls back to gemini --list-models when no API key is set', async () => {
  const live = await discoverRuntimeModels(
    'gemini',
    { apiKey: 'AIza-test', command: 'gemini', commandArgs: [] },
    {
      fetch: async () =>
        jsonResponse({
          models: [
            { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
    },
  );
  assert.equal(live.source, 'api');
  assert.ok(live.models.some((m) => m.id === 'gemini-3.8-flash'));
  assert.ok(!live.models.some((m) => m.id === 'text-embedding-004'));

  const cliSample = `Available Gemini Models:\n\nauto (Auto)\n  Description:   Let Gemini CLI decide\n\ngemini-3.1-pro-preview-customtools (gemini-3.1-pro-preview)\n  Context limit: 1,048,576 input tokens\n\ngemini-3.8-flash (gemini-3.8-flash)\n`;
  assert.deepEqual(
    parseGeminiListModels(cliSample).map((m) => m.id),
    ['auto', 'gemini-3.1-pro-preview-customtools', 'gemini-3.8-flash'],
  );

  const fromCli = await discoverRuntimeModels(
    'gemini',
    { apiKey: null, command: 'gemini', commandArgs: [] },
    { execCli: async () => cliSample },
  );
  assert.equal(fromCli.source, 'cli');
  assert.ok(fromCli.models.some((m) => m.id === 'gemini-3.1-pro-preview-customtools'));
});

test('ModelCatalogCache caches results within TTL and refreshes on demand', async () => {
  let calls = 0;
  let clock = 1_000;
  const cache = new ModelCatalogCache(
    { 'claude-code': { apiKey: 'k', command: 'claude', commandArgs: [] } },
    {
      now: () => clock,
      ttlMs: 60_000,
      fetch: async () => {
        calls += 1;
        return jsonResponse({ data: [{ id: `claude-test-${calls}`, display_name: `Test ${calls}` }] });
      },
      execCli: async () => '',
    },
  );
  const first = await cache.all();
  const second = await cache.all();
  assert.equal(calls, 1);
  assert.equal(first['claude-code'].models.at(-1)?.id, 'claude-test-1');
  assert.equal(second['claude-code'].models.at(-1)?.id, 'claude-test-1');

  const refreshed = await cache.all(true);
  assert.equal(calls, 2);
  assert.equal(refreshed['claude-code'].models.at(-1)?.id, 'claude-test-2');

  clock += 61_000;
  await cache.all();
  assert.equal(calls, 3);
});
