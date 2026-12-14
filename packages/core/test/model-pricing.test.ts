import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODEL_PRESETS, publishedModelPricing } from '../src/domain.ts';

test('Codex presets include Astra and have standard and cached rates', () => {
  assert.ok(MODEL_PRESETS.codex.some((preset) => preset.id === 'gpt-6.3-astra'));
  for (const { id } of MODEL_PRESETS.codex) {
    const rates = publishedModelPricing('codex', id);
    assert.ok(rates, id);
    assert.ok(rates.inputUsdPerMTok > 0 && rates.outputUsdPerMTok > 0);
    assert.ok(rates.cachedInputUsdPerMTok > 0 && rates.cachedInputUsdPerMTok <= rates.inputUsdPerMTok);
  }
});

test('published pricing requires both a matching runtime and an exact model ID', () => {
  assert.equal(publishedModelPricing('gemini', 'gpt-6.3-astra'), null);
  assert.equal(publishedModelPricing('codex', null), null);
  assert.equal(publishedModelPricing('codex', 'gpt-6.3-astra-custom'), null);
  assert.equal(publishedModelPricing('codex', 'latest'), null);
});
