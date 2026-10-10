import type { ObjectId } from 'mongodb';

export type ImportFormat = 'csv' | 'jsonl';
export type ImportProfile = 'network-flow-v1' | 'security-event-v1';
export type ImportStatus =
  | 'processing'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

export type ImportErrorSummary = {
  recordNumber?: number;
  lineNumber?: number;
  field?: string;
  code: string;
  message: string;
};

export type ImportDocument = {
  _id: ObjectId;
  createdBy: ObjectId;
  createdAt: Date;
  updatedAt: Date;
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
  cleanupPending: boolean;
};

export type NormalizedNetworkEvent = {
  _id: ObjectId;
  importId: ObjectId;
  recordNumber: number;
  profile: ImportProfile;
  kind: 'network_flow' | 'security_event';
  observedAt: Date;
  source?: { ip: string; port?: number };
  destination?: { ip: string; port?: number };
  protocol?: 'tcp' | 'udp' | 'icmp' | 'icmpv6' | 'other';
  flow?: { bytes?: number; packets?: number; durationMs?: number };
  event?: {
    type?: string;
    severity?: 'info' | 'low' | 'medium' | 'high' | 'critical';
    action?: string;
    message?: string;
  };
  ingestedAt: Date;
};

export type CsvRecord = Record<string, string>;
