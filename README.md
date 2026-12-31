# GURTHU — Family Trusted Memory Agent

**Problem:** 06 — Open Innovation  
**Track:** 02 — Best Agent That Remembers  
**Built with:** `@future-agi/omega-core`, `@future-agi/omega-memory` (`FileMemoryStore` + bi-temporal envelopes), and local Ollama (`qwen3:8b`, no paid API key required).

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
