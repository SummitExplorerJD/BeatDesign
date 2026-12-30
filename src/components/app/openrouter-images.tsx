import { InlineComposer, ReviewArrow, useCanvasForm, useWorkspaceComposer } from './workspace-composer';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ProjectGenerationItem } from '@/core/effects/project-generations';
import { parseLocalProjectAssetUrl } from '@/core/projects/local-project-asset-url';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { openRouterDefaults } from '@/config/openrouter-defaults';
import type { Catalog, ImagePrices } from '@/core/generation-providers/openrouter/catalog';
import {
  imageControls, referenceLimits, supportsImageEndpoint, validateImageOptions, type ImageOptions,
} from '@/core/generation-providers/openrouter/image-parameters';
import { GENERATION_REQUEST_VERSION, type AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import { ChargeSummary, type Review, cannotSubmit } from './charge-summary';
import { McpGenerationDraft } from './mcp-generation-draft';
import { imageOptionNames as draftOptions } from '@/core/generation-providers/openrouter/image-parameters';
import { generateEffect, precheckEffect } from '@/core/effects/client-api';
import { PROJECT_ASSET_INSERT_EVENT, type ProjectAssetInsertDetail } from '@/core/beatcanvas/project-asset-transfer';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { fetchRecentAssets } from '@/core/workspace-lib/app/workspace-client-api';
import { recentAssetsKeys } from '@/core/workspace-lib/app/workspace-query-keys';
import { invalidateWorkspaceAfterGeneration } from '@/core/workspace-lib/app/workspace-query-invalidation';
import { uploadLocalProjectAsset } from '@/core/workspace-lib/app/local-project-asset-client';
import { apiPost } from '@/lib/api-client';
import { orderModels, type Preset } from '@/core/generation-providers/preferences';
import { PresetControls, useGenerationPreferences, useModelChoice } from './generation-preferences';

const path = '/api/config/openrouter-catalog';
const field = 'mt-1 block w-full rounded-lg border border-white/15 bg-[#202125] px-3 py-2 text-[13px] text-white focus:border-[#ff7a33]';
const primary = 'rounded-xl bg-[#ff7a33] px-4 py-2.5 font-semibold text-black hover:bg-[#ff8a4d] disabled:opacity-50';

export function OpenRouterImages({ projectId, canvas }: { projectId: string; canvas: boolean }) {
  const t = useTranslations('AppShell.header.apiConfig');
  const nodeT = useTranslations('AppShell.studio.nodeActions');
  const client = useQueryClient();
  const workspace = useWorkspaceComposer();
  const inline = workspace.provider === 'openrouter' && workspace.kind === 'image';
  const [open, setOpen] = useState(false);
  const [modelId, setModelId] = useState<string>(openRouterDefaults.image);
  const [tag, setTag] = useState('');
  const [prompt, setPrompt] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [options, setOptions] = useState<ImageOptions>({});
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [results, setResults] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const { prefs, loaded } = useGenerationPreferences();
  const prefix = 'openrouter:image:';
  function applyPreset(preset: Preset) {
    setTag(preset.endpoint ?? '');
    setOptions({ ...preset.options as ImageOptions,
      ...(options.negative_prompt ? { negative_prompt: options.negative_prompt } : {}) });
  }
  function selectImage(id: string, preserve: boolean) {
    setModelId(id.slice(prefix.length));
    const preset = prefs.presets[id];
    if (!preserve && preset) applyPreset(preset);
    else if (id !== prefix + modelId) {
      setTag('');
      if (!preserve) setOptions({});
    }
    setReview(undefined); setResults([]); setError('');
  }
  const initialized = useRef(false);
  const [editing, setEditing] = useState(false);
  useCanvasForm('image', canvas, {
    modelId: prefix + modelId, prompt, busy,
    prepare: operation => {
      const id = initialized.current ? prefix + modelId : prefs.defaults.openrouter.image ?? prefix + openRouterDefaults.image;
      if (!initialized.current) selectImage(id, false);
      initialized.current = true;
      setEditing(operation === 'edit');
      setError(''); setReview(undefined); setResults([]);
      return { modelId: id, prompt };
    },
    connect: ids => {
      setReview(undefined); setError(''); setIds(ids);
      void client.invalidateQueries({ queryKey: recentAssetsKeys.lists(projectId) });
    },
    restore: draft => {
      setEditing(false);
      initialized.current = true;
      selectImage(draft.modelId, false);
      setPrompt(draft.prompt);
      setIds([]);
      setTag(prefs.presets[draft.modelId]?.endpoint ?? '');
      setOptions(prefs.presets[draft.modelId]?.options as ImageOptions ?? {});
    },
  });
  useEffect(() => {
    if (!inline || !loaded || initialized.current) return;
    initialized.current = true;
    selectImage(prefs.defaults.openrouter.image ?? prefix + openRouterDefaults.image, false);
  }, [inline, loaded, prefs]);
  useEffect(() => {
    if (!inline && !open) setReview(undefined);
  }, [inline, open, busy]);
  useModelChoice(projectId, ({ id }) => {
    if (!id.startsWith(prefix) || locked.current) return;
    selectImage(id, !!prompt || !!ids.length || !!tag || !!Object.keys(options).length);
    initialized.current = true;
  });
  useEffect(() => {
    function reuse(event: Event) {
      const detail = (event as CustomEvent<{ projectId: string; item: ProjectGenerationItem }>).detail;
      if (detail?.projectId !== projectId || locked.current) return;
      const { item } = detail;
      if (!item.modelId?.startsWith('openrouter:image:')) return;
      setModelId(item.modelId.slice('openrouter:image:'.length));
      setTag(item.imageSettings?.endpoint ?? '');
      setPrompt(item.prompt ?? '');
      setOptions(item.imageSettings?.options ?? {});
      setIds(item.referenceImages.map(url => parseLocalProjectAssetUrl(url)?.assetId ?? ''));
      setResults([]);
      setReview(undefined);
      setError('');
      initialized.current = true;
      workspace.choose('openrouter', 'image');
    }
    window.addEventListener('beatdesign:reuse-image', reuse);
    return () => window.removeEventListener('beatdesign:reuse-image', reuse);
  }, [projectId, workspace.choose]);
  const catalog = useQuery({
    queryKey: ['openrouter', 'catalog'], enabled: (open || inline), retry: false, refetchOnWindowFocus: false,
    queryFn: () => apiPost<Catalog>(path, { action: 'read' }),
  });
  const models = orderModels(catalog.data?.models.filter(m => m.kind === 'image' && m.available) ?? [], prefs);
  const model = models.find(m => m.upstreamModelId === modelId);
  const prices = useQuery({
    queryKey: ['openrouter', 'prices', modelId], enabled: (open || inline) && !!model, retry: false, refetchOnWindowFocus: false,
    queryFn: () => apiPost<ImagePrices>(path, { action: 'prices', id: modelId, force: false }),
  });
  const assets = useQuery({
    queryKey: recentAssetsKeys.lists(projectId), enabled: (open || inline),
    queryFn: () => fetchRecentAssets(projectId),
  });
  const images = assets.data?.images.filter(a => a.publicUrl.startsWith('/api/app/projects/')) ?? [];
  const endpoints = prices.data?.snapshot?.data.endpoints.filter(supportsImageEndpoint) ?? [];
  const endpoint = endpoints.find(e => e.provider_tag === tag);
  const limits = model && endpoint ? referenceLimits(model, endpoint) : undefined;
  const controls = endpoint ? imageControls(endpoint) : [];
  const outdated = catalog.data?.sources.find(s => s.kind === 'image')?.expired || prices.data?.expired;
  let incompatible = false;
  if (model && endpoint && limits) {
    try { validateImageOptions(model, endpoint, options, limits.min); }
    catch { incompatible = true; }
  }
  const ready = (!editing || ids.length > 0) && !!model && !!endpoint && !outdated && !incompatible && !!prompt.trim() && !!limits &&
    ids.length >= limits.min && ids.length <= limits.max && ids.every(id => images.some(a => a.id === id));

  const message = (reason?: string) => {
    if (reason === 'budget_blocked') return t('buBlocked');
    switch (reason) {
      case 'invalid_key': case 'OpenRouter is not configured': return t('orSetup');
      case 'refresh_catalog': return t('orRefresh');
      case 'insufficient_budget': return t('orBudget');
      case 'submission_uncertain': return t('orUnknown');
      case 'rate_limited': return t('openRouterLimit');
      case 'invalid_parameters': case 'invalid_prompt': case 'invalid_references': case 'invalid_image': return t('orInvalid');
      default: return t('orDeclined');
    }
  };

  async function run() {
    if (locked.current || !model || !ready) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      if (!review) {
        const generation: AssetFirstGenerationRequest = {
          version: GENERATION_REQUEST_VERSION, projectId, modelId: model.id, mode: 'image', prompt,
          references: ids.map(assetId => ({ assetId, role: 'reference' })),
          parameters: { ...options, endpoint: tag },
        };
        const response = await precheckEffect({ generation });
        if (!response.ok || !response.data.uploadIntentToken) {
          setError(message(response.data.error));
          return;
        }
        setReview({ generation, token: response.data.uploadIntentToken, charge: response.data.charge, estimatedCostUsd: response.data.estimatedCostUsd });
        return;
      }
      const response = await generateEffect({
        generation: review.generation, generationIntentToken: review.token, confirmed: true, budgetConfirmed: review.accepted,
      });
      if (!response.ok || response.data.status !== 'succeeded') {
        setError(response.status >= 500 || !response.data.error ? t('orUnknown') : message(response.data.error));
        return;
      }
      const output = response.data.output as { assetIds?: string[] };
      if (!output?.assetIds?.length) throw new Error();
      setResults(output.assetIds);
    } catch {
      setError(review ? t('orUnknown') : t('orDeclined'));
    } finally {
      if (review) {
        setReview(undefined);
        void invalidateWorkspaceAfterGeneration(client);
      }
      locked.current = false;
      setBusy(false);
    }
  }

  async function addFiles(files: File[]) {
    if (!files.length || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      for (const file of files) {
        const asset = await uploadLocalProjectAsset({ projectId, file });
        setIds(old => [...old, asset.id]);
      }
    } catch { setError(t('orInvalid')); }
    finally {
      await assets.refetch();
      locked.current = false;
      setBusy(false);
    }
  }

  const form = <>
      <fieldset className="min-w-0 space-y-3 text-xs text-white/75" disabled={busy || !!review}>
          {!review && <McpGenerationDraft projectId={projectId} mode="image" apply={draft => {
            const { endpoint, ...values } = draft.parameters;
            if (!models.some(m => m.id === draft.modelId) || typeof endpoint !== 'string' ||
              draft.references.some(r => !['reference', 'source', 'style'].includes(r.role)) ||
              Object.entries(values).some(([key, value]) => !draftOptions.some(name => name === key) ||
                (typeof value !== 'number' && typeof value !== 'string'))) throw new Error();
            setModelId(draft.modelId.slice(prefix.length));
            setTag(endpoint);
            setPrompt(draft.prompt);
            setOptions(values as ImageOptions);
            setIds(draft.references.map(ref => ref.assetId));
            setResults([]); setError('');
          }} />}
          <div className="grid gap-3 sm:grid-cols-2">
            <label>{t('orModel')}
              <select className={field} value={model ? modelId : ''} onChange={e => {
                selectImage(prefix + e.target.value, !!Object.keys(options).length || !!tag);
              }}>
                <option disabled value="">{t('orChoose')}</option>
                {models.map(m => <option key={m.id} value={m.upstreamModelId}>{m.name}</option>)}
              </select>
            </label>
            <label>{t('orRoute')}
              <select className={field} value={tag} onChange={e => setTag(e.target.value)}>
                <option disabled value="">{t('orChoose')}</option>
                {endpoints.map(e => <option key={e.provider_tag} value={e.provider_tag!}>{e.provider_name}</option>)}
              </select>
            </label>
          </div>
          {(catalog.isLoading || prices.isLoading) ? <p>{t('catalogLoading')}</p> :
            (!models.length || outdated || (model && !endpoints.length)) && <p className="text-amber-300">{t('orRefresh')}</p>}
          <label className="block">{t('orPrompt')}
            <textarea className={field} maxLength={5000} rows={inline ? 2 : 3} value={prompt} onChange={e => setPrompt(e.target.value)} />
          </label>
          {editing && !ids.length && <p className="text-amber-200">{nodeT('imageRequired')}</p>}
          {limits && (ids.length > limits.max || (!assets.isFetching && ids.some(id => !images.some(a => a.id === id)))) &&
            <p role="alert" className="text-amber-200">{nodeT('invalidReference')}</p>}
          <details open={!inline || !!review || incompatible || editing || !!ids.length} className="space-y-3">
            <summary className="cursor-pointer text-white/80">{t('orSettings')} · {ids.length}</summary>
          {(!!limits?.max || !!ids.length) && <>
            <div className="flex items-center justify-between">
              <span>{t('orRefs')} · {ids.length} / {limits?.max ?? '—'}</span>
              <label className="cursor-pointer text-[#ff8b4d] focus-within:underline">{t('orImport')}
                <input className="sr-only" type="file" multiple accept="image/png,image/jpeg,image/webp"
                  onChange={e => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
              </label>
            </div>
            <div className="flex gap-2 overflow-x-auto py-1">
              {images.map(asset => (
                <button key={asset.id} className="relative shrink-0 rounded-lg border border-white/10 aria-pressed:border-[#72aaff]"
                  type="button" aria-pressed={ids.includes(asset.id)}
                  onClick={() => setIds(old => old.includes(asset.id) ? old.filter(id => id !== asset.id) : [...old, asset.id])}>
                  <img alt={asset.filename ?? t('orRefs')} className="size-14 rounded-lg object-cover" src={asset.publicUrl} />
                  {ids.includes(asset.id) && <span className="absolute right-0 top-0 rounded bg-blue-600 px-1 text-white">{ids.indexOf(asset.id) + 1}</span>}
                </button>
              ))}
            </div>
            {!!ids.length && <button type="button" onClick={() => setIds([])}>{t('orClear')} · {t('orRefs')}</button>}
          </>}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {controls.map(rule => (
              <label key={rule.key}>{t('or_' + rule.key)}
                {rule.values ? (
                  <select className={field} value={options[rule.key] ?? ''} onChange={e => {
                    const next = { ...options };
                    if (e.target.value) next[rule.key] = e.target.value;
                    else delete next[rule.key];
                    setOptions(next);
                  }}>
                    <option value="">{t('orDefault')}</option>
                    {rule.values.map(v => <option key={String(v)} value={String(v)}>{String(v)}</option>)}
                  </select>
                ) : (
                  <input className={field} type={rule.type === 'string' ? 'text' : 'number'} min={rule.min ?? 0} max={rule.max}
                    placeholder={t('orDefault')} value={options[rule.key] ?? ''} onChange={e => {
                      const next = { ...options };
                      if (e.target.value) next[rule.key] = rule.type === 'string' ? e.target.value : Number(e.target.value);
                      else delete next[rule.key];
                      setOptions(next);
                    }} />
                )}
              </label>
            ))}
          </div>
          {incompatible && <p className="text-amber-300">{t('orOptions')}</p>}
          {model && <PresetControls id={model.id} valid={!!endpoint && !incompatible && !outdated}
            preset={{ endpoint: tag, options: Object.fromEntries(Object.entries(options).filter(([k]) => k !== 'negative_prompt')) }}
            apply={applyPreset} />}
          {!!Object.keys(options).length && <button type="button" onClick={() => setOptions({})}>{t('orClear')}</button>}
          </details>
        </fieldset>
        {endpoint && <details open={!!review} className="text-xs text-white/70">
          <summary className="cursor-pointer">{t('catalogRates')} · {endpoint.provider_name}</summary>
          {endpoint.pricing?.length ? endpoint.pricing.map((price, i) =>
            <p key={i}>{price.billable} {price.variant} · ${price.cost_usd} / {price.unit}</p>
          ) : <p>{t('catalogUnknown')}</p>}
        </details>}
        {review && <ChargeSummary review={review} setReview={setReview} />}
        {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
        <div className={inline ? "sticky -bottom-4 flex items-center justify-end gap-4 bg-[#17181b] py-2" : "flex items-center justify-end gap-4"}>
          {review && <button disabled={busy} type="button" onClick={() => setReview(undefined)}>{t('orBack')}</button>}
          <button type="button" className={inline && !review ? "rounded-full disabled:opacity-50" : primary} disabled={busy || !ready || cannotSubmit(review)} onClick={() => void run()}>
            {busy ? t('orPending') : review ? t('orPay') : inline ? <ReviewArrow /> : t('orReview')}
          </button>
        </div>
        {!!results.length && !review && <div className="space-y-2">
          <p role="status">{t('orSaved')}</p>
          <div className="grid grid-cols-2 gap-3">
            {images.filter(asset => results.includes(asset.id)).map(asset => (
              <div key={asset.id}>
                <img className="max-h-52 w-full rounded-xl object-contain" src={asset.publicUrl} alt={asset.filename ?? t('orSaved')} />
                {canvas && <button className="mt-2 text-xs text-[#ff8b4d]" type="button" onClick={() => {
                  window.dispatchEvent(new CustomEvent<ProjectAssetInsertDetail>(PROJECT_ASSET_INSERT_EVENT, {
                    detail: { asset: { ...asset, projectId, mediaType: 'image' } },
                  }));
                  setOpen(false);
                }}>{t('orCanvas')}</button>}
              </div>
            ))}
          </div>
        </div>}
  </>;
  if (workspace.provider === 'openrouter' && !open) {
    return inline ? <InlineComposer title={t('orTitle')} busy={busy}>{form}</InlineComposer> : null;
  }
  return (
    <Dialog open={open} onOpenChange={value => {
      if (locked.current) return;
      if (value) initialized.current = true;
      if (value && !prompt && !ids.length && !results.length && !tag && !Object.keys(options).length) {
        selectImage(prefs.defaults.openrouter.image ?? prefix, false);
      }
      setReview(undefined);
      setError('');
      setOpen(value);
    }}>
      <DialogTrigger disabled={!loaded} title={t('orTitle')} aria-label={t('orTitle')}
        className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/75 hover:text-white">
        <ImagePlus className="size-4" />
      </DialogTrigger>
      <DialogContent className="beat-product-shell max-h-[90vh] overflow-y-auto rounded-3xl border-white/10 bg-[#111214] text-sm text-white sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('orTitle')}</DialogTitle>
          <DialogDescription className="text-white/60">{t('orIntro')}</DialogDescription>
        </DialogHeader>
        {form}
    </DialogContent>
    </Dialog>
  );
}
