import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { apiPost } from '@/lib/api-client';
import {
  initialPreferences, type GenerationPreferences, type PreferenceAction, type Preset,
} from '@/core/generation-providers/preferences';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';

const key = ['generation-preferences'] as const;
const initial = initialPreferences();
const send = (command: PreferenceAction) =>
  apiPost<GenerationPreferences>('/api/config/generation-preferences', command);

export function useGenerationPreferences() {
  const t = useTranslations('AppShell.header.apiConfig');
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key, queryFn: () => send({ action: 'read' }), retry: false, staleTime: 30_000,
  });
  const mutation = useMutation({
    scope: { id: 'generation-preferences' },
    mutationFn: send,
    onMutate: async () => { await client.cancelQueries({ queryKey: key }); },
    onSuccess: result => { client.setQueryData(key, result); },
    onError: () => toast.error(t('gpFailure')),
  });
  return { prefs: query.data ?? initial, loaded: !!query.data, error: query.isError,
    save: mutation.mutate, busy: mutation.isPending };
}

export type ModelChoice = { projectId: string; id: string; kind: 'image' | 'video' };
export function useModelChoice(projectId: string, choose: (choice: ModelChoice) => void) {
  const handler = useRef(choose);
  useEffect(() => { handler.current = choose; });
  useEffect(() => {
    function listener(event: Event) {
      const choice = (event as CustomEvent<ModelChoice>).detail;
      if (choice?.projectId === projectId) handler.current(choice);
    }
    window.addEventListener('beatdesign:pick-model', listener);
    return () => window.removeEventListener('beatdesign:pick-model', listener);
  }, [projectId]);
}

export function PresetControls({ id, preset, valid, apply }: {
  id: string; preset: Preset; valid: boolean; apply: (preset: Preset) => void;
}) {
  const { prefs, save, busy, loaded } = useGenerationPreferences();
  const t = useTranslations('AppShell.header.apiConfig');
  const saved = prefs.presets[id];
  const change = (value: Preset | null) => save({ action: 'preset', modelId: id, preset: value },
    { onSuccess: () => toast.success(t('saved')) });
  return <div className="space-y-1 text-xs">
    <div className="flex flex-wrap gap-3 text-[#ff8b4d]">
      <button type="button" className="disabled:opacity-40" disabled={!valid || busy || !loaded}
        onClick={() => change(preset)}>{t('gpSave')}</button>
      {saved && <>
        <button type="button" onClick={() => apply(saved)}>{t('gpApply')}</button>
        <button type="button" disabled={busy} onClick={() => change(null)}>{t('gpForget')}</button>
      </>}
    </div>
    <p className="text-white/55">{t('gpSafe')}</p>
  </div>;
}
