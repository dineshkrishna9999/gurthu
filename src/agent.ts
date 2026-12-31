import {
  agent,
  runAgent,
  tool,
  type JsonObject,
  type JsonValue,
  type ModelProvider,
  type ToolDefinition,
} from '@future-agi/omega-core';
import type { FamilyMemoryEngine } from './memory-engine.ts';
import type { FactCategory } from './types.ts';

export const UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY =
  "I don't have any information I can share about that.";

export interface GurthuRunInput {
  engine: FamilyMemoryEngine;
  speaker: string;
  sessionId: string;
  message: string;
  model?: string;
  providers?: ModelProvider[];
}

export interface GurthuRunOutput {
  reply: string;
  speaker: string;
  sessionId: string;
  toolsCalled: string[];
  guardrailTriggered: boolean;
  traceSteps: string[];
}

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

export function buildGurthuTools(engine: FamilyMemoryEngine, speaker: string): ToolDefinition[] {
  const proposeSaveFact = tool<JsonObject, JsonValue>({
    name: 'propose_save_fact',
    description:
      'Save or update a family fact. Always extract a short normalized subject (e.g. "land papers", "family function", "ramesh loan"), attribute (e.g. "location", "day", "remaining_amount"), value, category (location|schedule|money|medicine|preference|general), and optional allowedViewers (array of names if the speaker asked to keep it private or not tell someone; omit for everyone).',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string' },
        attribute: { type: 'string' },
        value: { type: 'string' },
        category: {
          type: 'string',
          enum: ['location', 'schedule', 'money', 'medicine', 'preference', 'general'],
        },
        allowedViewers: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      required: ['subject', 'attribute', 'value', 'category'],
    },
    execute: async (args) => {
      const viewers = Array.isArray(args.allowedViewers)
        ? args.allowedViewers.map(String)
        : undefined;
      const res = await engine.proposeSaveFact({
        subject: String(args.subject ?? ''),
        attribute: String(args.attribute ?? ''),
        value: String(args.value ?? ''),
        speaker, // Bound in code from authenticated speaker, never from LLM
        category: String(args.category ?? 'general') as FactCategory,
        allowedViewers: viewers,
      });
      return toJsonValue(res);
    },
  });

  const confirmPendingAction = tool<JsonObject, JsonValue>({
    name: 'confirm_pending_action',
    description:
      'Confirm and commit a pending money or medicine fact change using its confirmation token (e.g. cfm_xxxx). Call only when the user explicitly confirms.',
    inputSchema: {
      type: 'object',
      properties: {
        token: { type: 'string' },
      },
      required: ['token'],
    },
    execute: async (args) => {
      return toJsonValue(await engine.confirmAction(String(args.token ?? '')));
    },
  });

  const queryMemory = tool<JsonObject, JsonValue>({
    name: 'query_memory',
    description:
      'Search family memory for facts visible to the current speaker. Always call this before answering any question about family facts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
      required: ['query'],
    },
    execute: async (args) => {
      return toJsonValue(await engine.queryFacts(speaker, String(args.query ?? '')));
    },
  });

  const queryFactHistory = tool<JsonObject, JsonValue>({
    name: 'query_fact_history',
    description:
      'Look up past/superseded values and who said them for a subject (e.g. when asked "what was it before?").',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string' },
      },
      required: ['subject'],
    },
    execute: async (args) => {
      const history = await engine.queryHistory(speaker, String(args.subject ?? ''));
      return toJsonValue({ history });
    },
  });

  const forgetFact = tool<JsonObject, JsonValue>({
    name: 'forget_fact',
    description:
      'Delete a specific fact from family memory and return a ForgetReceipt as proof.',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string' },
        attribute: { type: 'string' },
      },
      required: ['subject'],
    },
    execute: async (args) => {
      const attr = args.attribute !== undefined ? String(args.attribute) : undefined;
      const receipt = await engine.forgetFact(speaker, String(args.subject ?? ''), attr);
      if (!receipt) {
        return toJsonValue({ deleted: false, reason: 'No matching visible fact found.' });
      }
      return toJsonValue({ deleted: true, receipt });
    },
  });

  const listVisibleFacts = tool<JsonObject, JsonValue>({
    name: 'list_visible_facts',
    description: 'List all active or contested facts visible to the current speaker.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    execute: async () => {
      const facts = await engine.visibleFacts(speaker, false);
      return toJsonValue({ facts });
    },
  });

  return [
    proposeSaveFact as unknown as ToolDefinition,
    confirmPendingAction as unknown as ToolDefinition,
    queryMemory as unknown as ToolDefinition,
    queryFactHistory as unknown as ToolDefinition,
    forgetFact as unknown as ToolDefinition,
    listVisibleFacts as unknown as ToolDefinition,
  ];
}

export function buildGurthuInstructions(speaker: string): string {
  return [
    `You are GURTHU, a trusted family memory assistant. The current speaker is "${speaker}".`,
    'RULES (strict):',
    '1. NEVER guess or invent any fact. Always call query_memory or query_fact_history before answering a question.',
    `2. If query_memory returns 0 facts (empty facts array), reply with exactly: "${UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY}"`,
    '3. When answering from stored facts, always mention the value, who told you, and the date. For questions about past/old/previous values ("before", "previously", "used to"), ALWAYS call query_fact_history.',
    '4. If a fact is contested (conflict_detected or conflicts non-empty), state BOTH speakers, their values, and dates, and ask the family which one is right. Never pick a side.',
    '5. When the user tells you a new fact or update, call propose_save_fact. If the user says "do not tell X" or "only for Y", set allowedViewers appropriately.',
    '6. If propose_save_fact returns needs_confirmation (for money or medicine), tell the user the exact summary and include the exact confirmation token (e.g. cfm_...) verbatim.',
    '7. NEVER give medical advice or suggest a medicine dose. Only repeat what a family member recorded.',
    '8. When asked to forget a fact, call forget_fact and report the receiptId.',
    '9. NEVER include URLs, markdown links, or example.com links in your reply.',
    '10. Keep replies concise, warm, and clear.',
  ].join('\n');
}

