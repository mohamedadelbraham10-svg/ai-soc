import type { ImportProfile } from './imports.types.js';

export type ImportProfileDefinition = {
  id: ImportProfile;
  label: string;
  kind: 'network_flow' | 'security_event';
  requiredFields: readonly string[];
  optionalFields: readonly string[];
};

export const importProfiles: readonly ImportProfileDefinition[] = [
  {
    id: 'network-flow-v1',
    label: 'Flux réseau v1',
    kind: 'network_flow',
    requiredFields: ['timestamp', 'source_ip', 'destination_ip', 'protocol'],
    optionalFields: [
      'source_port',
      'destination_port',
      'bytes',
      'packets',
      'duration_ms',
    ],
  },
  {
    id: 'security-event-v1',
    label: 'Événement de sécurité v1',
    kind: 'security_event',
    requiredFields: ['timestamp', 'event_type', 'severity'],
    optionalFields: [
      'source_ip',
      'destination_ip',
      'protocol',
      'action',
      'message',
    ],
  },
];

export function getImportProfile(profile: ImportProfile): ImportProfileDefinition {
  const definition = importProfiles.find((candidate) => candidate.id === profile);
  if (!definition) throw new Error('Profil d’import non pris en charge.');
  return definition;
}
