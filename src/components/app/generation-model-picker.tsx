import { useWorkspaceComposer } from './workspace-composer';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Eye, EyeOff, Star } from 'lucide-react';
import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import { catalogOperation, type Operation, type Provider } from '@/core/generation-providers/preferences';
import type { Catalog } from '@/core/generation-providers/openrouter/catalog';
import type { CatalogModel } from '@/core/generation-providers/openrouter/capabilities';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { apiPost } from '@/lib/api-client';
import { ModelDetails } from './openrouter-catalog';
import { useGenerationPreferences, type ModelChoice } from './generation-preferences';

const input = 'h-9 min-w-0 rounded-lg border border-white/15 bg-[#202125] px-2 text-xs text-white';
const link = 'text-xs font-medium text-[#ff8b4d] hover:underline disabled:opacity-40';
const providers = { beatapi: 'BeatAPI', openrouter: 'OpenRouter' };
type Row = {
  id: string; name: string; kind: 'image' | 'video'; maker: string; operation: Operation;
  inputs: string[]; available: boolean; details?: CatalogModel; summary?: string;
};

function manufacturer(id: string) {
  if (/^gpt-/.test(id)) return 'openai';
  if (/^(nano-banana|veo)/.test(id)) return 'google';
  if (/^seed/.test(id)) return 'bytedance';
  if (/^(wan-|happyhorse)/.test(id)) return 'alibaba';
  if (/^grok-/.test(id)) return 'xai';
  return id.split('-')[0];
}

function beatModels(): Row[] {
  return (['image', 'video'] as const).flatMap(kind =>
    getWorkspaceModelsByType(kind === 'image' ? 'ai-image' : 'ai-video').map(m => ({
      id: m.id, name: m.name, kind, operation: kind, available: m.available !== false,
      maker: manufacturer(m.id),
      inputs: ['text', ...(['image', 'video', 'audio'] as const).filter(k => m.mediaSchema?.[k].max)],
      summary: [m.supportedOutputQualities, m.supportedDurations, m.supportedAspectRatios]
        .map(a => a?.join(' · ')).filter(Boolean).join(' / '),
    })));
}

function routerRow(model: CatalogModel): Row {
  return { id: model.id, name: model.name, kind: model.kind, maker: model.upstreamModelId.split('/')[0],
    inputs: model.inputs, available: model.available, operation: catalogOperation(model), details: model };
}

