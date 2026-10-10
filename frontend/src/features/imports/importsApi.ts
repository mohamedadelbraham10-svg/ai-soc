import { apiRequest } from '../../lib/api';

export type ImportFormat = 'csv' | 'jsonl';
export type ImportProfile = 'network-flow-v1' | 'security-event-v1';
export type ImportStatus = 'processing' | 'completed' | 'completed_with_errors' | 'failed';

export type ImportProfileDescription = {
  id: ImportProfile;
  label: string;
  kind: 'network_flow' | 'security_event';
  requiredFields: string[];
  optionalFields: string[];
};

export type ImportErrorSummary = {
  recordNumber?: number;
  lineNumber?: number;
  field?: string;
  code: string;
  message: string;
};

export type ImportRecord = {
  id: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  logicalName: string;
  format: ImportFormat;
  profile: ImportProfile;
  status: ImportStatus;
  recordCount: number;
  acceptedCount: number;
  rejectedCount: number;
  errorCount: number;
  errors: ImportErrorSummary[];
  errorsTruncated: boolean;
  fileSizeBytes: number;
};

export type ImportPageResult = {
  imports: ImportRecord[];
  nextCursor: string | null;
};

export async function fetchImportProfiles(): Promise<ImportProfileDescription[]> {
  const response = await apiRequest<{ profiles: ImportProfileDescription[] }>('/imports/profiles');
  return response.profiles;
}

export function fetchImports(before?: string): Promise<ImportPageResult> {
  const query = new URLSearchParams({ limit: '20' });
  if (before) query.set('before', before);
  return apiRequest<ImportPageResult>(`/imports?${query.toString()}`);
}

export function uploadImport(input: {
  logicalName: string;
  format: ImportFormat;
  profile: ImportProfile;
  file: File;
}): Promise<{ import: ImportRecord }> {
  const query = new URLSearchParams({
    logicalName: input.logicalName,
    format: input.format,
    profile: input.profile,
  });
  const form = new FormData();
  form.append('file', input.file, input.file.name);
  return apiRequest<{ import: ImportRecord }>(`/imports?${query.toString()}`, {
    method: 'POST',
    body: form,
  });
}
