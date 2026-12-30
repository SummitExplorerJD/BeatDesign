import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UsageReport } from '@/core/generation-providers/openrouter/budget';
import { amount, usd } from '@/core/generation-providers/openrouter/pricing';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { apiPost } from '@/lib/api-client';

const path = '/api/config/generation-usage';
const queryKey = ['generation-usage'];
const field = 'mt-1 block h-8 w-full rounded-lg border border-white/15 bg-[#18191b] px-2 text-white';
const button = 'rounded-lg border border-white/15 px-3 py-2 hover:bg-white/10 disabled:opacity-50';

export function UsagePanel() {
  const t = useTranslations('AppShell.header.apiConfig');
  const client = useQueryClient();
  const query = useQuery({ queryKey, queryFn: () => apiPost<UsageReport>(path, { action: 'read' }),
    refetchOnWindowFocus: false, retry: false });
  const save = useMutation({
    mutationFn: (data: Pick<UsageReport, 'settings' | 'revision'>) =>
      apiPost<UsageReport>(path, { action: 'save', ...data }),
    onSuccess: data => client.setQueryData(queryKey, data),
  });
  const [draft, setDraft] = useState<Pick<UsageReport, 'settings' | 'revision'>>();
  const [projectId, selectProject] = useState('');
  const [filters, setFilters] = useState({ provider: '', model: '', operation: '', date: '' });
  const data = query.data;
  if (!data) return <p className="p-5 text-sm">{query.isError ? t('buError') : t('orPending')}</p>;
  const { settings, revision } = draft ?? data;
  const change = (patch: Partial<typeof settings>) => {
    save.reset();
    setDraft({ settings: { ...settings, ...patch }, revision });
  };
  const rows = data.rows.filter(row => (!projectId || row.projectId === projectId) &&
    (!filters.date || row.date.startsWith(filters.date)) &&
    (!filters.provider || filters.provider === row.provider) &&
    (!filters.model || filters.model === row.model) &&
    (!filters.operation || filters.operation === row.operation));
  const projectNames = new Map(data.projects.map(p => [p.id, p.name]));
  const format = (value: string | null) => value === null ? t('buUnknown') : 'USD ' + value;
  const subtotal = (values: (string | null)[]) => {
    const known = values.filter((v): v is string => v !== null);
    const total = known.reduce((sum, value) => sum + amount(value)!, 0n);
    return [known.length ? format(usd(total)) : '', values.length > known.length
      ? (values.length - known.length) + ' × ' + t('buUnknown') : ''].filter(Boolean).join(' + ') || '—';
  };
  const select = (label: string, value: string, options: string[], update: (s: string) => void) =>
    <label key={label} className="min-w-0">{label}<select className={field} value={value} onChange={e => update(e.target.value)}>
      <option value="">{t('buAny')}</option>
      {Array.from(new Set(options.filter(Boolean))).map(id =>
        <option key={id} value={id}>{projectNames.get(id) ?? id}</option>)}
    </select></label>;
  return <div className="space-y-4 p-5 text-xs leading-5 text-white/75">
    {select(t('buProject'), projectId, [...projectNames.keys()], selectProject)}
    <fieldset disabled={save.isPending} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        {(['monthly', 'maximum'] as const).map(key => <label key={key}>
          {key === 'monthly' ? t('buMonthly') : t('buMaximum')}
          <input className={field} inputMode="decimal" value={settings[key] ?? ''}
            onChange={e => change({ [key]: e.target.value || null })} />
        </label>)}
        {projectId && <label className="col-span-2">{t('buProjectCap')}
          <input className={field} inputMode="decimal" value={settings.projects[projectId] ?? ''}
            onChange={e => change({ projects: { ...settings.projects, [projectId]: e.target.value || null } })} />
        </label>}
      </div>
      <label className="flex items-center gap-2"><input className="accent-[#ff7a33]" type="checkbox"
        checked={settings.confirm} onChange={e => change({ confirm: e.target.checked })} />{t('buConfirm')}</label>
      <div className="flex items-center gap-3">
        <button className={button + ' text-[#ff8b4d]'} disabled={!draft} onClick={() => draft &&
          save.mutate(draft, { onSuccess: () => setDraft(undefined) })}>{t('buSave')}</button>
        <button className={button} onClick={() => { setDraft(undefined); save.reset(); void query.refetch(); }}>{t('buRefresh')}</button>
        {save.isSuccess && <span role="status">{t('buSaved')}</span>}
      </div>
      {(save.isError || query.isError) && <p role="alert" className="text-amber-200">{t('buError')}</p>}
    </fieldset>
    <h3 className="border-t border-white/10 pt-3 text-sm font-semibold text-white">{t('buHistory')} · {rows.length}</h3>
    <div className="grid grid-cols-2 gap-3">
      {(['provider', 'model', 'operation'] as const).map(key =>
        select(key === 'provider' ? t('buProvider') : key === 'model' ? t('buModel') : t('buOperation'),
          filters[key], data.rows.map(row => row[key]), value => setFilters({ ...filters, [key]: value })))}
      <label>{t('buDate')}<input className={field + ' [color-scheme:dark]'} type="date" value={filters.date}
        onChange={e => setFilters({ ...filters, date: e.target.value })} /></label>
    </div>
    {!rows.length ? <p>{t('buEmpty')}</p> : <div className="tabular-nums">
      <p>{t('buActual')} · {subtotal(rows.map(r => r.actual))}</p>
      <p>{t('buReserved')} · {subtotal(rows.filter(r => r.reserved).map(r => r.estimated))}</p>
    </div>}
    {rows.map(row => <details key={row.id} className="break-words border-t border-white/10 pt-2">
      <summary className="cursor-pointer">
        {row.date.slice(0, 10)} · {row.provider} · {row.operation} · {row.status}
        <div className="break-all text-white">{row.model} {row.endpoint}</div>
        {t('ovEstimate')} · {format(row.estimated)} · {t('buActual')} · {format(row.actual)}
      </summary>
      <p>{projectNames.get(row.projectId ?? '')} · {row.projectId} · {row.date}</p>
      <p className="break-all">{[row.id, row.remote, row.generationId].filter(Boolean).join(' · ')}</p>
      {Object.entries(row.usage).map(([key, value]) => <p key={key}>{key} · {value}</p>)}
    </details>)}
  </div>;
}
