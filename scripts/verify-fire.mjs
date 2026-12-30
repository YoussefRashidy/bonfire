import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const projectDir = path.resolve(import.meta.dirname, '..');
const outDir = path.join(projectDir, 'screenshots', 'fire-v2');
fs.mkdirSync(outDir, { recursive: true });

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 5173;
const url = `http://localhost:${port}/?lit=1`;

function startVite() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vite', '--port', String(port), '--strictPort'],
      { cwd: projectDir, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' }
    );
    let settled = false;
    const onData = (chunk) => {
      const text = chunk.toString();
      if (!settled && text.includes(`localhost:${port}`)) {
        settled = true;
        resolve(child);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(child);
      }
    }, 6000);
  });
}

async function waitForAnimationFrames(page, count = 6) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let i = 0;
        const step = () => {
          if (++i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count
  );
}

async function main() {
  const vite = await startVite();
  let browser;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const baseArgs = [
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=d3d11',
    ];

    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: baseArgs,
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const loc = msg.location()?.url || '';
        consoleErrors.push(loc ? `${msg.text()} (${loc})` : msg.text());
      }
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.goto(url, { waitUntil: 'networkidle', timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.__bonfireDebug), { timeout: 15000 });

    const rendererInfo = await page.evaluate(() => window.__bonfireDebug.getRendererInfo());
    console.log('WEBGL_RENDERER:', rendererInfo);

    // Let shader compile and flame animate briefly
    await page.waitForTimeout(1400);
    await waitForAnimationFrames(page, 6);

    const shots = [
      { file: '01-front.png', az: 0, el: 18, dist: 3.2, targetY: 0.72 },
      { file: '02-side.png', az: 90, el: 18, dist: 3.2, targetY: 0.72 },
      { file: '03-rear-diag.png', az: 215, el: 22, dist: 3.2, targetY: 0.72 },
      { file: '04-top-down.png', az: 45, el: 64, dist: 3.0, targetY: 0.55 },
      { file: '05-closeup.png', az: 25, el: 12, dist: 1.9, targetY: 0.65 },
    ];

    for (const s of shots) {
      await page.evaluate(
        ({ az, el, dist, targetY }) => window.__bonfireDebug.setCamera(az, el, dist, targetY),
        s
      );
      await waitForAnimationFrames(page, 8);
      await page.waitForTimeout(150);
      const targetPath = path.join(outDir, s.file);
      await page.screenshot({ path: targetPath });
      console.log('SAVED:', targetPath);
    }

    // Measure FPS from the hero front view
    await page.evaluate(() => window.__bonfireDebug.setCamera(0, 18, 3.2, 0.72));
    await waitForAnimationFrames(page, 5);
    const fpsResult = await page.evaluate(() => window.__bonfireDebug.measureFPS(3000));
    console.log('FPS:', JSON.stringify(fpsResult));
    console.log('CONSOLE_ERRORS:', consoleErrors.length, consoleErrors);
    console.log('PAGE_ERRORS:', pageErrors.length, pageErrors);
  } finally {
    if (browser) await browser.close();
    if (vite && !vite.killed) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(vite.pid), '/f', '/t']);
      } else {
        vite.kill('SIGTERM');
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
