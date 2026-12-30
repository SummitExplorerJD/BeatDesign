import type { AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import type { PrecheckResponse } from '@/core/effects/client-api';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';

export type Review = PrecheckResponse & {
  generation: AssetFirstGenerationRequest;
  token: string;
  accepted?: boolean;
};

export function cannotSubmit(review?: Review) {
  return Boolean(review?.charge?.blocked || (review?.charge?.requiresConfirmation && !review.accepted));
}

export function ChargeSummary({ review, setReview }: { review: Review; setReview: (value: Review) => void }) {
  const t = useTranslations('AppShell.header.apiConfig');
  const { charge, estimatedCostUsd } = review;
  return <div className="space-y-2 rounded-xl border border-white/10 p-3 text-xs leading-5 text-white/75">
    <p className="break-all">{review.generation.modelId}</p>
    {charge && <p>{[charge.operation, charge.resolution, charge.duration, '× ' + charge.count].filter(Boolean).join(' · ')}</p>}
    <p className="text-amber-200">{estimatedCostUsd != null
      ? <>{t('ovEstimate')} ≈ USD {estimatedCostUsd}{charge?.unitUsd != null && <> · {t('buUnit')} ≈ USD {charge.unitUsd}</>}</>
      : t('orCost')}</p>
    {charge?.blocked ? <p role="alert" className="text-amber-200">{t('buBlocked')}</p>
      : charge?.requiresConfirmation && <label className="flex items-center gap-2">
        <input type="checkbox" checked={!!review.accepted} className="accent-[#ff7a33]"
          onChange={event => setReview({ ...review, accepted: event.target.checked })} />{t('buAccept')}
      </label>}
  </div>;
}
