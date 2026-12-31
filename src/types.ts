export type FactCategory =
  | 'location'
  | 'schedule'
  | 'money'
  | 'medicine'
  | 'preference'
  | 'general';

export type FactStatus = 'active' | 'superseded' | 'contested';

export interface FactMetadata {
  subject: string;
  attribute: string;
  value: string;
  speaker: string;
  category: FactCategory;
  allowedViewers: string[]; // ['*'] means all family members
  status: FactStatus;
  recordedAt: string;
  conflictGroupId?: string;
}

export interface StoredFact {
  id: string;
  content: string;
  metadata: FactMetadata;
}

export interface ConflictInfo {
  subject: string;
  attribute: string;
  claims: Array<{
    factId: string;
    speaker: string;
    value: string;
    recordedAt: string;
  }>;
}

export interface PendingConfirmation {
  token: string;
  kind: 'save_sensitive_fact' | 'resolve_conflict';
  summary: string;
  speaker: string;
  createdAt: string;
  payload: {
    subject: string;
    attribute: string;
    value: string;
    category: FactCategory;
    allowedViewers: string[];
    winningFactId?: string;
  };
}

export interface ForgetReceipt {
  receiptId: string;
  deletedFactIds: string[];
  subject: string;
  attribute?: string;
  requestedBy: string;
  deletedAt: string;
  remainingVisibleCount: number;
  verified: boolean;
}

export type SaveFactResult =
  | {
      outcome: 'saved';
      fact: StoredFact;
      supersededFactId?: string;
    }
  | {
      outcome: 'needs_confirmation';
      pending: PendingConfirmation;
      reason: string;
    }
  | {
      outcome: 'conflict_detected';
      newFact: StoredFact;
      conflict: ConflictInfo;
    }
  | {
      outcome: 'refused_secret';
      reason: string;
    };
