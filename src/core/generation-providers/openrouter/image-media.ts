import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolveLocalProjectAssetPath } from '@/core/projects/local-project-assets';
import { getProjectAssetById } from '@/core/workspace-lib/assets/user-assets';
import { MAX_LOCAL_IMAGE_ASSET_BYTES } from '@/core/effects/output-storage';

export const batchLimit = 48 * 1024 * 1024;

// Inspect binary headers, not extensions or a caller-provided MIME type.
export function inspectImage(bytes: Buffer) {
  function dimensions(format: string, width: number, height: number) {
    if (!width || !height || width * height > 100_000_000) throw new Error('invalid_image');
    return { mimeType: 'image/' + format, width, height, bytes };
  }
  if (bytes.length < 24 || bytes.length > MAX_LOCAL_IMAGE_ASSET_BYTES) throw new Error('invalid_image');
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.includes('IDAT') &&
      bytes.subarray(-8).toString('hex') === '49454e44ae426082') {
    return dimensions('png', bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }
  if (bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) {
    let pos = 2;
    while (pos + 9 < bytes.length && bytes[pos] === 255) {
      const marker = bytes[pos + 1];
      const length = bytes.readUInt16BE(pos + 2);
      if (length < 2 || pos + 2 + length > bytes.length) break;
      if ([192, 193, 194].includes(marker) && length >= 8) {
        return dimensions('jpeg', bytes.readUInt16BE(pos + 7), bytes.readUInt16BE(pos + 5));
      }
      pos += 2 + length;
    }
  }
  if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return dimensions('webp', bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
    if (chunk === 'VP8 ') return dimensions('webp', bytes.readUInt16LE(26) & 16383, bytes.readUInt16LE(28) & 16383);
    if (chunk === 'VP8L' && bytes[20] === 47) {
      const bits = bytes.readUInt32LE(21);
      return dimensions('webp', (bits & 16383) + 1, ((bits >>> 14) & 16383) + 1);
    }
  }
  throw new Error('invalid_image');
}

export async function readImageReferences(projectId: string, ids: string[], limits: {edge: number; pixels: number}) {
  const refs = [];
  let total = 0;
  for (const assetId of ids) {
    const asset = await getProjectAssetById({ projectId, assetId });
    if (!asset || asset.type !== 'image' || asset.storageProvider !== 'local') throw new Error('invalid_references');
    const path = resolveLocalProjectAssetPath({ objectKey: asset.objectKey });
    const file = await stat(path).catch(() => null);
    if (!file?.isFile() || file.size > MAX_LOCAL_IMAGE_ASSET_BYTES || total + file.size > batchLimit) {
      throw new Error('invalid_image');
    }
    const bytes = await readFile(path).catch(() => null);
    if (!bytes || bytes.length !== file.size) throw new Error('invalid_image');
    const { mimeType, width, height } = inspectImage(bytes);
    if (asset.mimeType !== mimeType || width * height > limits.pixels || Math.min(width, height) < limits.edge) {
      throw new Error('invalid_image');
    }
    total += bytes.length;
    refs.push({ width, height, assetId, mimeType, bytes, url: asset.publicUrl, hash: createHash('sha256').update(bytes).digest('hex') });
  }
  return refs;
}
