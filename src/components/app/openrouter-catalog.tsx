import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Catalog, ImagePrices } from '@/core/generation-providers/openrouter/catalog';
import type { CatalogModel } from '@/core/generation-providers/openrouter/capabilities';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { apiPost } from '@/lib/api-client';
import { useGenerationPreferences } from './generation-preferences';

const path = '/api/config/openrouter-catalog';
const catalogKey = ['openrouter', 'catalog'] as const;
const actionClass = 'text-xs font-semibold text-[#ff8b4d] hover:text-[#ffa26b] disabled:opacity-50';
const warningClass = 'text-xs text-amber-300';
const label = (key: string) => key.replaceAll('_', ' ');

function Constraints({ entries }: { entries: Record<string, {
  type?: string; values?: (string | number | boolean)[]; min?: number; max?: number;
  value?: number; unit?: string; min_edge?: number; max_pixels?: number;
}> }) {
  return Object.entries(entries).map(([name, rule]) => {
    const values = rule.values?.join(' · ') ?? rule.value ??
      (rule.min !== undefined || rule.max !== undefined
        ? `${rule.min ?? '…'} – ${rule.max ?? '…'}` : rule.type);
    return (
      <div key={name}>
        <span className="text-white/55">{label(name)} </span>
        {values} {rule.unit}
        {rule.min_edge !== undefined && ` · ≥ ${rule.min_edge}px`}
        {rule.max_pixels !== undefined && ` · ≤ ${rule.max_pixels}px`}
      </div>
    );
  });
}

function ImageRates({ id, autoRefresh }: { id: string; autoRefresh: boolean }) {
  const t = useTranslations('AppShell.header.apiConfig');
  const client = useQueryClient();
  const key = ['openrouter', 'prices', id];
  const read = (force: boolean) => apiPost<ImagePrices>(path, { action: 'prices', id, force });
  const prices = useQuery({
    queryKey: key, queryFn: () => read(false), retry: false,
    refetchInterval: autoRefresh ? 60_000 : false,
  });
  const refresh = useMutation({
    mutationFn: () => read(true),
    onSuccess: data => { client.setQueryData(key, data); },
  });
  const result = prices.data;
  const snapshot = result?.snapshot;
  return (
    <div className="space-y-2">
      <button type="button" className={actionClass} disabled={refresh.isPending || prices.isFetching}
        onClick={() => refresh.mutate()}>{t('catalogPricesRefresh')}</button>
      {prices.isLoading && <p>{t('catalogLoading')}</p>}
      {(result?.failed || prices.isError || refresh.isError) && <p className={warningClass}>{t('catalogError')}</p>}
      {snapshot && <p>{t('catalogChecked')} · {new Date(snapshot.updatedAt).toLocaleString()}</p>}
      {result?.expired && snapshot && <p className={warningClass}>{t('catalogStale')}</p>}
      {!prices.isLoading && !snapshot?.data.endpoints.length && <p>{t('catalogUnknown')}</p>}
      {snapshot?.data.endpoints.map((endpoint, index) => (
        <div key={index} className="space-y-1 border-t border-white/10 pt-2">
          <strong>{endpoint.provider_name}</strong>
          {!!endpoint.pricing?.length && endpoint.pricing.every(p => /^0(?:\.0+)?$/.test(p.cost_usd)) && <p>{t('gpZero')}</p>}
          {endpoint.pricing?.length ? endpoint.pricing.map((price, i) => (
            <div key={i}>{label(price.billable)} {price.variant && label(price.variant)} ·
              {' '}${price.cost_usd} / {label(price.unit)}</div>
          )) : <p>{t('catalogUnknown')}</p>}
          <Constraints entries={endpoint.supported_parameters} />
          {endpoint.input_image_role && <p>{t('catalogReferences')} · {label(endpoint.input_image_role)}</p>}
          {!!endpoint.allowed_passthrough_parameters?.length && <p>{t('catalogExtra')} · {endpoint.allowed_passthrough_parameters.map(label).join(', ')}</p>}
        </div>
      ))}
    </div>
  );
}

export function ModelDetails({ model, autoRefresh }: { model: CatalogModel; autoRefresh: boolean }) {
  const t = useTranslations('AppShell.header.apiConfig');
  return (
    <div className="space-y-2 rounded-xl bg-black/20 p-3 text-xs leading-5 text-white/80">
      <p className={model.available ? 'text-white' : warningClass}>{model.available ? (model.kind === 'video' ? t('orVideo') : t('orAvailable')) : model.reason === 'missing' ? t('catalogMissing')
        : model.reason === 'unsupported' ? t('catalogUnsupported') : t('catalogPending')}</p>
      {model.rates?.length > 0 && model.rates.every(rate => rate.usd !== null && /^0(?:\.0+)?$/.test(rate.usd)) &&
        <p>{t('gpZero')}</p>}
      <p>{t('catalogInputs')} · {model.inputs.join(', ')}</p>
      {!!model.required.length && <p>{t('catalogRequired')} · {model.required.join(', ')}</p>}
      {!!model.frames.length && <p>{t('catalogFrames')} · {model.frames.map(label).join(', ')}</p>}
      {Object.entries(model.referenceSchema).map(([type, rules]) => Object.keys(rules).length > 0 && (
        <div key={type}>
          <strong>{t('catalogReferences')} · {type}</strong>
          <Constraints entries={rules} />
        </div>
      ))}
      <Constraints entries={model.parameterSchema} />
      {!!model.extraParameters.length && <p>{t('catalogExtra')} · {model.extraParameters.map(label).join(', ')}</p>}
      <h4 className="pt-2 font-semibold text-white">{t('catalogRates')}</h4>
      <p className="text-white/60">{t('catalogPriceNote')}</p>
      {model.kind === 'image' ? <ImageRates id={model.upstreamModelId} autoRefresh={autoRefresh} />
        : model.rates.length ? model.rates.map(rate => (
          <div key={rate.sku}>{label(rate.sku.replace('cents_per_', 'per_'))} ·
            {' '}{rate.usd === null ? t('catalogUnknown') : '$' + rate.usd}</div>
        )) : <p>{t('catalogUnknown')}</p>}
    </div>
  );
}

