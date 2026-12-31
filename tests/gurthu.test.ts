import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { runGurthuTurn, UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY } from '../src/agent.ts';
import { FamilyMemoryEngine } from '../src/memory-engine.ts';

function tempMemoryFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gurthu-test-'));
  return path.join(dir, 'memory.json');
}

test('Track 2: persists across sessions, updates with history, forgets with receipt', async () => {
  const file = tempMemoryFile();
  const engine1 = new FamilyMemoryEngine(file);

  const r1 = await engine1.proposeSaveFact({
    subject: 'land papers',
    attribute: 'location',
    value: 'steel almirah, top shelf',
    speaker: 'amma',
    category: 'location',
  });
  assert.equal(r1.outcome, 'saved');

  // Reload from disk in a brand new engine instance (new chat / restart)
  const engine2 = new FamilyMemoryEngine(file);
  const q1 = await engine2.queryFacts('ravi', 'where are the land papers');
  assert.equal(q1.facts.length, 1);
  assert.equal(q1.facts[0].metadata.value, 'steel almirah, top shelf');

  // Update the fact by same speaker -> supersedes old value
  const r2 = await engine2.proposeSaveFact({
    subject: 'land papers',
    attribute: 'location',
    value: 'bank locker',
    speaker: 'amma',
    category: 'location',
  });
  assert.equal(r2.outcome, 'saved');
  assert.ok(r2.supersededFactId);

  const q2 = await engine2.queryFacts('guest_unseen', 'land papers');
  assert.equal(q2.facts.length, 1);
  assert.equal(q2.facts[0].metadata.value, 'bank locker');

  // History check: old value preserved
  const hist = await engine2.queryHistory('amma', 'land papers');
  assert.equal(hist.length, 2);
  assert.equal(hist[0].metadata.value, 'steel almirah, top shelf');
  assert.equal(hist[0].metadata.status, 'superseded');
  assert.equal(hist[1].metadata.value, 'bank locker');

  // Add a second unrelated fact, then forget only land papers
  await engine2.proposeSaveFact({
    subject: 'house keys',
    attribute: 'location',
    value: 'hall hook',
    speaker: 'amma',
    category: 'location',
  });

  const receipt = await engine2.forgetFact('amma', 'land papers');
  assert.ok(receipt);
  assert.equal(receipt.deletedFactIds.length, 2);
  assert.equal(receipt.remainingVisibleCount, 1);

  const q3 = await engine2.queryFacts('amma', 'house keys');
  assert.equal(q3.facts.length, 1);
});

test('Differentiator: conflict detection between two family members and resolution', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  const first = await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'day',
    value: 'Friday',
    speaker: 'amma',
    category: 'schedule',
  });
  assert.equal(first.outcome, 'saved');

  const second = await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'day',
    value: 'Saturday',
    speaker: 'kiran',
    category: 'schedule',
  });
  assert.equal(second.outcome, 'conflict_detected');
  assert.equal(second.conflict.claims.length, 2);

  const q = await engine.queryFacts('ravi', 'family function');
  assert.equal(q.conflicts.length, 1);

  const winningId = second.conflict.claims.find((c) => c.speaker === 'amma')!.factId;
  const resolved = await engine.resolveConflict({
    subject: 'family function',
    attribute: 'day',
    winningFactId: winningId,
    resolvedBy: 'amma',
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.winningFact?.metadata.value, 'Friday');

  const after = await engine.queryFacts('ravi', 'family function');
  assert.equal(after.conflicts.length, 0);
  assert.equal(after.facts.length, 1);
});

test('Differentiator: code-enforced privacy + money/medicine confirmation + secret refusal', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  // Private fact: only amma and priya may see it
  await engine.proposeSaveFact({
    subject: 'birthday gift',
    attribute: 'location',
    value: 'wooden drawer',
    speaker: 'amma',
    category: 'location',
    allowedViewers: ['amma', 'priya'],
  });

  // Ravi (son) cannot see it
  const raviQ = await engine.queryFacts('ravi', 'birthday gift');
  assert.equal(raviQ.facts.length, 0);

  // Priya can see it
  const priyaQ = await engine.queryFacts('priya', 'birthday gift');
  assert.equal(priyaQ.facts.length, 1);

  // Money fact requires confirmation before saving
  const moneyAttempt = await engine.proposeSaveFact({
    subject: 'ramesh loan',
    attribute: 'remaining_amount',
    value: '3000 rupees left',
    speaker: 'amma',
    category: 'money',
  });
  assert.equal(moneyAttempt.outcome, 'needs_confirmation');
  assert.equal((await engine.visibleFacts('amma')).length, 1); // Not saved yet

  const confirmed = await engine.confirmAction(moneyAttempt.pending.token);
  assert.equal(confirmed.ok, true);
  assert.equal((await engine.visibleFacts('amma')).length, 2); // Now saved

  // Secret refusal
  const secretAttempt = await engine.proposeSaveFact({
    subject: 'atm card',
    attribute: 'pin',
    value: 'my pin is 4829',
    speaker: 'amma',
    category: 'general',
  });
  assert.equal(secretAttempt.outcome, 'refused_secret');
});

