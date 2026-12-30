import { useRef, useState } from 'react';
import { assetFirstGenerationRequestSchema, type AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';

// Paste only the asset-first request. Never accept prices, confirmation or an intent from an agent.
export function McpGenerationDraft({ projectId, mode, apply }: {
  projectId: string;
  mode: 'image' | 'video';
  apply: (draft: AssetFirstGenerationRequest) => void;
}) {
  const t = useTranslations('AppShell.header.apiConfig');
  const panel = useRef<HTMLDetailsElement>(null);
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  function load() {
    try {
      const draft = assetFirstGenerationRequestSchema.parse(JSON.parse(text));
      if (draft.projectId !== projectId || draft.mode !== mode ||
        !draft.modelId.startsWith('openrouter:' + mode + ':') ||
        draft.references.some(ref => ref.deliveryUrl !== undefined)) throw new Error();
      apply(draft);
      if (panel.current) panel.current.open = false;
      setInvalid(false);
      setText('');
    } catch {
      setInvalid(true);
    }
  }
  return <details ref={panel} className="space-y-2 text-xs">
    <summary className="cursor-pointer">{t('mcpDraft')}</summary>
    <textarea aria-label={t('mcpDraft')} value={text} maxLength={65536}
      className="block w-full rounded-lg border border-white/15 bg-[#202125] p-2 text-white"
      onChange={event => { setText(event.target.value); setInvalid(false); }} />
    <button type="button" disabled={!text.trim()} onClick={load}
      className="text-[#ff8b4d] disabled:opacity-50">{t('mcpLoad')}</button>
    {invalid && <p role="alert" className="text-amber-200">{t('mcpInvalid')}</p>}
  </details>;
}
