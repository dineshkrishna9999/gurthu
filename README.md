# GURTHU (గుర్తు — Telugu for "remembrance")

**Problem:** 06 — Open Innovation  
**Track:** 02 — Best Agent That Remembers  
**Built with:** `@future-agi/omega-core`, `@future-agi/omega-memory` (`FileMemoryStore`, `createBitemporalEnvelope`, `verifiablyDeleteMemories`, `@future-agi/omega-memory/guards`), and local Ollama (`qwen3:8b`, no paid API key required).

> *"Other tools treat memory as one person's notepad; GURTHU is the first multi-person family memory where disagreements are preserved instead of overwritten, high-stakes changes require approval, and private facts are blocked in code before the AI ever sees them."*

## Why Not ChatGPT Memory, Notion, WhatsApp, or Apple Reminders?

- **ChatGPT Memory:** Built for one user and one truth—silently overwrites disagreements, has no code-level read isolation, and no money/medicine approval gate.
- **Notion / Notes:** Requires manual tables and exact search; non-technical parents won't maintain databases.
- **WhatsApp:** Multi-speaker, but truth gets buried in scrollback with no structured provenance or private-within-shared memory.
- **Apple Reminders:** Flat task lists—no attribution (*who said what and when*), no conflict state, and no uniform non-disclosure.

## Verified Proof

- **9/9 deterministic tests** (`pnpm test`) covering cross-session persistence, bi-temporal history, conflict recomputation, privacy inheritance, verifiable deletion, and hallucination guards.
- **10/10 live local Ollama scenarios** (`pnpm eval`) on `qwen3:8b`.
- **Self-corrections driven by traces & evals:** restored masked `cfm_` tokens in post-check, replaced category-wide matching with canonical `(subject, attribute)` keys, and fixed 3rd-claim conflict orphaning.

## What GURTHU Does

A family shares facts with GURTHU (where papers are kept, event dates, loan balances, medicine schedules). GURTHU remembers across sessions and speakers, cites who told it and when, and **never guesses**:

1. **Cross-Session & Unseen-User Recall:** Persists facts on disk via Omega `FileMemoryStore` so any new chat or new family member gets accurate answers.
2. **Conflict Detection (No Picking Sides):** When two family members give different values for the same subject (e.g., Amma says Friday, Kiran says Saturday), both claims are preserved as `contested` with speaker and date until resolved.
3. **Code-Enforced Privacy:** Private facts (`"do not tell ravi"`) are filtered in TypeScript **before** the LLM sees them. Unknown and restricted facts return the exact same uniform reply so secrets never leak.
4. **Fact Updates with Bi-Temporal History:** Updating a fact closes the old record with `createBitemporalEnvelope` and keeps its history for `"what was it before?"` queries.
5. **Human Approval Gate:** Money and medicine changes require explicit confirmation (`cfm_...` token or UI Approve button) before saving.
6. **Forget with Receipt:** Deleting a fact removes it from `FileMemoryStore` and issues a `ForgetReceipt` (`rcpt_...`) while keeping other facts intact.
7. **Secret & Medical Guardrails:** Refuses to store passwords/PINs/OTPs/card numbers and never gives medical dosage advice.

## How It Avoids Hallucinating

- **Speaker binding in code:** The caller's identity (`speaker`) is injected by the server/CLI, never trusted from LLM tool arguments.
- **Permission filtering before prompt assembly:** `queryFacts` strips restricted records before returning tool output to the model.
- **Deterministic post-check:** If a read-only turn returns zero facts from `FileMemoryStore`, `runGurthuTurn` enforces the uniform non-disclosure reply (`"I don't have any information I can share about that."`), preventing the LLM from fabricating an answer.

## Setup

Prerequisites: Node.js `>= 22.18`, `pnpm`, and [Ollama](https://ollama.com) with `qwen3:8b` pulled (`ollama pull qwen3:8b`).

```bash
cd gurthu
cp .env.example .env
pnpm install
```

## Run

```bash
# 1. Start the Web UI (chat + voice mic/TTS + live side panel)
pnpm dev
# Open http://localhost:3000

# 2. Or use the interactive terminal CLI
pnpm cli
```

## Verify, Trace & Evaluate

```bash
# Typecheck + unit/integration tests
pnpm typecheck && pnpm test

# Run a traced multi-speaker demo (writes .omega/trace.json)
pnpm trace

# Run the 10-case live Ollama evaluation suite (writes .omega/eval-report.json)
pnpm eval
```
