import { SeverityBadge } from '../../components/badges';
import { Field, FieldList, FlowPath, Metric } from '../../components/details';
import { ActivityIcon, ClockIcon, DatabaseIcon } from '../../components/icons';
import { formatDateTimePrecise, formatDuration, formatFileSize, formatInteger } from '../../lib/format';
import type { EventRecord } from './eventsApi';

type Flow = { bytes?: number; packets?: number; durationMs?: number };

/** Volume et durée d'un flux, avec une conversion lisible des grandes valeurs. */
export function FlowMetrics({ flow }: { flow?: Flow }) {
  const { bytes, packets, durationMs } = flow ?? {};
  return (
    <dl className="grid gap-3 sm:grid-cols-3">
      <Metric hint={bytes !== undefined && bytes >= 1024 * 1024 ? `≈ ${formatFileSize(bytes)}` : null} icon={DatabaseIcon} label="Octets" value={typeof bytes === 'number' ? formatInteger(bytes) : null} />
      <Metric icon={ActivityIcon} label="Paquets" value={typeof packets === 'number' ? formatInteger(packets) : null} />
      <Metric hint={durationMs !== undefined && durationMs >= 1000 ? `${formatInteger(durationMs)} ms` : null} icon={ClockIcon} label="Durée" value={typeof durationMs === 'number' ? formatDuration(durationMs) : null} />
    </dl>
  );
}

/** Contenu d'un événement : trajet et mesures d'un flux, ou description d'un événement de sécurité. */
export function EventContent({ event }: { event: EventRecord }) {
  return (
    <div className="space-y-4">
      {event.kind === 'security_event' && (
        <FieldList>
          <Field label="Type d’événement">{event.event?.type ?? 'Non enregistré'}</Field>
          <Field label="Sévérité">{event.event?.severity ? <SeverityBadge severity={event.event.severity} /> : 'Non enregistrée'}</Field>
          {event.event?.action && <Field label="Action">{event.event.action}</Field>}
          {event.event?.message && <Field label="Message"><span className="whitespace-pre-wrap">{event.event.message}</span></Field>}
        </FieldList>
      )}
      {(event.kind === 'network_flow' || event.source || event.destination) && (
        <FlowPath destination={event.destination} protocol={event.protocol} source={event.source} />
      )}
      {event.kind === 'network_flow' && <FlowMetrics flow={event.flow} />}
    </div>
  );
}

/** Origine de l'enregistrement. */
export function EventTraceability({ event }: { event: EventRecord }) {
  return (
    <FieldList>
      <Field label="Observé le">{formatDateTimePrecise(event.observedAt)}</Field>
      <Field label="Reçu le">{formatDateTimePrecise(event.ingestedAt)}</Field>
      <Field label="Profil d’import">{event.profile}</Field>
      <Field label="Ligne du fichier">{event.recordNumber}</Field>
      <Field copy={event.id} label="Identifiant"><span className="break-all font-mono text-xs">{event.id}</span></Field>
      <Field copy={event.importId} label="Import"><span className="break-all font-mono text-xs">{event.importId}</span></Field>
    </FieldList>
  );
}
