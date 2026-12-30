// Integer trillionths of USD. Reject unsupported precision instead of rounding a price to zero.
const scale = 1_000_000_000_000n;
export function amount(value: unknown): bigint | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = /^(\d{1,18})(?:\.(\d{1,32}))?(?:e([+-]?\d{1,2}))?$/i.exec(String(value));
  if (!match) return null;
  const digits = BigInt(match[1] + (match[2] ?? ''));
  const places = 12 + Number(match[3] ?? 0) - (match[2]?.length ?? 0);
  if (places >= 0) return digits * 10n ** BigInt(places);
  const divisor = 10n ** BigInt(-places);
  return digits % divisor ? null : digits / divisor;
}

export function usd(value: bigint) {
  return String(value / scale) + ('.' + String(value % scale).padStart(12, '0')).replace(/0+$/, '').replace(/\.$/, '');
}

export function remainingUsd(credits: number, usage: number) {
  const available = amount(credits);
  const spent = amount(usage);
  if (available === null || spent === null) return null;
  const [whole, fraction = ''] = usd(available >= spent ? available - spent : spent - available).split('.');
  return (available < spent ? '-' : '') + whole + '.' + fraction.padEnd(6, '0');
}

type Price = { billable: string; unit: string; cost_usd: string; variant?: string | null };

export function imageQuote(pricing: Price[] | null | undefined, fields: Record<string, unknown>,
  refs: { width: number; height: number }[]) {
  const n = Number(fields.n ?? 1);
  if (!pricing?.length || !Number.isSafeInteger(n) || n < 1) return null;
  const resolution = String(fields.resolution ?? '').toLowerCase();
  const quality = String(fields.quality ?? '').toLowerCase();
  const dimensions = /^(\d{1,5})x(\d{1,5})$/.exec(resolution);
  const groups = new Map<string, Price[]>();
  for (const price of pricing) {
    if (!refs.length && ['input_image', 'input_reference'].includes(price.billable)) continue;
    const key = price.billable + '/' + price.unit;
    groups.set(key, [...(groups.get(key) ?? []), price]);
  }
  let total = 0n;
  let output = false;
  for (const prices of groups.values()) {
    const matches = prices.filter(p => p.variant && [quality, resolution, quality + '_' + resolution].includes(p.variant.toLowerCase()));
    // A generic price alongside variants is not necessarily the default for this request.
    const selected = prices.some(p => p.variant) ? matches : prices;
    if (selected.length !== 1) return null;
    const { billable, unit, cost_usd } = selected[0];
    const rate = amount(cost_usd);
    if (rate === null) return null;
    if (rate === 0n && !['output_image', 'generation'].includes(billable)) continue;
    if (billable === 'generation' && unit === 'generation') {
      total += rate;
      output = true;
      continue;
    }
    const input = ['input_image', 'input_reference'].includes(billable);
    if (!input && billable !== 'output_image') return null;
    if (!input) output = true;
    if (unit === 'image') total += rate * BigInt(input ? refs.length : n);
    else if (unit === 'megapixel') {
      if (!input && !dimensions) return null;
      const pixels = input ? refs.reduce((sum, r) => sum + r.width * r.height, 0)
        : Number(dimensions![1]) * Number(dimensions![2]) * n;
      if (pixels <= 0) return null;
      total += (rate * BigInt(pixels) + 999999n) / 1000000n;
    } else if (rate !== 0n) return null; // token count unavailable before inference
  }
  return output ? usd(total) : null;
}

export type ChargeReview = {
  operation: string;
  resolution: string;
  duration: string;
  count: number;
  unitUsd: string | null;
  requiresConfirmation: boolean;
  blocked: boolean;
};

export function chargeReview(input: Record<string, unknown>, requiresConfirmation: boolean, blocked: boolean): ChargeReview {
  const total = amount(input.estimatedCostUsd);
  const count = Number(input.n ?? 1);
  return {
    operation: String(input.operation), resolution: String(input.resolution ?? input.wmOutputQuality ?? ''),
    duration: String(input.wmDuration ?? ''), count, requiresConfirmation, blocked,
    unitUsd: total === null ? null : usd((total + BigInt(count - 1)) / BigInt(count)),
  };
}
