import { InlineComposer, ReviewArrow, useCanvasForm, useWorkspaceComposer } from './workspace-composer';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Video } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { openRouterDefaults } from '@/config/openrouter-defaults';
import type { Catalog } from '@/core/generation-providers/openrouter/catalog';
import { upscaleRange, validateVideoOptions } from '@/core/generation-providers/openrouter/video-parameters';
import { GENERATION_REQUEST_VERSION, type AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import { ChargeSummary, type Review, cannotSubmit } from './charge-summary';
import { McpGenerationDraft } from './mcp-generation-draft';
import { generateEffect, precheckEffect } from '@/core/effects/client-api';
import type { ProjectGenerationItem } from '@/core/effects/project-generations';
import { PROJECT_ASSET_INSERT_EVENT, type ProjectAssetInsertDetail } from '@/core/beatcanvas/project-asset-transfer';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { fetchProjectGenerations, fetchRecentAssets } from '@/core/workspace-lib/app/workspace-client-api';
import { projectGenerationsKeys, recentAssetsKeys } from '@/core/workspace-lib/app/workspace-query-keys';
import { invalidateWorkspaceAfterGeneration } from '@/core/workspace-lib/app/workspace-query-invalidation';
import { apiPost, apiJsonPost } from '@/lib/api-client';
import { orderModels, type Preset } from '@/core/generation-providers/preferences';
import { PresetControls, useGenerationPreferences, useModelChoice } from './generation-preferences';

const field = 'mt-1 block w-full rounded-lg border border-white/15 bg-[#202125] px-3 py-2 text-[13px] text-white';
const link = 'text-[#ff8b4d] hover:underline';

const operations = { generate: openRouterDefaults.video, edit: openRouterDefaults.videoEdit, upscale: openRouterDefaults.videoUpscale };
function getOperation(id: string) {
  return id === operations.edit ? 'edit' : id === operations.upscale ? 'upscale' : 'generate';
}

export function OpenRouterVideos({ projectId, canvas }: { projectId: string; canvas: boolean }) {
  const t = useTranslations('AppShell.header.apiConfig');
  const nodeT = useTranslations('AppShell.studio.nodeActions');
  const client = useQueryClient();
  const workspace = useWorkspaceComposer();
  const inline = workspace.provider === 'openrouter' && workspace.kind === 'video';
  const [open, setOpen] = useState(false);
  const [modelId, setModelId] = useState<string>(openRouterDefaults.video);
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState<Record<string, string>>({});
  const [frames, setFrames] = useState<Record<string, string>>({});
  const [ids, setIds] = useState<string[]>([]);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { prefs, loaded } = useGenerationPreferences();
  const prefix = 'openrouter:video:';
  const drafts = useRef(new Map<string, {
    prompt: string; ids: string[]; frames: Record<string, string>; options: Record<string, string>;
  }>());
  function applyPreset(preset: Preset) {
    setOptions(Object.fromEntries(Object.entries(preset.options).map(([k, v]) => [k, String(v)])));
  }
  function selectVideo(id: string, preserve: boolean) {
    const next = id.slice(prefix.length);
    if (getOperation(next) !== getOperation(modelId)) {
      drafts.current.set(modelId, { prompt, ids, frames, options });
      const previous = drafts.current.get(next);
      setIds(previous?.ids ?? []); setFrames(previous?.frames ?? {}); setPrompt(previous?.prompt ?? '');
      preserve = !!previous;
      if (previous) setOptions(previous.options);
    }
    setModelId(next);
    if (!preserve) applyPreset(prefs.presets[id] ?? { options: {} });
    setReview(undefined); setError('');
  }
  const initialized = useRef(false);
  useCanvasForm('video', canvas, {
    modelId: prefix + modelId, prompt, busy,
    prepare: operation => {
      const key = operation === 'generate' ? 'video' : operation === 'edit' ? 'videoEdit' : 'videoUpscale';
      const preserve = initialized.current && getOperation(modelId) === operation;
      const id = preserve ? prefix + modelId : prefs.defaults.openrouter[key] ?? prefix + operations[operation];
      const nextPrompt = getOperation(modelId) === operation ? prompt : drafts.current.get(id.slice(prefix.length))?.prompt ?? '';
      initialized.current = true;
      selectVideo(id, preserve);
      return { modelId: id, prompt: nextPrompt };
    },
    connect: ids => {
      setReview(undefined); setError(''); setFrames({}); setIds(ids);
      void client.invalidateQueries({ queryKey: recentAssetsKeys.lists(projectId) });
    },
    restore: draft => {
      initialized.current = true;
      setModelId(draft.modelId.slice(prefix.length));
      setPrompt(draft.prompt);
      setIds([]); setFrames({}); setReview(undefined); setError('');
      applyPreset(prefs.presets[draft.modelId] ?? { options: {} });
    },
  });
  useEffect(() => {
    if (!inline || !loaded || initialized.current) return;
    initialized.current = true;
    selectVideo(prefs.defaults.openrouter.video ?? prefix + openRouterDefaults.video, false);
  }, [inline, loaded, prefs]);
  useEffect(() => {
    if (!inline && !open) setReview(undefined);
  }, [inline, open, busy]);
  useModelChoice(projectId, ({ id }) => {
    if (!id.startsWith(prefix) || lock.current) return;
    selectVideo(id, !!prompt || !!ids.length || !!Object.keys(frames).length);
    initialized.current = true;
  });
  useEffect(() => {
    function reuse(event: Event) {
      const detail = (event as CustomEvent<{ projectId: string; item: ProjectGenerationItem }>).detail;
      if (detail?.projectId !== projectId || lock.current) return;
      const { item } = detail;
      if (!item.modelId?.startsWith('openrouter:video:') || !item.videoSettings) return;
      const { options, frames, referenceIds } = item.videoSettings;
      setModelId(item.modelId.slice('openrouter:video:'.length));
      setPrompt(item.prompt ?? '');
      setOptions(options);
      const offset = referenceIds.length - frames.length;
      setIds(referenceIds.slice(0, offset));
      setFrames(Object.fromEntries(frames.map((key, i) => [key, referenceIds[offset + i]])));
      setReview(undefined);
      setError('');
      initialized.current = true;
      workspace.choose('openrouter', 'video');
    }
    window.addEventListener('beatdesign:reuse-video', reuse);
    return () => window.removeEventListener('beatdesign:reuse-video', reuse);
  }, [projectId, workspace.choose]);
  const catalog = useQuery({
    queryKey: ['openrouter', 'catalog'], enabled: (open || inline), retry: false, refetchOnWindowFocus: false,
    queryFn: () => apiPost<Catalog>('/api/config/openrouter-catalog', { action: 'read' }),
  });
  const assets = useQuery({
    queryKey: recentAssetsKeys.lists(projectId), enabled: (open || inline), queryFn: () => fetchRecentAssets(projectId),
  });
  const history = useQuery({
    queryKey: projectGenerationsKeys.list(projectId), enabled: (open || inline),
    queryFn: () => fetchProjectGenerations(projectId),
    refetchInterval: q => q.state.data?.items.some(item => item.videoTracking && !item.videoTracking.paused &&
      ['pending', 'processing'].includes(item.status)) ? 5000 : false,
  });
  const jobs = (history.data?.items ?? []).filter(item => item.videoTracking).reverse();
  const lastResult = jobs.find(item => item.resultUrl)?.id;
  useEffect(() => {
    if ((open || inline) && lastResult) void client.invalidateQueries({ queryKey: recentAssetsKeys.lists(projectId) });
  }, [lastResult, inline, open, client, projectId]);

  const operation = getOperation(modelId);
  const transform = operation !== 'generate';
  const upscale = operation === 'upscale';
  const models = orderModels(catalog.data?.models.filter(m => m.kind === 'video' && m.available &&
    (m.videoOperation ?? 'generate') === operation) ?? [], prefs);
  const model = models.find(m => m.upstreamModelId === modelId);
  const range = model && upscale ? upscaleRange(model, Number(options.creativity)) : null;
  const invalidScale = range && options.upscale_factor &&
    (Number(options.upscale_factor) < range.min || Number(options.upscale_factor) > range.max);
  const schema = model?.parameterSchema ?? {};
  const outdated = catalog.data?.sources.find(s => s.kind === 'video')?.expired;
  const refs = (['image', 'video', 'audio'] as const).flatMap(kind =>
    model?.inputs.includes(kind) ? (assets.data?.[(kind + 's') as 'images' | 'videos' | 'audios'] ?? [])
      .filter(asset => asset.publicUrl.startsWith('/api/app/projects/'))
      .map(asset => ({ ...asset, kind, role: kind === 'image' ? 'reference' as const :
        kind === 'video' ? 'source' as const : 'audio_track' as const })) : []);
  const selected = ids.map(id => refs.find(ref => ref.id === id));
  const positions = ['first_frame', 'last_frame'].filter(key => frames[key]);
  const external = selected.some(ref => ref && ref.kind !== 'image');
  const values = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== '').map(([key, v]) =>
    [key, key === 'generate_audio' ? v === 'true' : ['seed', 'duration', 'creativity', 'upscale_factor'].includes(key) ? Number(v) : v]));
  const parameters = {
    ...values,
    ...(!upscale ? { frames: positions } : {}),
  };
  const validSource = selected.length === 1 && selected[0]?.kind === 'video' && selected[0].mimeType === 'video/mp4';
  let ready = !!model && !outdated && (upscale || !!prompt.trim()) && selected.every(Boolean) &&
    (!transform || validSource) &&
    positions.every(key => refs.some(r => r.kind === 'image' && r.id === frames[key]));
  let validOptions = false;
  if (model) {
    try { validateVideoOptions(model, parameters); validOptions = true; } catch { ready = false; }
  }

  function message(code?: string) {
    if (code === 'budget_blocked') return t('buBlocked');
    switch (code) {
      case 'OpenRouter is not configured': case 'invalid_key': return t('orSetup');
      case 'external_storage_required': return t('ovIntro');
      case 'invalid_video_source': return upscale ? t('ovUpscaleHint') : t('ovEditHint');
      case 'insufficient_budget': return t('orBudget');
      case 'rate_limited': return t('openRouterLimit');
      case 'refresh_catalog': return t('orRefresh');
      case 'submission_uncertain': return t('orUnknown');
      case 'remote_cancelled': return t('ovCancelled');
      case 'remote_expired': case 'content_expired': return t('ovExpired');
      case 'retrieval_failed': return t('ovDownload');
      case 'remote_failed': return t('ovFailed');
      case 'invalid_references': case 'invalid_image': case 'invalid_parameters': return t('ovInvalid');
      default: return t('orDeclined');
    }
  }

  async function run() {
    if (!ready || !model || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (!review) {
        const generation: AssetFirstGenerationRequest = {
          version: GENERATION_REQUEST_VERSION, mode: 'video', modelId: model.id, projectId, prompt, parameters,
          references: [
            ...selected.map(ref => ({ assetId: ref!.id, role: ref!.role })),
            ...positions.map(key => ({ assetId: frames[key], role: 'reference' as const })),
          ],
        };
        const result = await precheckEffect({ generation });
        if (!result.ok || !result.data.uploadIntentToken) return setError(message(result.data.error));
        setReview({ generation, token: result.data.uploadIntentToken, charge: result.data.charge, estimatedCostUsd: result.data.estimatedCostUsd });
        return;
      }
      const result = await generateEffect({
        generation: review.generation, generationIntentToken: review.token, confirmed: true, budgetConfirmed: review.accepted,
      });
      if (!result.ok || !result.data.wmTaskId || result.data.status === 'failed') {
        setError(result.status >= 500 || !result.data.error ? t('orUnknown') : message(result.data.error));
      } else {
        setPrompt(''); setIds([]); setFrames({});
      }
    } catch {
      setError(review ? t('orUnknown') : t('orDeclined'));
    } finally {
      if (review) { setReview(undefined); void invalidateWorkspaceAfterGeneration(client); }
      lock.current = false;
      setBusy(false);
    }
  }

  const form = <>
      <fieldset disabled={busy || !!review} className="min-w-0 space-y-3 text-xs text-white/75">
        {!review && <McpGenerationDraft projectId={projectId} mode="video" apply={draft => {
          const next = models.find(m => m.id === draft.modelId);
          if (!next) throw new Error();
          const parsed = validateVideoOptions(next, draft.parameters);
          const offset = draft.references.length - parsed.frames.length;
          if (offset < 0 || draft.references.some((r, i) => i >= offset
            ? r.role !== 'reference' : !refs.some(ref => ref.id === r.assetId && ref.role === r.role))) throw new Error();
          setModelId(next.upstreamModelId);
          setPrompt(draft.prompt);
          setIds(draft.references.slice(0, offset).map(r => r.assetId));
          setFrames(Object.fromEntries(parsed.frames.map((key, i) => [key, draft.references[offset + i].assetId])));
          setOptions(Object.fromEntries(Object.entries(parsed.fields).map(([key, value]) => [key, String(value)])));
          setError('');
        }} />}
        <div className={inline ? "grid gap-3 sm:grid-cols-2" : "space-y-3"}>
        <label className="block">{t('ovOperation')}
          <select className={field} value={operation} onChange={e => {
            const next = e.target.value as keyof typeof operations;
            const key = next === 'generate' ? 'video' : next === 'edit' ? 'videoEdit' : 'videoUpscale';
            selectVideo(prefs.defaults.openrouter[key] ?? prefix + operations[next], false);
          }}>
            <option value="generate">{t('ovGenerate')}</option>
            <option value="edit">{t('ovEdit')}</option>
            <option value="upscale">{t('ovUpscale')}</option>
          </select>
        </label>
        <label className="block">{t('ovModel')}
          <select className={field} value={model ? modelId : ''} onChange={e => {
            selectVideo(prefix + e.target.value, Object.keys(values).length > 0);
          }}>
            <option value="" disabled>{t('orChoose')}</option>
            {models.map(m => <option key={m.id} value={m.upstreamModelId}>{m.name}</option>)}
          </select>
        </label>
        </div>
        {catalog.isLoading ? t('catalogLoading') : (outdated || !models.length) && t('orRefresh')}
        {transform && <>
          <p>{upscale ? t('ovUpscaleHint') : t('ovEditHint')}</p>
          {!validSource && !assets.isFetching && <p className="text-amber-200">{nodeT('sourceRequired')}</p>}
          <label className="block">{t('ovSource')}
            <select className={field} value={ids[0] ?? ''} onChange={e => setIds(e.target.value ? [e.target.value] : [])}>
              <option value="">{t('orChoose')}</option>
              {refs.filter(r => r.kind === 'video' && r.mimeType === 'video/mp4').map((r, i) =>
                <option key={r.id} value={r.id}>{i + 1} · {r.filename}</option>)}
            </select>
          </label>
          {selected[0]?.kind === 'video' && <video controls preload="metadata" className="max-h-40 w-full rounded-lg" src={selected[0].publicUrl} />}
        </>}
        {!upscale && <label className="block">{transform ? t('ovInstructions') : t('ovPrompt')}
          <textarea className={field} rows={inline ? 2 : 3} maxLength={5000} value={prompt} onChange={e => setPrompt(e.target.value)} />
        </label>}
        {!assets.isFetching && selected.some(ref => !ref) && <p role="alert" className="text-amber-200">{nodeT('invalidReference')}</p>}
        <details open={!inline || !!review || transform || !!ids.length} className="space-y-3">
            <summary className="cursor-pointer text-white/80">{t('orSettings')} · {ids.length + positions.length}</summary>
          <div className="grid grid-cols-2 gap-3">
          {range && <>
            <label>{t('ovMode')}
              <select className={field} value={options.creativity ?? ''} onChange={e => setOptions({ ...options, creativity: e.target.value })}>
                <option value="">{t('orChoose')}</option>
                {[0, 1].filter(v => schema.creativity?.values?.includes(v)).map(v =>
                  <option key={v} value={v}>{v ? t('ovCreative') : t('ovPrecise')}</option>)}
              </select>
            </label>
            <label>{t('ovScale')} · {range.min}–{range.max}×
              <input type="number" step="any" min={range.min} max={range.max} disabled={!options.creativity}
                className={field} value={options.upscale_factor ?? ''}
                onChange={e => setOptions({ ...options, upscale_factor: e.target.value })} />
            </label>
            {invalidScale && <p className="col-span-2 text-amber-200">{t('ovScaleError')}</p>}
          </>}
          {Object.entries({ duration: t('ovLength'), resolution: t('ovSize'), aspect_ratio: t('ovRatio'),
            generate_audio: t('ovAudio') }).map(([key, label]) => {
            const values = schema[key]?.values ?? (key === 'generate_audio' && schema[key]?.type === 'boolean' ? [true, false] : []);
            return values.length > 0 && <label key={key}>{label}
              <select className={field} value={options[key] ?? ''} onChange={e => setOptions({ ...options, [key]: e.target.value })}>
                <option value="">{['duration', 'resolution'].includes(key) ? t('orChoose') : t('orDefault')}</option>
                {values.filter(v => key !== 'duration' || Number(v) > 0).map(v =>
                  <option key={String(v)} value={String(v)}>{typeof v === 'boolean' ? v ? t('ovYes') : t('ovNo') : v}</option>)}
              </select>
            </label>;
          })}
          {schema.seed?.type === 'integer' && <label>{t('ovSeed')}
            <input type="number" className={field} min={0} value={options.seed ?? ''}
              onChange={e => setOptions({ ...options, seed: e.target.value })} />
          </label>}
          {['first_frame', 'last_frame'].filter(key => model?.frames.includes(key) && model.inputs.includes('image')).map(key =>
            <label key={key}>{key === 'first_frame' ? t('ovStart') : t('ovEnd')}
              <select className={field} disabled={!transform && !!ids.length} value={frames[key] ?? ''}
                onChange={e => setFrames({ ...frames, [key]: e.target.value })}>
                <option value="">—</option>
                {refs.filter(r => r.kind === 'image').map((r, i) => <option key={r.id} value={r.id}>{i + 1} · {r.filename}</option>)}
              </select>
            </label>)}
        </div>
        {model && <PresetControls id={model.id} valid={validOptions && !outdated} preset={{ options: values }} apply={applyPreset} />}
        {(!validOptions && (!!Object.keys(values).length || !!positions.length) || selected.some(r => !r)) && <div className="space-y-1">
          <p className="text-amber-300">{t('orOptions')}</p>
          <button className={link} type="button" onClick={() => {
            setOptions({}); setFrames({}); setIds(ids.filter(id => refs.some(r => r.id === id)));
          }}>{t('orClear')}</button>
        </div>}
        {!transform && <p>{t('ovFrameHint')}</p>}
        {!transform && !!refs.length && <details open={!!review && !!ids.length}>
          <summary className="cursor-pointer">{t('ovRefs')} · {ids.length}</summary>
          <div className="max-h-36 overflow-auto">
            {refs.filter(r => !review || ids.includes(r.id)).map((r, i) =>
              <label key={r.id} className="flex items-center gap-2 py-1">
                <input type="checkbox" disabled={!!positions.length} checked={ids.includes(r.id)}
                  onChange={e => setIds(e.target.checked ? [...ids, r.id] : ids.filter(id => id !== r.id))} />
                {r.kind === 'image' && <img className="size-9 rounded object-cover" src={r.publicUrl} alt="" />}
                {i + 1} · {r.filename} · {r.mimeType}
              </label>)}
          </div>
        </details>}
        </details>
        </fieldset>
      {external && <p className="text-amber-200">{t('ovExternal')}</p>}
      {review && <>
        {transform && <p className="text-xs text-white/70">{t('ovHold')}</p>}
        <ChargeSummary review={review} setReview={setReview} />
        <details className="text-xs text-white/70"><summary>OpenRouter · USD</summary>
          {model?.rates.filter(r => r.usd !== null).map(r => <p key={r.sku}>{r.sku} · USD {r.usd}</p>)}
        </details>
      </>}
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      <div className={inline ? "sticky -bottom-4 flex items-center justify-end gap-4 bg-[#17181b] py-2" : "flex items-center justify-end gap-4"}>
        {review && <button disabled={busy} onClick={() => setReview(undefined)}>{t('orBack')}</button>}
        <button className={inline && !review ? "rounded-full disabled:opacity-50" : "rounded-xl bg-[#ff7a33] px-4 py-2.5 font-semibold text-black disabled:opacity-50"}
          disabled={busy || !ready || cannotSubmit(review)} onClick={() => void run()}>{busy ? t('orPending') : review ? t('orPay') : inline ? <ReviewArrow /> : t('orReview')}</button>
      </div>
      {!!jobs.length && <section className="space-y-2 border-t border-white/10 pt-3 text-xs">
        <h3>{t('ovTasks')}</h3>
        <p className="text-white/60">{t('ovLocal')}</p>
        {jobs.map(item => {
          const tracking = item.videoTracking!;
          const asset = assets.data?.videos.find(a => a.publicUrl === item.resultUrl);
          return <div key={item.id} className="space-y-1 rounded-xl bg-white/5 p-3">
            <p className="truncate">{item.modelName} · {item.prompt || (item.videoSettings?.options.upscale_factor
              ? item.videoSettings.options.upscale_factor + '×' : '')}</p>
            {item.status === 'failed' ? message(item.error ?? undefined) : item.status === 'succeeded' ? <>
              {item.resultUrl && <video className="max-h-44 w-full" controls preload="none" src={item.resultUrl} />}
              {t('orSaved')} {canvas && asset && <button className={link} onClick={() => {
                window.dispatchEvent(new CustomEvent<ProjectAssetInsertDetail>(PROJECT_ASSET_INSERT_EVENT, {
                  detail: { asset: { ...asset, projectId, mediaType: 'video' } },
                }));
                setOpen(false);
              }}>{t('orCanvas')}</button>}
            </> : <>
              <span role="status">{tracking.paused ? t('ovPaused') : tracking.retrying ? t('ovRetry') :
                item.status === 'pending' ? t('ovQueued') : t('orPending')}
                {tracking.progress != null && ' ' + tracking.progress + '%'}</span>{' '}
              <button className={link} onClick={async () => {
                try {
                  await apiJsonPost('/api/effects/status', { projectId, wmTaskId: item.id, paused: !tracking.paused });
                  await history.refetch();
                } catch { setError(t('orDeclined')); }
              }}>{tracking.paused ? t('ovResume') : t('ovPause')}</button>
            </>}
          </div>;
        })}
      </section>}
  </>;
  if (workspace.provider === 'openrouter' && !open) {
    return inline ? <InlineComposer title={t('orVideo')} busy={busy}>{form}</InlineComposer> : null;
  }
  return <Dialog open={open} onOpenChange={next => {
    if (next) initialized.current = true;
    if (next && !lock.current && !prompt && !ids.length && !positions.length && !Object.keys(options).length) {
      selectVideo(prefs.defaults.openrouter.video ?? prefix, false);
    }
    if (!lock.current) { setOpen(next); setReview(undefined); setError(''); }
  }}>
    <DialogTrigger disabled={!loaded} title={t('orVideo')} aria-label={t('orVideo')}
      className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/75 hover:text-white">
      <Video className="size-4" />
    </DialogTrigger>
    <DialogContent className="beat-product-shell max-h-[90vh] overflow-y-auto rounded-3xl border-white/10 bg-[#111214] text-sm text-white sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{t('orVideo')}</DialogTitle>
        <DialogDescription className="text-white/60">{t('ovIntro')}</DialogDescription>
      </DialogHeader>
      {form}
    </DialogContent>
  </Dialog>;
}
