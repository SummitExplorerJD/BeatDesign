import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ChevronDown, ChevronUp } from 'lucide-react';
import type { Provider } from '@/core/generation-providers/preferences';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { useGenerationPreferences, useModelChoice } from './generation-preferences';

type Kind = 'image' | 'video';
type Draft = { modelId: string; prompt: string };
type CanvasForms = Partial<Record<Kind, Draft & {
  restore: (draft: Draft) => void;
  prepare: (operation: 'generate' | 'edit' | 'upscale') => Draft;
  connect: (ids: string[]) => void;
  busy: boolean;
}>> & { edit?: (draft: Draft) => void };
type Selection = {
  forms: RefObject<CanvasForms>;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  provider?: Provider;
  kind: Kind;
  choose: (provider: Provider, kind?: Kind) => void;
  target: HTMLDivElement | null;
  mount: (element: HTMLDivElement | null) => void;
};
const ComposerContext = createContext<Selection>({
  forms: { current: {} }, collapsed: false, setCollapsed: () => {},
  provider: 'beatapi', kind: 'image', choose: () => {}, target: null, mount: () => {},
});
export const useWorkspaceComposer = () => useContext(ComposerContext);

export function useCanvasForm(kind: Kind, canvas: boolean, form: NonNullable<CanvasForms[Kind]>) {
  const { forms, provider } = useWorkspaceComposer();
  useEffect(() => {
    if (!canvas) return;
    forms.current[kind] = form;
    return () => { delete forms.current[kind]; };
  }, [canvas, forms, kind, form]);
  const { prompt, modelId } = form;
  useEffect(() => {
    if (canvas && provider === 'openrouter') forms.current.edit?.({ prompt, modelId });
  }, [canvas, forms, prompt, modelId, provider]);
}

export function WorkspaceComposerProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const { prefs, loaded } = useGenerationPreferences();
  const [target, mount] = useState<HTMLDivElement | null>(null);
  const forms = useRef<CanvasForms>({});
  const [collapsed, setCollapsed] = useState(false);
  const [kind, setKind] = useState<Kind>('image');
  const [override, setOverride] = useState<Provider>();
  useEffect(() => { setOverride(undefined); }, [prefs.provider]);
  const choose = useCallback((provider: Provider, next?: Kind) => {
    setCollapsed(false);
    setOverride(provider);
    if (next) setKind(next);
  }, []);
  useModelChoice(projectId, ({ id, kind }) => {
    choose(id.startsWith('openrouter:') ? 'openrouter' : 'beatapi', kind);
  });
  return <ComposerContext.Provider value={{
    provider: loaded ? override ?? prefs.provider : undefined, kind, choose, target, mount, forms, collapsed, setCollapsed,
  }}>{children}</ComposerContext.Provider>;
}

export function ComposerSlot({ canvas = false }: { canvas?: boolean }) {
  const { mount, provider } = useWorkspaceComposer();
  const { error } = useGenerationPreferences();
  const t = useTranslations('AppShell.header.apiConfig');
  if (provider === 'beatapi') return null;
  return <div ref={mount} className={canvas
    ? 'pointer-events-none absolute inset-x-3 bottom-3 z-30 mx-auto max-w-3xl sm:inset-x-20 [&>section[data-collapsed=true]]:mb-16'
    : 'relative z-20 mx-auto w-full max-w-[1240px] px-3 pb-4 sm:px-6'}>
    {error && !provider && <p role="alert">{t('gpFailure')}</p>}
  </div>;
}

export function InlineComposer({ title, children, busy }: { title: string; children: ReactNode; busy: boolean }) {
  const { target, kind, choose, collapsed, setCollapsed } = useWorkspaceComposer();
  const t = useTranslations('AppShell.header.apiConfig');
  const bodyId = useId();
  const toggleLabel = t(collapsed ? 'orExpand' : 'orMinimize');
  if (!target) return null;
  return createPortal(<section aria-label={title} data-collapsed={collapsed}
    className={`pointer-events-auto mx-auto flex max-h-[55dvh] flex-col border border-white/15 bg-[#17181b] text-sm text-white shadow-2xl ${
      collapsed ? 'w-fit max-w-full rounded-full' : 'rounded-3xl'
    }`}>
    <div className={collapsed ? 'p-1' : 'flex shrink-0 items-center gap-1 px-3 py-2 text-xs sm:gap-2'}>
      {!collapsed && <span className="mr-1 hidden font-semibold text-white/75 sm:inline">OpenRouter</span>}
      {!collapsed && (['image', 'video'] as const).map(type =>
        <button type="button" key={type} aria-pressed={kind === type} disabled={busy}
          className="rounded-full border border-white/10 px-3 py-1.5 text-white/60 aria-pressed:bg-white/10 aria-pressed:text-white"
          onClick={() => choose('openrouter', type)}>
          {t(type === 'image' ? 'catalogImage' : 'catalogVideo')}
        </button>)}
      <button type="button" aria-expanded={!collapsed} aria-controls={bodyId}
        aria-label={toggleLabel} title={toggleLabel} onClick={() => setCollapsed(!collapsed)}
        className="ml-auto flex h-9 min-w-9 items-center justify-center gap-2 rounded-full px-2 text-xs font-medium text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-[#ff7a33]">
        {collapsed && <span className="pl-1">{title}</span>}
        {collapsed ? <ChevronUp aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}
      </button>
    </div>
    <div id={bodyId} hidden={collapsed} className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4">
      {children}
    </div>
  </section>, target);
}

export function ReviewArrow() {
  const t = useTranslations('AppShell.header.apiConfig');
  return <span title={t('orReview')} className="flex size-9 items-center justify-center rounded-full bg-[#ff7a33] text-black">
    <ArrowUp aria-hidden className="size-5" /><span className="sr-only">{t('orReview')}</span>
  </span>;
}
