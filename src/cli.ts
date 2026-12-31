import 'dotenv/config';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { runGurthuTurn } from './agent.ts';
import { FamilyMemoryEngine } from './memory-engine.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.resolve(__dirname, '..', '.data', 'gurthu-memory.json');
const engine = new FamilyMemoryEngine(dataPath);

let speaker = 'amma';
let sessionId = `cli-${Date.now()}`;

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

console.log('GURTHU CLI — Family Trusted Memory');
console.log('Commands: /speaker <name> | /new | /facts | /exit\n');

function prompt() {
  rl.question(`[${speaker} | ${sessionId}] > `, async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      prompt();
      return;
    }
    if (trimmed === '/exit') {
      rl.close();
      return;
    }
    if (trimmed.startsWith('/speaker ')) {
      speaker = trimmed.slice('/speaker '.length).trim().toLowerCase() || 'amma';
      console.log(`Switched speaker to "${speaker}".`);
      prompt();
      return;
    }
    if (trimmed === '/new') {
      sessionId = `cli-${Date.now()}`;
      console.log(`Started new session: ${sessionId}`);
      prompt();
      return;
    }
    if (trimmed === '/facts') {
      const facts = await engine.visibleFacts(speaker, false);
      console.log(facts.length ? facts : 'No visible facts.');
      prompt();
      return;
    }

    try {
      const out = await runGurthuTurn({ engine, speaker, sessionId, message: trimmed });
      console.log(`\nGURTHU: ${out.reply}`);
      if (out.toolsCalled.length) {
        console.log(`  [tools: ${out.toolsCalled.join(', ')}]`);
      }
      console.log('');
    } catch (err) {
      console.error('Error:', err instanceof Error ? err.message : err);
    }
    prompt();
  });
}

prompt();