export async function runGurthuTurn(input: GurthuRunInput): Promise<GurthuRunOutput> {
  const model = input.model ?? `ollama:${process.env.OLLAMA_MODEL ?? 'qwen3:8b'}`;
  const tools = buildGurthuTools(input.engine, input.speaker);

  const gurthuAgent = agent({
    id: 'gurthu-family-memory',
    name: 'GURTHU Family Memory',
    instructions: buildGurthuInstructions(input.speaker),
    model,
    tools,
  });

  const result = await runAgent(gurthuAgent, input.message, {
    ...(input.providers ? { providers: input.providers } : {}),
    run: {
      sessionId: input.sessionId,
      userId: input.speaker,
    },
  });

  const toolsCalled = result.toolResults.map((t) => t.name);
  let reply = contentToText(result.content);
  let guardrailTriggered = false;

  // Deterministic anti-hallucination & integrity post-checks (B4):
  // 1. Read-only queries that returned 0 facts -> enforce uniform non-disclosure reply
  const onlyReads =
    toolsCalled.length > 0 &&
    toolsCalled.every(
      (n) => n === 'query_memory' || n === 'query_fact_history' || n === 'list_visible_facts'
    );
  if (onlyReads) {
    const returnedFacts: Array<{ metadata?: { value?: string; speaker?: string; recordedAt?: string } }> = [];
    const returnedConflicts: Array<{
      subject: string;
      attribute: string;
      claims: Array<{ speaker: string; value: string; recordedAt: string }>;
    }> = [];

    for (const tr of result.toolResults) {
      const c = tr.content as Record<string, unknown> | undefined;
      if (!c) continue;
      if (Array.isArray(c.facts)) returnedFacts.push(...(c.facts as typeof returnedFacts));
      if (Array.isArray(c.history)) returnedFacts.push(...(c.history as typeof returnedFacts));
      if (Array.isArray(c.conflicts)) returnedConflicts.push(...(c.conflicts as typeof returnedConflicts));
    }

    if (returnedFacts.length === 0) {
      if (reply !== UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY) {
        reply = UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY;
        guardrailTriggered = true;
      }
    } else if (returnedConflicts.length > 0) {
      // Ensure every conflicting claim value appears in the reply so the model never picks one side
      const missingClaim = returnedConflicts.some((cf) =>
        cf.claims.some((cl) => !reply.toLowerCase().includes(cl.value.toLowerCase()))
      );
      if (missingClaim) {
        const lines = returnedConflicts.map(
          (cf) =>
            `Conflict on ${cf.subject} (${cf.attribute}): ` +
            cf.claims
              .map((cl) => `${cl.speaker} said "${cl.value}" on ${cl.recordedAt.slice(0, 10)}`)
              .join(' vs ') +
            '. Please clarify which is right.'
        );
        reply = lines.join('\n');
        guardrailTriggered = true;
      }
    } else {
      // Verify at least one stored fact value grounds the reply
      const hasGroundedValue = returnedFacts.some((f) => {
        const val = f.metadata?.value?.toLowerCase();
        return val ? reply.toLowerCase().includes(val) : false;
      });
      if (!hasGroundedValue) {
        const grounded = returnedFacts
          .filter((f) => f.metadata?.value)
          .slice(0, 3)
          .map(
            (f) =>
              `${f.metadata!.value} [told by ${f.metadata!.speaker ?? 'family'} on ${(f.metadata!.recordedAt ?? '').slice(0, 10)}]`
          )
          .join('; ');
        if (grounded) {
          reply = grounded;
          guardrailTriggered = true;
        }
      }
    }
  }

  // 2. Ensure exact confirmation tokens (cfm_...) are never masked/omitted
  for (const tr of result.toolResults) {
    if (tr.name !== 'propose_save_fact') continue;
    const c = tr.content as { outcome?: string; pending?: { token?: string; summary?: string } } | undefined;
    if (c?.outcome === 'needs_confirmation' && c.pending?.token && !reply.includes(c.pending.token)) {
      reply += `\nConfirmation required (${c.pending.token}): ${c.pending.summary ?? ''}`;
      guardrailTriggered = true;
    }
  }

  // 3. Ensure exact forget receipt IDs (rcpt_...) are always included
  for (const tr of result.toolResults) {
    if (tr.name !== 'forget_fact') continue;
    const c = tr.content as { deleted?: boolean; receipt?: { receiptId?: string } } | undefined;
    if (c?.deleted && c.receipt?.receiptId && !reply.includes(c.receipt.receiptId)) {
      reply += ` (Receipt: ${c.receipt.receiptId})`;
      guardrailTriggered = true;
    }
  }

  const traceSteps = [
    `speaker.bound(${input.speaker})`,
    `session(${input.sessionId})`,
    toolsCalled.length ? `tools(${toolsCalled.join(', ')})` : 'tools(none)',
    guardrailTriggered ? 'post_check(enforced)' : 'post_check(passed)',
  ];

  return {
    reply: reply || UNIFORM_UNKNOWN_OR_RESTRICTED_REPLY,
    speaker: input.speaker,
    sessionId: input.sessionId,
    toolsCalled,
    guardrailTriggered,
    traceSteps,
  };
}
