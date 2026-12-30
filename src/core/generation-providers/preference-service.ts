import { getConfig, saveConfigs } from '@/modules/config/service';
import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import { discoverOpenRouterModels, getCatalogPolicy, getImagePrices } from './openrouter/catalog';
import { referenceLimits, validateImageOptions } from './openrouter/image-parameters';
import { validateVideoOptions } from './openrouter/video-parameters';
import { catalogOperation, initialPreferences, preferenceSchema, type PreferenceAction } from './preferences';

const key = 'WORKSPACE_GENERATION_PREFERENCES_V1';

async function update(command: PreferenceAction) {
  const saved = await getConfig(key);
  const prefs = saved ? preferenceSchema.parse(JSON.parse(saved)) : initialPreferences();
  if (command.action === 'read') return prefs;
  if (command.action === 'provider') {
    prefs.provider = command.provider;
  } else {
    const { modelId } = command;
    const dynamic = modelId.startsWith('openrouter:');
    const policy = { ...await getCatalogPolicy(), autoRefresh: false };
    const model = dynamic ? (await discoverOpenRouterModels(policy)).models.find(m => m.id === modelId) : undefined;
    const beatKind = dynamic ? undefined : (['image', 'video'] as const).find(kind =>
      getWorkspaceModelsByType(kind === 'image' ? 'ai-image' : 'ai-video').some(m => m.id === modelId && m.available !== false));
    const operation = model ? catalogOperation(model) : beatKind;
    if (command.action === 'hide' || command.action === 'favorite') {
      const field = command.action === 'hide' ? 'hidden' : 'favorites';
      const ids = new Set(prefs[field]);
      if (command.enabled) {
        if (!operation) throw new Error('unknown_model');
        ids.add(modelId);
      } else ids.delete(modelId);
      prefs[field] = [...ids];
    } else if (command.action === 'preset' && !command.preset) {
      delete prefs.presets[modelId];
    } else {
      if (!operation || (dynamic && !model?.available) || prefs.hidden.includes(modelId)) throw new Error('unavailable');
      if (command.action === 'default') {
        if (command.operation !== operation) throw new Error('operation_mismatch');
        prefs.defaults[dynamic ? 'openrouter' : 'beatapi'][operation] = modelId;
      } else if (command.action === 'preset' && command.preset) {
        if (!model) throw new Error('unsupported_preset');
        const { endpoint, options } = command.preset;
        if (model.kind === 'image') {
          const prices = await getImagePrices(model.upstreamModelId, policy);
          const route = prices.snapshot?.data.endpoints.find(e => e.provider_tag === endpoint);
          if (!route || prices.expired) throw new Error('invalid_endpoint');
          validateImageOptions(model, route, options, referenceLimits(model, route).min);
        } else {
          if (endpoint) throw new Error('invalid_endpoint');
          validateVideoOptions(model, options);
        }
        prefs.presets[modelId] = command.preset;
      }
    }
  }
  const result = preferenceSchema.parse(prefs);
  await saveConfigs({ [key]: JSON.stringify(result) });
  return result;
}

// Serialize local read-modify-write operations. A failed write must not block subsequent changes.
let tail = Promise.resolve();
export function generationPreferences(command: PreferenceAction) {
  const result = tail.then(() => update(command));
  tail = result.then(() => undefined, () => undefined);
  return result;
}
