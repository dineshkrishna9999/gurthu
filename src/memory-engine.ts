import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createBitemporalEnvelope,
  FileMemoryStore,
  verifiablyDeleteMemories,
  type MemoryRecord,
} from '@future-agi/omega-memory';
import {
  createMemoryWriteGate,
} from '@future-agi/omega-memory/guards';
import type {
  ConflictInfo,
  FactCategory,
  FactMetadata,
  ForgetReceipt,
  PendingConfirmation,
  SaveFactResult,
  StoredFact,
} from './types.ts';

const SECRET_PATTERNS = [
  /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/, // card numbers
  /(?:^|[\W_])(?:otp|pin|cvv|password|passcode|secret[\s_]*key|api[\s_]*key)(?:$|[\W_])/i,
];

function norm(s: string): string {
  return s.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

const ATTRIBUTE_SYNONYMS: Record<string, string> = {
  day: 'date',
  date: 'date',
  day_of_week: 'date',
  when: 'date',
  place: 'location',
  spot: 'location',
  where: 'location',
  location: 'location',
  balance: 'remaining_amount',
  remaining: 'remaining_amount',
  remaining_amount: 'remaining_amount',
  amount_left: 'remaining_amount',
  left: 'remaining_amount',
  returned: 'amount_returned',
  paid_back: 'amount_returned',
  amount_returned: 'amount_returned',
};

function canonicalAttribute(attr: string): string {
  const key = norm(attr).replace(/\s+/g, '_');
  return ATTRIBUTE_SYNONYMS[key] ?? norm(attr);
}

function normalizeViewerList(viewers: string[] | undefined, speaker: string): string[] {
  if (!viewers || viewers.length === 0) return ['*'];
  const cleaned = viewers.map(norm).filter(Boolean);
  if (cleaned.includes('*') || cleaned.includes('all') || cleaned.includes('family')) {
    return ['*'];
  }
  const set = new Set(cleaned);
  set.add(norm(speaker));
  return [...set];
}

function toStoredFact(record: MemoryRecord): StoredFact | null {
  const m = record.metadata as Partial<FactMetadata> | undefined;
  if (!m || !m.subject || !m.attribute || !m.value || !m.speaker) {
    return null;
  }
  return {
    id: record.id,
    content: record.content,
    metadata: {
      subject: String(m.subject),
      attribute: String(m.attribute),
      value: String(m.value),
      speaker: String(m.speaker),
      category: (m.category as FactCategory) ?? 'general',
      allowedViewers: Array.isArray(m.allowedViewers) ? m.allowedViewers.map(String) : ['*'],
      status: (m.status as FactMetadata['status']) ?? 'active',
      recordedAt: String(m.recordedAt ?? record.createdAt ?? new Date().toISOString()),
      ...(m.conflictGroupId ? { conflictGroupId: String(m.conflictGroupId) } : {}),
    },
  };
}

export class FamilyMemoryEngine {
  readonly store: FileMemoryStore;
  private readonly writeGate = createMemoryWriteGate();
  private readonly pending = new Map<string, PendingConfirmation>();
  private readonly receipts: ForgetReceipt[] = [];
  private readonly familyScope = { scope: 'workspace' as const, workspaceId: 'family-gurthu' };

  constructor(filePath: string) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    this.store = new FileMemoryStore(filePath);
  }

  /**
   * Code-enforced permission check. Never delegated to the LLM prompt.
   */
  canView(fact: StoredFact, requester: string): boolean {
    const req = norm(requester);
    const viewers = fact.metadata.allowedViewers.map(norm);
    return viewers.includes('*') || viewers.includes(req) || norm(fact.metadata.speaker) === req;
  }

  private isSecret(text: string): boolean {
    const screened = this.writeGate.screen({
      scope: {
        protocol: 'omega-memory-scope-ref/v0',
        id: 'family-gurthu',
        scope: 'workspace',
        workspaceId: 'family-gurthu',
      },
      content: { text },
    });
    if (screened.blocked || screened.findings.length > 0) return true;
    return SECRET_PATTERNS.some((re) => re.test(text));
  }

  private formatContent(meta: FactMetadata): string {
    return `${meta.subject} (${meta.attribute}): ${meta.value} [told by ${meta.speaker} on ${meta.recordedAt.slice(0, 10)}]`;
  }

  async allFacts(): Promise<StoredFact[]> {
    const records = await this.store.list('workspace');
    return records.map(toStoredFact).filter((f): f is StoredFact => f !== null);
  }

  async visibleFacts(requester: string, includeSuperseded = false): Promise<StoredFact[]> {
    const all = await this.allFacts();
    return all.filter(
      (f) =>
        this.canView(f, requester) &&
        (includeSuperseded || f.metadata.status !== 'superseded')
    );
  }

  async proposeSaveFact(input: {
    subject: string;
    attribute: string;
    value: string;
    speaker: string;
    category?: FactCategory;
    allowedViewers?: string[];
    confirmed?: boolean;
  }): Promise<SaveFactResult> {
    const rawCombined = `${input.subject} ${input.attribute} ${input.value}`;
    if (this.isSecret(rawCombined)) {
      return {
        outcome: 'refused_secret',
        reason: 'Refused to store passwords, PINs, OTPs, CVVs, or card numbers in family memory.',
      };
    }

    const category: FactCategory = input.category ?? 'general';
    const hasExplicitViewers = input.allowedViewers !== undefined && input.allowedViewers.length > 0;
    const allowedViewers = normalizeViewerList(input.allowedViewers, input.speaker);
    const subject = norm(input.subject);
    const attribute = canonicalAttribute(input.attribute);
    const value = input.value.trim();
    const speaker = norm(input.speaker);

    // Human-in-the-loop approval required for money or medicine updates
    if ((category === 'money' || category === 'medicine') && !input.confirmed) {
      const token = `cfm_${crypto.randomBytes(4).toString('hex')}`;
      const pending: PendingConfirmation = {
        token,
        kind: 'save_sensitive_fact',
        summary: `Save ${category} fact: "${subject}" (${attribute}) = "${value}" [told by ${speaker}]`,
        speaker,
        createdAt: new Date().toISOString(),
        payload: {
          subject,
          attribute,
          value,
          category,
          allowedViewers,
        },
      };
      this.pending.set(token, pending);
      return {
        outcome: 'needs_confirmation',
        pending,
        reason: `Changes to ${category} facts require explicit confirmation before saving.`,
      };
    }

    return this.commitSaveFact({
      subject,
      attribute,
      value,
      speaker,
      category,
      allowedViewers,
      hasExplicitViewers,
    });
  }

  private async commitSaveFact(input: {
    subject: string;
    attribute: string;
    value: string;
    speaker: string;
    category: FactCategory;
    allowedViewers: string[];
    hasExplicitViewers?: boolean;
  }): Promise<SaveFactResult> {
    const all = await this.allFacts();

    // B1: Match strictly by canonical (subject, attribute) so distinct attributes (e.g. day vs time) never overwrite each other
    const matching = all.filter(
      (f) =>
        f.metadata.status !== 'superseded' &&
        norm(f.metadata.subject) === input.subject &&
        canonicalAttribute(f.metadata.attribute) === input.attribute &&
        this.canView(f, input.speaker)
    );

    const sameSpeakerOld = matching.find((f) => norm(f.metadata.speaker) === input.speaker);
    const otherSpeakerFacts = matching.filter((f) => norm(f.metadata.speaker) !== input.speaker);

    // B1 (privacy inheritance): if speaker updates their own fact without specifying new audience, keep existing allowlist
    const effectiveViewers =
      sameSpeakerOld && !input.hasExplicitViewers
        ? sameSpeakerOld.metadata.allowedViewers
        : input.allowedViewers;

    // B6: Ensure strictly increasing timestamp (> sameSpeakerOld.recordedAt) so bi-temporal interval is always valid
    const prevMs = sameSpeakerOld ? Date.parse(sameSpeakerOld.metadata.recordedAt) : 0;
    const now = new Date(Math.max(Date.now(), Number.isFinite(prevMs) ? prevMs + 1 : 0)).toISOString();

    // Insert the new fact first, and supersede this speaker's previous claim if present
    const meta: FactMetadata = {
      subject: input.subject,
      attribute: input.attribute,
      value: input.value,
      speaker: input.speaker,
      category: input.category,
      allowedViewers: effectiveViewers,
      status: 'active',
      recordedAt: now,
    };

    const created = await this.store.put({
      ...this.familyScope,
      kind: 'semantic',
      tags: ['family', input.category, `subject:${input.subject}`],
      importance: 0.85,
      content: this.formatContent(meta),
      metadata: { ...meta },
    });
    let newFact = toStoredFact(created)!;

    if (sameSpeakerOld) {
      await this.supersedeRecord(sameSpeakerOld, newFact.id, now);
    }

    // B2: Recompute conflict state across all remaining non-superseded claims for this (subject, attribute)
    const remainingClaims = [...otherSpeakerFacts, newFact];
    const distinctValues = new Set(remainingClaims.map((f) => norm(f.metadata.value)));

    if (distinctValues.size >= 2) {
      const groupId =
        otherSpeakerFacts.find((f) => f.metadata.conflictGroupId)?.metadata.conflictGroupId ??
        `cfl_${crypto.randomBytes(4).toString('hex')}`;

      const updatedClaims: StoredFact[] = [];
      for (const claim of remainingClaims) {
        if (claim.metadata.status !== 'contested' || claim.metadata.conflictGroupId !== groupId) {
          const updated = await this.updateFactMetadata(claim, {
            status: 'contested',
            conflictGroupId: groupId,
          });
          updatedClaims.push(updated);
          if (claim.id === newFact.id) newFact = updated;
        } else {
          updatedClaims.push(claim);
        }
      }

      return {
        outcome: 'conflict_detected',
        newFact,
        conflict: {
          subject: input.subject,
          attribute: input.attribute,
          claims: updatedClaims.map((f) => ({
            factId: f.id,
            speaker: f.metadata.speaker,
            value: f.metadata.value,
            recordedAt: f.metadata.recordedAt,
          })),
        },
      };
    }

    // All remaining claims agree on a single value: ensure any previously contested claim is marked active
    for (const claim of otherSpeakerFacts) {
      if (claim.metadata.status === 'contested') {
        await this.updateFactMetadata(claim, { status: 'active', conflictGroupId: undefined });
      }
    }

    return {
      outcome: 'saved',
      fact: newFact,
      ...(sameSpeakerOld ? { supersededFactId: sameSpeakerOld.id } : {}),
    };
  }

  private async updateFactMetadata(fact: StoredFact, patch: Partial<FactMetadata>): Promise<StoredFact> {
    const merged: FactMetadata = { ...fact.metadata, ...patch };
    if (merged.conflictGroupId === undefined) {
      delete merged.conflictGroupId;
    }
    await this.store.delete(fact.id);
    const created = await this.store.put({
      ...this.familyScope,
      kind: 'semantic',
      tags: ['family', merged.category, `subject:${merged.subject}`],
      importance: 0.9,
      content: this.formatContent(merged),
      metadata: { ...merged },
    });
    return toStoredFact(created)!;
  }

  private async supersedeRecord(oldFact: StoredFact, newId: string, now: string): Promise<void> {
    // B6: Validate temporal envelope before mutating storage
    const envelope = createBitemporalEnvelope({
      validFrom: oldFact.metadata.recordedAt,
      validTo: now,
      recordedAt: oldFact.metadata.recordedAt,
      invalidatedAt: now,
      supersededBy: newId,
    });
    const oldMeta: FactMetadata = { ...oldFact.metadata, status: 'superseded' };
    await this.store.delete(oldFact.id);
    const reStored = await this.store.put({
      ...this.familyScope,
      kind: 'semantic',
      tags: ['family', oldMeta.category, `subject:${oldMeta.subject}`, 'superseded'],
      importance: 0.4,
      content: this.formatContent(oldMeta),
      metadata: { ...oldMeta },
    });
    await this.store.applyTemporalEnvelope(reStored.id, envelope);
  }

  async confirmAction(token: string): Promise<{ ok: boolean; result?: SaveFactResult; error?: string }> {
    const item = this.pending.get(token);
    if (!item) {
      return { ok: false, error: `No pending confirmation found for token "${token}".` };
    }

    if (item.kind === 'save_sensitive_fact') {
      const result = await this.commitSaveFact({
        subject: item.payload.subject,
        attribute: item.payload.attribute,
        value: item.payload.value,
        speaker: item.speaker,
        category: item.payload.category,
        allowedViewers: item.payload.allowedViewers,
      });
      this.pending.delete(token);
      return { ok: true, result };
    }

    return { ok: false, error: 'Unsupported confirmation kind.' };
  }

  async resolveConflict(input: {
    subject: string;
    attribute: string;
    winningFactId: string;
    resolvedBy: string;
  }): Promise<{ ok: boolean; winningFact?: StoredFact; error?: string }> {
    const all = await this.allFacts();
    const subj = norm(input.subject);
    const attr = canonicalAttribute(input.attribute);
    const candidates = all.filter(
      (f) =>
        f.metadata.status === 'contested' &&
        norm(f.metadata.subject) === subj &&
        canonicalAttribute(f.metadata.attribute) === attr &&
        this.canView(f, input.resolvedBy)
    );
    const winner = candidates.find((f) => f.id === input.winningFactId);
    if (!winner) {
      return { ok: false, error: 'Winning fact not found among visible contested facts.' };
    }
    const now = new Date().toISOString();
    await this.updateFactMetadata(winner, { status: 'active', conflictGroupId: undefined });
    for (const loser of candidates) {
      if (loser.id !== winner.id) {
        await this.supersedeRecord(loser, winner.id, now);
      }
    }
    const refreshed = (await this.visibleFacts(input.resolvedBy)).find(
      (f) =>
        norm(f.metadata.subject) === subj &&
        canonicalAttribute(f.metadata.attribute) === attr &&
        f.metadata.status === 'active'
    );
    return { ok: true, winningFact: refreshed ?? winner };
  }

  async queryFacts(requester: string, queryText: string): Promise<{
    facts: StoredFact[];
    conflicts: ConflictInfo[];
  }> {
    const visible = await this.visibleFacts(requester, false);
    const trimmed = norm(queryText);
    const terms = trimmed
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter((t) => t.length > 1);

    let matched: StoredFact[];
    if (!trimmed) {
      matched = visible;
    } else if (terms.length === 0) {
      matched = [];
    } else {
      matched = visible.filter((f) => {
        const hay = norm(`${f.metadata.subject} ${f.metadata.attribute} ${f.metadata.value} ${f.metadata.category}`);
        return terms.some((t) => hay.includes(t));
      });
    }

    // B3: Expand any matched contested record to its full visible conflict group
    const contestedKeys = new Set(
      matched
        .filter((f) => f.metadata.status === 'contested')
        .map((f) => `${norm(f.metadata.subject)}::${canonicalAttribute(f.metadata.attribute)}`)
    );
    if (contestedKeys.size > 0) {
      const seenIds = new Set(matched.map((f) => f.id));
      for (const f of visible) {
        if (f.metadata.status !== 'contested' || seenIds.has(f.id)) continue;
        const key = `${norm(f.metadata.subject)}::${canonicalAttribute(f.metadata.attribute)}`;
        if (contestedKeys.has(key)) {
          matched.push(f);
          seenIds.add(f.id);
        }
      }
    }

    const conflicts = this.groupConflicts(matched);
    return { facts: matched, conflicts };
  }

  async queryHistory(requester: string, subjectQuery: string): Promise<StoredFact[]> {
    const allVisible = await this.visibleFacts(requester, true);
    const q = norm(subjectQuery);
    return allVisible
      .filter((f) => {
        const hay = norm(`${f.metadata.subject} ${f.metadata.attribute}`);
        return hay.includes(q) || q.includes(norm(f.metadata.subject));
      })
      .sort((a, b) => a.metadata.recordedAt.localeCompare(b.metadata.recordedAt));
  }

  async forgetFact(requester: string, subjectQuery: string, attributeQuery?: string): Promise<ForgetReceipt | null> {
    const visible = await this.visibleFacts(requester, true);
    const subj = norm(subjectQuery);
    const attr = attributeQuery ? canonicalAttribute(attributeQuery) : undefined;

    // B3: Prefer exact subject match; only fall back to substring if it uniquely identifies 1 subject
    let targets = visible.filter((f) => {
      const sMatch = norm(f.metadata.subject) === subj;
      const aMatch = !attr || canonicalAttribute(f.metadata.attribute) === attr;
      return sMatch && aMatch;
    });

    if (targets.length === 0) {
      const fuzzy = visible.filter((f) => {
        const sMatch = norm(f.metadata.subject).includes(subj) || subj.includes(norm(f.metadata.subject));
        const aMatch = !attr || canonicalAttribute(f.metadata.attribute) === attr;
        return sMatch && aMatch;
      });
      const distinctSubjects = new Set(fuzzy.map((f) => norm(f.metadata.subject)));
      if (distinctSubjects.size === 1) {
        targets = fuzzy;
      }
    }

    // B4: Clear pending confirmations matching ANY resolved deletion target (or the raw query subject)
    const targetSubjects = new Set(targets.map((t) => norm(t.metadata.subject)));
    targetSubjects.add(subj);
    for (const [token, item] of this.pending.entries()) {
      const pSubj = norm(item.payload.subject);
      const pAttr = canonicalAttribute(item.payload.attribute);
      if (targetSubjects.has(pSubj) && (!attr || pAttr === attr)) {
        this.pending.delete(token);
      }
    }

    if (targets.length === 0) return null;

    const targetIds = targets.map((t) => t.id);
    const omegaReceipts = await verifiablyDeleteMemories(this.store, targetIds);
    const deletedIds = omegaReceipts.filter((r) => r.deleted).map((r) => r.recordId);
    const physicallyGone =
      omegaReceipts.length === targetIds.length &&
      omegaReceipts.every((r) => r.deleted && !r.physicalResidual);
    if (!physicallyGone) {
      throw new Error(`Deletion incomplete for "${targets[0].metadata.subject}".`);
    }
    const allVerified = omegaReceipts.every((r) => r.verified);

    const remaining = await this.visibleFacts(requester, false);
    const receipt: ForgetReceipt = {
      receiptId: `rcpt_${crypto.randomBytes(4).toString('hex')}`,
      deletedFactIds: deletedIds,
      subject: targets[0].metadata.subject,
      ...(attr ? { attribute: attr } : {}),
      requestedBy: norm(requester),
      deletedAt: new Date().toISOString(),
      remainingVisibleCount: remaining.length,
      verified: allVerified,
    };
    this.receipts.push(receipt);
    return receipt;
  }

  listPending(requester?: string): PendingConfirmation[] {
    const items = [...this.pending.values()];
    if (!requester) return items;
    return items.filter((p) => norm(p.speaker) === norm(requester));
  }

  listReceipts(): ForgetReceipt[] {
    return [...this.receipts];
  }

  getConflicts(facts: StoredFact[]): ConflictInfo[] {
    return this.groupConflicts(facts);
  }

  private groupConflicts(facts: StoredFact[]): ConflictInfo[] {
    const map = new Map<string, StoredFact[]>();
    for (const f of facts) {
      if (f.metadata.status !== 'contested') continue;
      const key = `${norm(f.metadata.subject)}::${canonicalAttribute(f.metadata.attribute)}`;
      const arr = map.get(key) ?? [];
      arr.push(f);
      map.set(key, arr);
    }
    const out: ConflictInfo[] = [];
    for (const arr of map.values()) {
      if (arr.length < 2) continue;
      out.push({
        subject: arr[0].metadata.subject,
        attribute: arr[0].metadata.attribute,
        claims: arr.map((f) => ({
          factId: f.id,
          speaker: f.metadata.speaker,
          value: f.metadata.value,
          recordedAt: f.metadata.recordedAt,
        })),
      });
    }
    return out;
  }
}