export function GenerationModelPanel({ onChoose }: { onChoose?: (model: Row) => void }) {
  const t = useTranslations('AppShell.header.apiConfig');
  const { prefs, save, busy, loaded, error } = useGenerationPreferences();
  const workspace = useWorkspaceComposer();
  const [filter, setFilter] = useState<Provider>();
  const [term, setTerm] = useState('');
  const [operation, setOperation] = useState<Operation>('image');
  const [maker, setMaker] = useState('');
  const [inputType, setInputType] = useState('');
  const [view, setView] = useState('all');
  const [expanded, setExpanded] = useState('');
  const provider = filter ?? (onChoose && workspace.provider) ?? prefs.provider;
  const catalog = useQuery({
    queryKey: ['openrouter', 'catalog'], enabled: provider === 'openrouter', retry: false,
    queryFn: () => apiPost<Catalog>('/api/config/openrouter-catalog', { action: 'read' }),
  });
  const names = { image: t('catalogImage'), video: t('catalogVideo'), videoEdit: t('catalogEdit'), videoUpscale: t('catalogUpscale') };
  const rows = provider === 'beatapi' ? beatModels() : (catalog.data?.models ?? []).map(routerRow);
  const candidates = rows.filter(m => m.operation === operation);
  const makers = [...new Set(candidates.map(m => m.maker))].sort();
  const preferred = prefs.defaults[provider][operation];
  const current = candidates.find(m => m.id === preferred);
  const visible = candidates.filter(m =>
    (view === 'hidden' ? prefs.hidden.includes(m.id) : !prefs.hidden.includes(m.id)) &&
    (view !== 'favorites' || prefs.favorites.includes(m.id)) &&
    (!maker || m.maker === maker) && (!inputType || m.inputs.includes(inputType)) &&
    (m.name + ' ' + m.id).toLowerCase().includes(term.trim().toLowerCase()))
    .sort((a, b) => Number(prefs.favorites.includes(b.id)) - Number(prefs.favorites.includes(a.id)));
  function resetFilters() {
    setTerm(''); setInputType(''); setMaker(''); setView('all'); setExpanded('');
  }
  return <section className="space-y-3 text-xs text-white/75">
    <div className="grid grid-cols-2 gap-1 rounded-xl bg-black/25 p-1">
      {(Object.keys(providers) as Provider[]).map(id =>
        <button type="button" key={id} aria-pressed={provider === id} onClick={() => {
          setFilter(id); resetFilters();
          if (onChoose) workspace.choose(id, operation === 'image' ? 'image' : 'video');
          if (id === 'beatapi' && operation !== 'image' && operation !== 'video') setOperation('video');
        }} className="rounded-lg py-2 font-semibold aria-pressed:bg-white/10 aria-pressed:text-white">
          {providers[id]} {prefs.provider === id && <span aria-hidden className="text-[#ff8b4d]">●</span>}
        </button>)}
    </div>
    <div className="flex flex-wrap justify-between gap-2">
      <span>{t('gpDefaultProvider')} · {providers[prefs.provider]}</span>
      {provider !== prefs.provider && <button type="button" className={link} disabled={busy || !loaded}
        onClick={() => save({ action: 'provider', provider })}>{t('gpSetProvider')}</button>}
    </div>
    {error && <p role="alert" className="text-amber-300">{t('gpFailure')}</p>}
    <div className="grid grid-cols-2 gap-2">
      <select className={input} aria-label={t('ovOperation')} value={operation}
        onChange={e => { setOperation(e.target.value as Operation); resetFilters(); }}>
        {(Object.keys(names) as Operation[]).filter(op => provider === 'openrouter' || op === 'image' || op === 'video')
          .map(op => <option key={op} value={op}>{names[op]}</option>)}
      </select>
      <select className={input} aria-label={t('gpView')} value={view} onChange={e => setView(e.target.value)}>
        <option value="all">{t('gpVisible')}</option>
        <option value="favorites">{t('gpFavorites')}</option>
        <option value="hidden">{t('gpHidden')}</option>
      </select>
      <select className={input} aria-label={t('gpMaker')} value={maker} onChange={e => setMaker(e.target.value)}>
        <option value="">{t('gpMaker')}</option>
        {makers.map(m => <option key={m}>{m}</option>)}
      </select>
      <select className={input} aria-label={t('gpCapability')} value={inputType} onChange={e => setInputType(e.target.value)}>
        <option value="">{t('gpCapability')}</option>
        {['image', 'video', 'audio', 'text'].map(k => <option key={k} value={k}>{t('gpInput_' + k)}</option>)}
      </select>
      <input type="search" className={input + ' col-span-2'} aria-label={t('catalogSearch')} placeholder={t('catalogSearch')}
        value={term} onChange={e => setTerm(e.target.value)} />
    </div>
    {provider === 'openrouter' && (catalog.isLoading ? <p>{t('catalogLoading')}</p> :
      (catalog.isError || catalog.data?.sources.some(s => s.expired || s.failed)) &&
      <p className="text-amber-300">{t('orRefresh')}</p>)}
    {preferred && view === 'all' && !term && !maker && !inputType && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/5 p-3">
      <span className="break-all">{t('gpDefault')} · {current?.name ?? preferred}</span>
      {current?.available && !prefs.hidden.includes(preferred) ? onChoose &&
        <button type="button" className={link} onClick={() => onChoose(current)}>{t('gpUseDefault')}</button>
        : <span className="text-amber-300">{t('gpUnavailable')}</span>}
    </div>}
    <div className="max-h-[36vh] divide-y divide-white/10 overflow-auto [overflow-wrap:anywhere]">
      {!visible.length && <p className="py-3">{t('catalogEmpty')}</p>}
      {visible.map(m => {
        const favorite = prefs.favorites.includes(m.id);
        const hidden = prefs.hidden.includes(m.id);
        const model = m.details;
        return <div key={m.id} className="space-y-2 py-3">
          <div className="flex items-start gap-2">
            <button type="button" aria-label={t('gpFavorite') + ' · ' + m.name} aria-pressed={favorite}
              className="p-1 text-white/50 aria-pressed:text-[#ff8b4d]" disabled={busy || !loaded}
              onClick={() => save({ action: 'favorite', modelId: m.id, enabled: !favorite })}>
              <Star className="size-4" fill={favorite ? 'currentColor' : 'none'} />
            </button>
            <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={expanded === m.id}
              onClick={() => setExpanded(expanded === m.id ? '' : m.id)}>
              <span className="font-semibold text-white">{m.name} {preferred === m.id && '✓'}</span>
              <span className="block text-white/55">{model?.upstreamModelId ?? m.id}</span>
            </button>
            <button type="button" className="p-1" disabled={busy || !loaded} aria-label={(hidden ? t('gpShow') : t('gpHide')) + ' · ' + m.name}
              onClick={() => save({ action: 'hide', modelId: m.id, enabled: !hidden })}>
              {hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
            </button>
          </div>
          {!m.available && <p className="text-amber-300">{model?.reason === 'missing' ? t('catalogMissing') :
            model?.reason === 'pending' ? t('catalogPending') : t('catalogUnsupported')}</p>}
          {expanded === m.id && (model ? <ModelDetails model={model} autoRefresh={catalog.data?.policy?.autoRefresh ?? false} />
            : <p>{m.summary} · {t('catalogRates')} · {t('catalogUnknown')}</p>)}
          {m.available && !hidden && <div className="flex justify-end gap-4">
            {preferred !== m.id && <button type="button" className={link} disabled={busy || !loaded}
              onClick={() => save({ action: 'default', modelId: m.id, operation })}>{t('gpSetDefault')}</button>}
            {onChoose && <button type="button" className={link} onClick={() => onChoose(m)}>{t('gpUse')}</button>}
          </div>}
        </div>;
      })}
    </div>
  </section>;
}

export function GenerationModelPicker({ projectId }: { projectId: string }) {
  const t = useTranslations('AppShell.header.apiConfig');
  const { provider } = useWorkspaceComposer();
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger disabled={!provider} aria-label={t('gpTitle')} title={t('gpTitle')}
      className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2 text-xs text-white/80 hover:text-white">
      <span className="hidden lg:inline">{provider && providers[provider]}</span><ChevronDown className="size-4" />
    </DialogTrigger>
    <DialogContent className="beat-product-shell max-h-[90vh] overflow-y-auto rounded-3xl border-white/10 bg-[#111214] text-white sm:max-w-xl">
      <DialogHeader><DialogTitle>{t('gpTitle')}</DialogTitle><DialogDescription>{t('gpIntro')}</DialogDescription></DialogHeader>
      <GenerationModelPanel onChoose={model => {
        setOpen(false);
        window.dispatchEvent(new CustomEvent<ModelChoice>('beatdesign:pick-model', {
          detail: { projectId, id: model.id, kind: model.kind },
        }));
      }} />
    </DialogContent>
  </Dialog>;
}
