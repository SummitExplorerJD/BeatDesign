import { getConfig } from '@/modules/config/service';
import { validateStorageEndpoint } from './endpoint-policy';
import type { StorageConfig } from './types';

export async function loadCustomStorageConfig(): Promise<StorageConfig | null> {
  const [
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    bucketName,
    legacyVideoBucket,
    publicUrl,
    legacyVideoPublicUrl,
    forcePathStyle,
  ] = await Promise.all([
    getConfig('R2_REGION'),
    getConfig('R2_ENDPOINT'),
    getConfig('R2_ACCESS_KEY_ID'),
    getConfig('R2_SECRET_ACCESS_KEY'),
    getConfig('R2_BUCKET_NAME'),
    getConfig('R2_VIDEO_BUCKET_NAME'),
    getConfig('R2_PUBLIC_URL'),
    getConfig('R2_VIDEO_PUBLIC_URL'),
    getConfig('R2_FORCE_PATH_STYLE'),
  ]);
  const resolvedBucket = bucketName || legacyVideoBucket;
  const resolvedPublicUrl = publicUrl || legacyVideoPublicUrl;
  if (
    !endpoint ||
    !accessKeyId ||
    !secretAccessKey ||
    !resolvedBucket ||
    !resolvedPublicUrl
  ) {
    return null;
  }
  const endpointPolicy = validateStorageEndpoint(endpoint, {
    allowPrivate: false,
  });
  if (!endpointPolicy.ok) throw new Error(endpointPolicy.message);
  return {
    region: region || 'auto',
    endpoint: endpointPolicy.endpoint,
    accessKeyId,
    secretAccessKey,
    bucketName: resolvedBucket,
    publicUrl: resolvedPublicUrl,
    forcePathStyle: forcePathStyle !== 'false',
  };
}
