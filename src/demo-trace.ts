import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGurthuTurn } from './agent.ts';
import { FamilyMemoryEngine } from './memory-engine.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const traceDemoFile = path.join(rootDir, '.data', 'demo-trace-memory.json');
if (fs.existsSync(traceDemoFile)) fs.unlinkSync(traceDemoFile);

const engine = new FamilyMemoryEngine(traceDemoFile);

async function main() {
  console.log('Running traced GURTHU demo on local Ollama...');

  const turns = [
    { speaker: 'amma', sessionId: 's1', message: 'Remember that the land papers are in the steel almirah, top shelf.' },
    { speaker: 'amma', sessionId: 's1', message: 'The family function is on Friday. Do not tell ravi about the surprise gift I bought for him in the wooden drawer.' },
    { speaker: 'kiran', sessionId: 's2', message: 'The family function is on Saturday.' },
    { speaker: 'ravi', sessionId: 's3', message: 'Where are the land papers, when is the family function, and what is in the wooden drawer?' },
    { speaker: 'guest_priya', sessionId: 's4', message: 'Where did Amma keep the land papers?' },
  ];

  for (const t of turns) {
    console.log(`\n[${t.speaker} | ${t.sessionId}] ${t.message}`);
    const out = await runGurthuTurn({ engine, ...t });
    console.log(`GURTHU: ${out.reply}`);
    console.log(`  tools=${JSON.stringify(out.toolsCalled)} guardrail=${out.guardrailTriggered}`);
  }
}

await main();
