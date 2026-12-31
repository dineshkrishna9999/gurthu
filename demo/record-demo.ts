import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const rawDir = path.join(__dirname, 'raw');
const outMp4 = path.join(__dirname, 'gurthu-demo.mp4');
const dataFile = path.join(rootDir, '.data', 'demo-video-memory.json');

fs.rmSync(rawDir, { recursive: true, force: true });
fs.mkdirSync(rawDir, { recursive: true });
fs.rmSync(dataFile, { force: true });

const PORT = 3059;
const serverProc = spawn('node', ['--import', 'tsx', 'src/server.ts'], {
  cwd: rootDir,
  env: { ...process.env, PORT: String(PORT), GURTHU_DATA_FILE: '.data/demo-video-memory.json' },
  stdio: ['ignore', 'inherit', 'inherit'],
});

async function waitForServer(url: string) {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Server did not start in time');
}

async function sendChat(page: import('playwright').Page, text: string) {
  const beforeCount = await page.locator('.msg.bot').count();
  await page.locator('#msgInput').fill(text);
  await page.waitForTimeout(400);
  await page.locator('#sendBtn').click();
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.msg.bot').length > expected,
    beforeCount,
    { timeout: 180000 }
  );
  await page.waitForTimeout(1800);
}

try {
  await waitForServer(`http://localhost:${PORT}/`);

  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: rawDir, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  page.on('response', (res) => {
    if (res.url().includes('/api/chat')) {
      console.log(`[demo] /api/chat -> ${res.status()}`);
    }
  });

  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForTimeout(1200);

  // Scene 1: Amma saves public + private facts
  await sendChat(page, 'Remember that the land papers are in the steel almirah, top shelf.');
  await sendChat(
    page,
    'The family function is on Friday. Do not tell ravi about the surprise gift in the wooden drawer.'
  );

  // Scene 2: Kiran creates a conflict
  await page.locator('#speakerSelect').selectOption('kiran');
  await page.waitForTimeout(500);
  await sendChat(page, 'The family function is on Saturday.');

  // Scene 3: Ravi queries — sees conflict, never sees private fact
  await page.locator('#speakerSelect').selectOption('ravi');
  await page.waitForTimeout(500);
  await sendChat(
    page,
    'Where are the land papers, when is the family function, and what is in the wooden drawer?'
  );

  // Scene 4: Amma proposes money fact -> Approve -> Resolve conflict
  await page.locator('#speakerSelect').selectOption('amma');
  await page.waitForTimeout(500);
  await sendChat(page, 'Ramesh returned 2000 rupees and 3000 rupees is left.');
  const pendingBtn = page.locator('#pendingList button.warn').first();
  if ((await pendingBtn.count()) > 0) {
    await pendingBtn.click();
    await page.waitForTimeout(1200);
  }
  const conflictBtn = page.locator('#conflictList button.ok').first();
  if ((await conflictBtn.count()) > 0) {
    await conflictBtn.click();
    await page.waitForTimeout(1200);
  }

  // Scene 5: Forget with receipt
  await sendChat(page, 'Forget the surprise gift location.');

  // Scene 6: New Chat + Unseen user "meera"
  await page.locator('#newChatBtn').click();
  await page.waitForTimeout(500);
  await page.locator('#speakerSelect').selectOption('__custom__');
  await page.locator('#customSpeaker').fill('meera');
  await page.waitForTimeout(400);
  await sendChat(page, 'How much is left on Ramesh loan?');
  await page.waitForTimeout(2000);

  const videoPath = await page.video()?.path();
  await context.close();
  await browser.close();

  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error('Recorded video file not found');
  }

  execFileSync(
    'ffmpeg',
    ['-y', '-i', videoPath, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outMp4],
    { stdio: 'inherit' }
  );
  fs.rmSync(rawDir, { recursive: true, force: true });
  console.log(`\nDemo video saved to: ${outMp4}`);
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(dataFile, { force: true });
}
