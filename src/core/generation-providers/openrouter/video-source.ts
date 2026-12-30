import { BufferSource, Input, MP4 } from 'mediabunny';
import type { CatalogModel } from './capabilities';
import { amount, usd } from './pricing';

type Transform = 'edit' | 'upscale';

// Read the admitted bytes locally. Asset metadata and browser estimates can be stale.
export async function inspectVideoSource(bytes: Buffer, operation: Transform) {
  const input = new Input({ formats: [MP4], source: new BufferSource(bytes) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error();
    const duration = await track.computeDuration();
    const { averagePacketRate: fps } = await track.computePacketStats();
    const { displayWidth: width, displayHeight: height } = track;
    if (![duration, fps, width, height].every(n => Number.isFinite(n) && n > 0) || fps > 30.001 ||
        (operation === 'edit' ? duration < 2 || duration > 30 :
          duration > 60 || width * height > 2560 * 1440)) throw new Error();
    return { width, height, durationMs: Math.round(duration * 1000), fps };
  } catch {
    throw new Error('invalid_video_source');
  } finally {
    input.dispose();
  }
}

type Source = Awaited<ReturnType<typeof inspectVideoSource>>;

// Round up only at the smallest supported USD unit.
export function transformEstimate(rates: CatalogModel['rates'], source: Source,
  upscale?: { creativity: 0 | 1; upscale_factor: number }) {
  function price(key: string) {
    return amount(rates.find(r => r.sku === key)?.usd);
  }
  const ms = BigInt(source.durationMs);
  let total: bigint;
  if (upscale) {
    const mode = upscale.creativity ? 'creative' : 'precise';
    const rate = price('cents_per_megapixel_second_' + mode);
    if (rate == null || rates.some(r => !/^cents_per_megapixel_second_(precise|creative)$/.test(r.sku))) return null;
    const pixels = Math.min(13_750_000, Math.round(source.width * source.height * upscale.upscale_factor ** 2));
    total = (rate * BigInt(pixels) * ms + 999_999_999n) / 1_000_000_000n;
  } else {
    const rate = price('cents_per_second_output');
    const minimum = price('minimum_cents_per_generation');
    if (rate == null || minimum == null || rates.length !== 2) return null;
    const cost = (rate * ms + 999n) / 1000n;
    total = cost > minimum ? cost : minimum;
  }
  return usd(total);
}
