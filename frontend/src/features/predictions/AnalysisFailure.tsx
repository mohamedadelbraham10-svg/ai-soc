import { Notice } from '../../components/states';
import type { AnalysisFailureInfo } from './analysisFailureInfo';

/**
 * Message affiché sous le bouton « Analyser ». L'indisponibilité du service ML n'est connue qu'au
 * moment d'une analyse (aucune route de santé ML n'est exposée) : elle n'est jamais simulée ailleurs.
 */
export function AnalysisFailureNotice({ failure, className = 'mt-3' }: { failure: AnalysisFailureInfo; className?: string }) {
  return (
    <Notice className={className} tone="error">
      {failure.mlUnavailable && <strong className="font-semibold">Service d’analyse (API ML) indisponible. </strong>}
      {failure.message}
      {failure.mlUnavailable && ' L’événement n’a pas été analysé ; réessayez lorsque le service ML sera démarré.'}
    </Notice>
  );
}
