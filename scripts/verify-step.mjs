import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const stepName = process.argv[2] || 'step';
const captureDefault = process.argv.includes('--default');

const projectDir = path.resolve(import.meta.dirname, '..');
const distDir = path.join(projectDir, 'dist');
const outDir = path.join(projectDir, 'screenshots', 'steps', stepName);
fs.mkdirSync(outDir, { recursive: true });

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, ''));
      const fullPath = path.join(distDir, safeRel);
      if (!fullPath.startsWith(distDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(fullPath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function waitFrames(page, n = 6) {
  await page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let i = 0;
        const tick = () => {
          if (++i >= count) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    n
  );
}

async function main() {
  const { server, url } = await startStaticServer();
  let browser;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: [
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=d3d11',
      ],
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

    await page.goto(`${url}?lit=1`, { waitUntil: 'networkidle', timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.__bonfireDebug), { timeout: 15000 });
    await page.waitForTimeout(900);
    await waitFrames(page, 8);

    const shots = [
      { file: 'front.png', az: 14, el: 15, dist: 3.65, targetY: 0.92 },
      { file: 'side.png', az: 102, el: 15, dist: 3.65, targetY: 0.92 },
      { file: 'closeup.png', az: 24, el: 18, dist: 2.35, targetY: 0.72 },
    ];

    for (const s of shots) {
      await page.evaluate(
        ({ az, el, dist, targetY }) => window.__bonfireDebug.setCamera(az, el, dist, targetY),
        s
      );
      await waitFrames(page, 8);
      await page.waitForTimeout(100);
      await page.screenshot({ path: path.join(outDir, s.file) });
    }

    // Measure FPS from the hero front view
    await page.evaluate(() => window.__bonfireDebug.setCamera(14, 15, 3.65, 0.92));
    await waitFrames(page, 6);
    const fpsResult = await page.evaluate(() => window.__bonfireDebug.measureFPS(3000));

    if (captureDefault) {
      await page.goto(`${url}?lit=1`, { waitUntil: 'networkidle', timeout: 20000 });
      await page.waitForFunction(() => Boolean(window.__bonfireDebug), { timeout: 15000 });
      await page.waitForTimeout(600);
      await waitFrames(page, 6);
      await page.screenshot({ path: path.join(outDir, 'default-lit.png') });

      await page.goto(`${url}`, { waitUntil: 'networkidle', timeout: 20000 });
      await page.waitForFunction(() => Boolean(window.__bonfireDebug), { timeout: 15000 });
      await page.waitForTimeout(600);
      await waitFrames(page, 6);
      await page.screenshot({ path: path.join(outDir, 'default-unlit.png') });
    }

    console.log(`STEP: ${stepName}`);
    console.log(`FPS: ${JSON.stringify(fpsResult)}`);
    console.log(`CONSOLE_ERRORS: ${consoleErrors.length}`, consoleErrors);
    console.log(`PAGE_ERRORS: ${pageErrors.length}`, pageErrors);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
