import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const projectDir = path.resolve(import.meta.dirname, '..');
const distDir = path.join(projectDir, 'dist');
const outDir = path.join(projectDir, 'screenshots', 'final');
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

    await page.goto(url, { waitUntil: 'networkidle', timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.__bonfireDebug), { timeout: 15000 });

    const rendererInfo = await page.evaluate(() => window.__bonfireDebug.getRendererInfo());
    console.log('WEBGL_RENDERER:', rendererInfo);

    // Fix camera cleanly for deterministic unlit shot & sword click test
    await page.evaluate(() => window.__bonfireDebug.setCamera(14, 17, 4.25, 0.72));
    await page.waitForTimeout(1000);
    await waitFrames(page, 8);

    const unlitState = await page.evaluate(() => window.__bonfireDebug.getState());
    console.log('UNLIT_STATE:', JSON.stringify(unlitState));
    await page.screenshot({ path: path.join(outDir, '01-unlit.png') });
    console.log('SAVED: 01-unlit.png');

    // Click the coiled sword using real mouse coordinates from projection
    const swordPos = await page.evaluate(() => window.__bonfireDebug.getSwordScreenPos());
    console.log('CLICK_SWORD_AT:', JSON.stringify(swordPos));
    await page.mouse.move(swordPos.x, swordPos.y);
    await page.waitForTimeout(100);
    await page.mouse.click(swordPos.x, swordPos.y);

    // Mid-ignition burst (~0.65s after click)
    await page.waitForTimeout(650);
    await waitFrames(page, 3);
    const burstState = await page.evaluate(() => window.__bonfireDebug.getState());
    console.log('BURST_STATE:', JSON.stringify(burstState));
    await page.screenshot({ path: path.join(outDir, '02-ignition-burst.png') });
    console.log('SAVED: 02-ignition-burst.png');

    // Fully lit + "The flame endures" visible (~2.2s after click)
    await page.waitForTimeout(1600);
    await waitFrames(page, 4);
    const enduresState = await page.evaluate(() => window.__bonfireDebug.getState());
    console.log('ENDURES_STATE:', JSON.stringify(enduresState));
    await page.screenshot({ path: path.join(outDir, '03-flame-endures.png') });
    console.log('SAVED: 03-flame-endures.png');

    // Wait for banner fade out (~4s) for clean multi-angle beauty shots
    await page.waitForTimeout(4200);

    const angleShots = [
      { file: '04-lit-front.png', az: 12, el: 17, dist: 4.2, targetY: 0.72 },
      { file: '05-lit-side.png', az: 102, el: 18, dist: 4.2, targetY: 0.72 },
      { file: '06-lit-elevated.png', az: 48, el: 48, dist: 4.5, targetY: 0.45 },
      { file: '07-closeup-sword.png', az: 22, el: 14, dist: 2.15, targetY: 0.68 },
    ];
    for (const s of angleShots) {
      await page.evaluate(
        ({ az, el, dist, targetY }) => window.__bonfireDebug.setCamera(az, el, dist, targetY),
        s
      );
      await waitFrames(page, 8);
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(outDir, s.file) });
      console.log('SAVED:', s.file);
    }

    // Measure sustained FPS at default quality from hero front angle
    await page.evaluate(() => window.__bonfireDebug.setCamera(12, 17, 4.2, 0.72));
    await waitFrames(page, 6);
    const fpsDefault = await page.evaluate(() => window.__bonfireDebug.measureFPS(3500));
    console.log('FPS_DEFAULT:', JSON.stringify(fpsDefault));

    // Toggle low quality, capture & measure FPS
    await page.evaluate(() => window.__bonfireDebug.setLowQuality(true));
    await waitFrames(page, 8);
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(outDir, '08-low-quality.png') });
    console.log('SAVED: 08-low-quality.png');

    const fpsLow = await page.evaluate(() => window.__bonfireDebug.measureFPS(3500));
    console.log('FPS_LOW_QUALITY:', JSON.stringify(fpsLow));

    console.log('CONSOLE_ERRORS:', consoleErrors.length, consoleErrors);
    console.log('PAGE_ERRORS:', pageErrors.length, pageErrors);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