export function OpenRouterCatalog() {
  const { prefs } = useGenerationPreferences();
  const t = useTranslations('AppShell.header.apiConfig');
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const [selected, setSelected] = useState('');
  const [editingPolicy, setEditingPolicy] = useState<Catalog['policy']>();
  const query = useQuery({
    queryKey: catalogKey, enabled: open, retry: false,
    queryFn: () => apiPost<Catalog>(path, { action: 'read' }),
    refetchInterval: q => q.state.data?.policy.autoRefresh ? 60_000 : false,
  });
  const update = useMutation({
    mutationFn: (policy?: Catalog['policy']) => apiPost<Catalog>(path,
      policy ? { action: 'configure', policy } : { action: 'refresh' }),
    onSuccess: data => { client.setQueryData(catalogKey, data); },
    onSettled: () => setEditingPolicy(undefined),
  });
  function configure(policy: Catalog['policy']) {
    setEditingPolicy(policy);
    update.mutate(policy);
  }
  const catalog = query.data;
  const busy = update.isPending || query.isFetching;
  const search = term.trim().toLowerCase();
  const models = (catalog?.models.filter(m => (m.name + ' ' + m.upstreamModelId).toLowerCase().includes(search)) ?? [])
    .sort((a, b) => Number(prefs.favorites.includes(b.id)) - Number(prefs.favorites.includes(a.id)) || a.name.localeCompare(b.name));
  const missing = prefs.favorites.filter(id => id.startsWith('openrouter:') &&
    !catalog?.models.some(m => m.id === id && m.reason !== 'missing'));
  return (
    <section className="space-y-3 border-t border-white/10 pt-4 text-xs text-white/80">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between text-sm font-medium text-white">
        {t('catalogTitle')}<span aria-hidden>{open ? '−' : '+'}</span>
      </button>
      {open && <>
        <button type="button" disabled={busy} className={actionClass} onClick={() => update.mutate(undefined)}>
          {busy ? t('catalogLoading') : t('catalogRefresh')}
        </button>
        {(query.isError || update.isError || catalog?.sources.some(s => s.failed)) &&
          <p role="alert" className={warningClass}>{t('catalogError')}</p>}
        {catalog && <>
          <div className="space-y-2">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-[#ff7a33]" disabled={busy}
                checked={(editingPolicy ?? catalog.policy).autoRefresh}
                onChange={e => configure({ ...catalog.policy, autoRefresh: e.target.checked })} />
              {t('catalogAuto')}
            </label>
            <label className="flex items-center gap-2">
              {t('catalogHours')}
              <select className="rounded-md border border-white/15 bg-[#18191b] p-1" disabled={busy}
                value={(editingPolicy ?? catalog.policy).ttlHours}
                onChange={e => configure({ ...catalog.policy, ttlHours: Number(e.target.value) })}>
                {[1, 6, 12, 24, 48, 72, 168].map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
          </div>
          {catalog.sources.map(source => (
            <div key={source.kind} className="flex flex-wrap justify-between gap-1">
              <strong>{source.kind === 'image' ? t('catalogImage') : t('catalogVideo')} ·
                {' '}{catalog.models.filter(m => m.kind === source.kind && !m.missingSince).length}</strong>
              <span>{t('catalogChecked')} · {source.updatedAt ? new Date(source.updatedAt).toLocaleString() : '—'}</span>
              {source.updatedAt && source.expired && <span className={warningClass}>{t('catalogStale')}</span>}
            </div>
          ))}
          {!!missing.length && catalog.sources.every(s => s.updatedAt) &&
            <p className={warningClass}>{t('catalogMissing')} · {missing.map(id => id.split(':')[2]).join(', ')}</p>}
          <input type="search" className="h-9 w-full rounded-lg border border-white/15 bg-white/5 px-3"
            aria-label={t('catalogSearch')} placeholder={t('catalogSearch')}
            value={term} onChange={e => setTerm(e.target.value)} />
          <div className="max-h-80 divide-y divide-white/10 overflow-y-auto [overflow-wrap:anywhere]">
            {!models.length && <p>{t('catalogEmpty')}</p>}
            {models.map(model => (
              <div key={model.id}>
                <button type="button" className="w-full py-3 text-left hover:text-white"
                  aria-expanded={selected === model.id}
                  onClick={() => setSelected(selected === model.id ? '' : model.id)}>
                  {prefs.favorites.includes(model.id) && <span aria-label={t('gpFavorite')} className="text-[#ff8b4d]">★ </span>}
                  {model.name} · {model.kind === 'image' ? t('catalogImage') : t('catalogVideo')}
                  <span className="block text-white/55">{model.upstreamModelId}</span>
                  {!model.available && model.reason !== 'pending' && <span className={warningClass}>
                    {model.reason === 'missing' ? t('catalogMissing') : t('catalogUnsupported')}
                  </span>}
                </button>
                {selected === model.id && <ModelDetails model={model} autoRefresh={catalog.policy.autoRefresh} />}
              </div>
            ))}
          </div>
        </>}
      </>}
    </section>
  );
}