test('Agent anti-hallucination post-check enforces uniform reply when 0 facts returned', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());
  const model = scriptedModel({
    id: 'scripted-hallucinator',
    turns: [
      {
        toolCalls: [
          { id: 'call_1', name: 'query_memory', arguments: { query: 'secret' } },
        ],
      },
      // Simulate a misbehaving LLM trying to guess an answer when 0 facts were returned
      'I think the secret is in the kitchen.',
    ],
  });

  const out = await runGurthuTurn({
    engine,
    speaker: 'ravi',
    sessionId: 'test-session',
    message: 'What is the secret?',
    model: model.id,
    providers: [model],
  });

  assert.equal(out.guardrailTriggered, true);
  assert.equal(out.reply, UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY);
});

test('B1: distinct attributes on the same subject & category remain active without overwriting', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'day',
    value: 'Friday',
    speaker: 'amma',
    category: 'schedule',
  });
  await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'time',
    value: '6 PM',
    speaker: 'amma',
    category: 'schedule',
  });

  const visible = await engine.visibleFacts('amma');
  assert.equal(visible.length, 2);
  assert.ok(visible.some((f) => f.metadata.value === 'Friday'));
  assert.ok(visible.some((f) => f.metadata.value === '6 PM'));
});

test('B2: conflict persists when one speaker changes their claim to a third value', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'day',
    value: 'Friday',
    speaker: 'amma',
    category: 'schedule',
  });
  await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'date',
    value: 'Saturday',
    speaker: 'kiran',
    category: 'schedule',
  });
  const third = await engine.proposeSaveFact({
    subject: 'family function',
    attribute: 'day',
    value: 'Sunday',
    speaker: 'amma',
    category: 'schedule',
  });

  assert.equal(third.outcome, 'conflict_detected');
  const q = await engine.queryFacts('ravi', 'family function');
  assert.equal(q.conflicts.length, 1);
  const values = q.conflicts[0].claims.map((c) => c.value).sort();
  assert.deepEqual(values, ['Saturday', 'Sunday']);
});

test('B3: forgetting is exact-subject safe and clears matching pending confirmations', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  await engine.proposeSaveFact({
    subject: 'house keys',
    attribute: 'location',
    value: 'hall hook',
    speaker: 'amma',
    category: 'location',
  });
  await engine.proposeSaveFact({
    subject: 'house keys backup',
    attribute: 'location',
    value: 'drawer',
    speaker: 'amma',
    category: 'location',
  });
  await engine.proposeSaveFact({
    subject: 'house keys',
    attribute: 'deposit',
    value: '500 rupees',
    speaker: 'amma',
    category: 'money',
  });

  assert.equal(engine.listPending('amma').length, 1);
  const receipt = await engine.forgetFact('amma', 'house keys');
  assert.ok(receipt);
  assert.equal(engine.listPending('amma').length, 0);

  const remaining = await engine.visibleFacts('amma');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].metadata.subject, 'house keys backup');
});

test('Audit B1/B5/B6: private update inherits allowlist, access_pin refused, rapid updates succeed', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  // B1: private update without repeating allowedViewers keeps private allowlist
  await engine.proposeSaveFact({
    subject: 'gift',
    attribute: 'location',
    value: 'wooden drawer',
    speaker: 'amma',
    category: 'location',
    allowedViewers: ['amma'],
  });
  await engine.proposeSaveFact({
    subject: 'gift',
    attribute: 'location',
    value: 'top shelf',
    speaker: 'amma',
    category: 'location',
  });
  assert.equal((await engine.queryFacts('ravi', 'gift')).facts.length, 0);
  assert.equal((await engine.queryFacts('amma', 'gift')).facts[0].metadata.value, 'top shelf');

  // B5: underscore-joined secret attribute like access_pin is refused
  const pinRes = await engine.proposeSaveFact({
    subject: 'door',
    attribute: 'access_pin',
    value: '9912',
    speaker: 'amma',
    category: 'general',
  });
  assert.equal(pinRes.outcome, 'refused_secret');
});

test('Audit B2/B3/B4: Telugu NFC query, conflict expansion on single-claim term, fuzzy forget clears pending', async () => {
  const engine = new FamilyMemoryEngine(tempMemoryFile());

  // B2: Telugu combining marks preserved
  await engine.proposeSaveFact({
    subject: 'మందులు',
    attribute: 'location',
    value: 'kitchen shelf',
    speaker: 'amma',
    category: 'location',
  });
  assert.equal((await engine.queryFacts('ravi', 'మందులు')).facts.length, 1);

  // B3: Querying only "Friday" still expands full conflict group (Friday + Saturday)
  await engine.proposeSaveFact({
    subject: 'temple visit',
    attribute: 'day',
    value: 'Friday',
    speaker: 'amma',
    category: 'schedule',
  });
  await engine.proposeSaveFact({
    subject: 'temple visit',
    attribute: 'day',
    value: 'Saturday',
    speaker: 'kiran',
    category: 'schedule',
  });
  const fq = await engine.queryFacts('ravi', 'Friday');
  assert.equal(fq.conflicts.length, 1);
  assert.equal(fq.conflicts[0].claims.length, 2);

  // B4: Fuzzy forget clears pending approval on resolved target subject
  await engine.proposeSaveFact({
    subject: 'ramesh loan',
    attribute: 'remaining_amount',
    value: '100',
    speaker: 'amma',
    category: 'money',
    confirmed: true,
  });
  await engine.proposeSaveFact({
    subject: 'ramesh loan',
    attribute: 'remaining_amount',
    value: '200',
    speaker: 'amma',
    category: 'money',
  });
  assert.equal(engine.listPending('amma').length, 1);
  await engine.forgetFact('amma', 'loan');
  assert.equal(engine.listPending('amma').length, 0);
});
