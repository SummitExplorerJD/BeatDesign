import assert from 'node:assert/strict';
import test from 'node:test';
import { amount, imageQuote, remainingUsd, usd } from './pricing';
import { videoEstimate } from './video-parameters';
import { usageAction, withinBudget } from './budget';

test('image prices use exact decimal USD, endpoint variants, input images and megapixels', () => {
  assert.equal(usd(amount('3e-7')!), '0.0000003');
  assert.equal(amount('0.0000000000001'), null);
  assert.equal(amount('EUR 3'), null);
  const base = { billable: 'output_image', unit: 'image', cost_usd: '0.014' };
  const rates = [{ ...base, variant: 'low_1k' }, { ...base, variant: 'high_1k', cost_usd: '0.0225' },
    { ...base, billable: 'input_reference', cost_usd: '0.001' }];
  assert.equal(imageQuote(rates, { n: 2, quality: 'high', resolution: '1K' }, [{ width: 1, height: 1 }]), '0.046');
  assert.equal(imageQuote(rates, {}, []), null);
  assert.equal(imageQuote([{ ...base, unit: 'token' }], {}, []), null);
  assert.equal(imageQuote([{ ...base, cost_usd: '0' }], {}, []), '0');
  assert.equal(imageQuote([{ ...base, unit: 'megapixel' }], { resolution: '1500x1000' }, []), '0.021');
  assert.equal(imageQuote([{ ...base, unit: 'generation', billable: 'generation' }], { n: 3 }, []), '0.014');
});

test('audio and reference charges respect minimums and unrecognized SKUs stay unknown', () => {
  const rates = ['duration_seconds_with_audio_720p', 'duration_seconds_without_audio_720p',
    'cents_per_image_input', 'minimum_cents_per_generation'].map((sku, i) =>
      ({ sku, usd: ['0.2', '0.1', '0.01', '0.4'][i], value: '' }));
  assert.equal(videoEstimate(rates, '720p', 3, false, true, 2)?.total, '0.62');
  assert.equal(videoEstimate(rates, '720p', 3, false, false, 2)?.total, '0.4');
  assert.equal(videoEstimate(rates, '720p', 3, false), null);
});

test('a generic tariff cannot override missing or ambiguous variants', () => {
  const base = { billable: 'output_image', unit: 'image', cost_usd: '0' };
  const prices = [base, { ...base, variant: 'high_4k', cost_usd: '0.21' }];
  assert.equal(imageQuote(prices, { resolution: '4k' }, []), null);
  assert.equal(imageQuote(prices, { resolution: '4k', quality: 'high' }, []), '0.21');
  const rates = ['duration_seconds', 'duration_seconds_with_audio_720p']
    .map((sku, i) => ({ sku, usd: i ? '0.2' : '0', value: '' }));
  assert.equal(videoEstimate(rates, '720p', 3, false), null);
  assert.equal(videoEstimate(rates, '720p', 3, false, false), null);
  assert.equal(videoEstimate(rates, '720p', 3, false, true)?.total, '0.6');
});

test('credit balance keeps sub-microdollar precision, including negative balances', () => {
  assert.equal(remainingUsd(1.00000003, 1), '0.00000003');
  assert.equal(remainingUsd(0.1, 0.3), '-0.200000');
  assert.equal(remainingUsd(0.1, 0.1), '0.000000');
  assert.equal(remainingUsd(1e-15, 0), null);
});

test('monthly and project budgets reserve pending work and reconcile reported charges once', () => {
  const settings = { monthly: '0.3', maximum: '0.2', projects: { a: '0.25' }, confirm: false };
  const now = new Date('2026-04-01T00:00:00Z');
  const pending = { projectId: 'b', provider: 'openrouter', reserved: true, actual: null,
    estimated: '0.1', completed: false, date: '2026-03-31T23:59:59Z' };
  const settled = { ...pending, reserved: false, completed: true, actual: '0.05' };
  const check = (row: Parameters<typeof withinBudget>[4][number], cost: string | null = '0.2') =>
    withinBudget(settings, 'a', cost, now, [row]);
  assert.ok(check(pending));
  assert.ok(!check({ ...pending, estimated: '0.100000000001' }));
  assert.ok(!check({ ...pending, projectId: 'a' }));
  assert.ok(!check({ ...pending, estimated: null }));
  assert.ok(!check(pending, null));
  assert.ok(!check(settled, '0.21'));
  assert.ok(check({ ...settled, projectId: 'a' }));
  assert.ok(check({ ...settled, actual: '1' }));
  assert.ok(!check({ ...settled, date: now.toISOString(), actual: '1' }));
  assert.ok(check({ ...pending, reserved: false, projectId: 'a' }));
  assert.ok(check({ ...pending, provider: 'beatapi', estimated: null }));
  assert.ok(!withinBudget({ ...settings, maximum: '0' }, 'a', '0.001', now, []));
  assert.ok(!usageAction.safeParse({ action: 'save', revision: 0, settings: { ...settings, maximum: '-1' } }).success);
});
