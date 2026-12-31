import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGurthuTurn } from './agent.ts';
import { FamilyMemoryEngine } from './memory-engine.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dataPath = process.env.GURTHU_DATA_FILE
  ? path.resolve(rootDir, process.env.GURTHU_DATA_FILE)
  : path.join(rootDir, '.data', 'gurthu-memory.json');
const publicHtmlPath = path.join(rootDir, 'public', 'index.html');

const engine = new FamilyMemoryEngine(dataPath);
const port = Number(process.env.PORT ?? 3000);

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);

    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(publicHtmlPath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const speaker = (url.searchParams.get('speaker') ?? 'amma').trim() || 'amma';
      const allVisible = await engine.visibleFacts(speaker, true);
      const facts = allVisible.filter((f) => f.metadata.status !== 'superseded');
      const history = allVisible.filter((f) => f.metadata.status === 'superseded');
      const conflicts = engine.getConflicts(facts);
      const pending = engine.listPending(speaker);
      const receipts = engine.listReceipts();
      const evalPath = path.join(rootDir, '.omega', 'eval-report.json');
      let evalSummary: { passed: number; total: number; scorePct: number } | null = null;
      if (fs.existsSync(evalPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(evalPath, 'utf8')) as {
            passed?: number;
            total?: number;
            scorePct?: number;
          };
          if (typeof parsed.passed === 'number' && typeof parsed.total === 'number') {
            evalSummary = {
              passed: parsed.passed,
              total: parsed.total,
              scorePct: parsed.scorePct ?? 0,
            };
          }
        } catch {
          // ignore malformed eval report
        }
      }
      sendJson(res, 200, { speaker, facts, history, conflicts, pending, receipts, evalSummary });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const body = await readJsonBody(req);
      const speaker = String(body.speaker ?? 'amma').trim() || 'amma';
      const sessionId = String(body.sessionId ?? 'session-1').trim() || 'session-1';
      const message = String(body.message ?? '').trim();
      if (!message) {
        sendJson(res, 400, { error: 'message is required' });
        return;
      }
      const out = await runGurthuTurn({ engine, speaker, sessionId, message });
      sendJson(res, 200, out);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/confirm') {
      const body = await readJsonBody(req);
      const token = String(body.token ?? '').trim();
      const result = await engine.confirmAction(token);
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/resolve') {
      const body = await readJsonBody(req);
      const result = await engine.resolveConflict({
        subject: String(body.subject ?? ''),
        attribute: String(body.attribute ?? ''),
        winningFactId: String(body.winningFactId ?? ''),
        resolvedBy: String(body.resolvedBy ?? 'amma'),
      });
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: message });
  }
});

server.listen(port, () => {
  console.log(`GURTHU running at http://localhost:${port}`);
});
