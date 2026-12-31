// Captures the README media from `bside demo` (synthetic, fictional data only):
//
//   docs/assets/screenshots/{friends,jam,library,dj,blend,playlists-rebuild,heatmap}.png
//   docs/assets/demo.gif          (~20 s guided tour)
//   scripts/media/out/demo.mp4    (same tour in full quality, git-ignored)
//
// Usage (from the repo root, after `(cd web && npm run build) && cargo build --release`):
//
//   cd scripts/media && npm install && npm run capture
//
// Environment:
//   BSIDE_BIN    bside binary (default: target/release/bside, then target/debug/bside)
//   CHROME_PATH  Chrome/Chromium executable (default: first one found on PATH)
//   DEMO_SEED    dataset seed (default: 1)
//   ONLY         "shots" or "video" to capture just one of them

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const shotsDir = path.join(root, 'docs/assets/screenshots');
const gifPath = path.join(root, 'docs/assets/demo.gif');
const outDir = path.join(here, 'out');
const framesDir = path.join(outDir, 'frames');
const port = 18000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}`;
const seed = process.env.DEMO_SEED ?? '1';
const only = process.env.ONLY ?? '';

// A small window, drawn larger, so that its text can be read in the README.
const SHOT_VIEWPORT = { width: 1280, height: 800 };
const SHOT_SCALE = 1.25;
const VIDEO_VIEWPORT = { width: 1280, height: 800 };
const GIF_WIDTH = 960;
const GIF_FPS = 12;
const GIF_SPEED = 1.2; // the GIF plays the tour slightly faster than real time

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findExecutable(candidates) {
  for (const c of candidates) {
    if (!c) continue;
    if (c.includes('/')) {
      if (existsSync(c)) return c;
      continue;
    }
    const r = spawnSync('which', [c], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

const bsideBin = findExecutable([
  process.env.BSIDE_BIN,
  path.join(root, 'target/release/bside'),
  path.join(root, 'target/debug/bside'),
]);
const chromePath = findExecutable([
  process.env.CHROME_PATH,
  'google-chrome-stable',
  'google-chrome',
  'chromium',
  'chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]);
if (!bsideBin) throw new Error('bside binary not found: build it or set BSIDE_BIN');
if (!chromePath) throw new Error('Chrome/Chromium not found: set CHROME_PATH');
if (!findExecutable(['ffmpeg'])) throw new Error('ffmpeg is required for the GIF/MP4');

// ---------------------------------------------------------------------------
// Demo server
// ---------------------------------------------------------------------------
console.log(`starting ${bsideBin} demo on ${base} (seed ${seed})`);
const server = spawn(bsideBin, ['demo', '--no-open', '--port', String(port), '--seed', seed], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
const stopServer = () => {
  if (!server.killed) server.kill('SIGINT');
};
process.on('exit', stopServer);
process.on('SIGINT', () => process.exit(130));

const api = async (p, init) => (await fetch(base + p, init)).json();

for (let i = 0; ; i += 1) {
  try {
    const live = await api('/api/live');
    if (live.friends?.length) break;
  } catch {}
  if (i > 120) throw new Error('demo server did not come up');
  await sleep(250);
}

const browser = await chromium.launch({ executablePath: chromePath, args: ['--hide-scrollbars'] });

// A visible cursor with a click ripple, so viewers can follow the tour.
const CURSOR_SCRIPT = `
  window.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = \`
      #__cursor { position: fixed; z-index: 2147483647; pointer-events: none; width: 22px; height: 22px;
        transform: translate(-3px, -2px); filter: drop-shadow(0 2px 4px rgba(0,0,0,.6)); }
      .__ripple { position: fixed; z-index: 2147483646; pointer-events: none; width: 36px; height: 36px;
        margin: -18px 0 0 -18px; border-radius: 50%; border: 2px solid rgba(255,255,255,.85);
        animation: __ripple .5s ease-out forwards; }
      @keyframes __ripple { from { transform: scale(.3); opacity: 1 } to { transform: scale(1.4); opacity: 0 } }\`;
    document.head.appendChild(style);
    const c = document.createElement('div');
    c.id = '__cursor';
    c.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#fff" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    c.style.left = '-100px';
    document.body.appendChild(c);
    window.addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    window.addEventListener('mousedown', (e) => {
      const r = document.createElement('div');
      r.className = '__ripple'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
      document.body.appendChild(r); setTimeout(() => r.remove(), 600);
    }, true);
  });`;

async function newPage(viewport, { withCursor = false, scale = 1 } = {}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    colorScheme: 'dark',
  });
  // Without it, a question about the look lies over the page.
  await context.addInitScript(() => localStorage.setItem('bside:look', 'panels'));
  if (withCursor) await context.addInitScript(CURSOR_SCRIPT);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.warn('page error:', String(e)));
  return page;
}

async function settle(page, ms = 2500) {
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(ms);
}

/** Visible element whose own text is exactly `text`, optionally filtered by a bbox predicate. */
async function byText(page, text, { selector = 'button', where = () => true } = {}) {
  const loc = page.locator(selector).filter({ hasText: new RegExp(`^\\s*${text}\\s*$`) });
  const n = await loc.count();
  for (let i = 0; i < n; i += 1) {
    const el = loc.nth(i);
    if (!(await el.isVisible())) continue;
    const box = await el.boundingBox();
    if (box && where(box)) return el;
  }
  throw new Error(`no visible ${selector} with text "${text}"`);
}

/** "Listen along" button on a friend's card on the Now page. */
async function followButton(page) {
  const live = await api('/api/live');
  const friends = live.friends.filter((f) => f.playing && !f.is_self);
  const host = friends.find((f) => f.user_name === 'maya') ?? friends[0];
  const card = page.locator('article').filter({ hasText: host.user_name }).first();
  return card.getByRole('button', { name: /^Listen along/ });
}

/** Plays what a friend is playing. The app takes its colour from the cover, so every screenshot gets its own. */
async function playSongOf(name) {
  const live = await api('/api/live');
  const friend = live.friends.find((f) => f.user_name.startsWith(name));
  if (!friend?.track_uri) throw new Error(`${name} is not playing`);
  await playSong(friend.track_uri);
}

const post = (p, body = {}) =>
  api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const playSong = (uri) => post('/api/player/play', { track_uri: uri });

/** Opens a section from the sidebar, then one of its pages. */
async function openPage(page, section, tab) {
  const destination = section === 'You'
    ? page.getByRole('button', { name: /^Your profile,/ })
    : page.getByRole('button', { name: new RegExp(`^${section}\\b`) });
  await glideClick(page, destination.first(), 650);
  await page.waitForTimeout(400);
  await glideClick(page, page.locator('nav').getByRole('button', { name: tab, exact: true }).first(), 500);
}

let cursor = { x: VIDEO_VIEWPORT.width * 0.6, y: VIDEO_VIEWPORT.height * 0.55 };
async function glideTo(page, el, ms = 700) {
  const box = await el.boundingBox();
  const target = { x: box.x + Math.min(box.width / 2, 40), y: box.y + box.height / 2 };
  const from = { ...cursor };
  const t0 = Date.now();
  // Time-based, so the glide lasts `ms` however slow each mouse event is.
  for (;;) {
    const t = Math.min(1, (Date.now() - t0) / ms);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; // ease-in-out
    await page.mouse.move(from.x + (target.x - from.x) * e, from.y + (target.y - from.y) * e);
    if (t >= 1) break;
    await page.waitForTimeout(12);
  }
  cursor = target;
}
async function smoothScroll(page, dy, ms = 600) {
  const steps = 12;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, dy / steps);
    await page.waitForTimeout(ms / steps);
  }
}
async function glideClick(page, el, ms) {
  await glideTo(page, el, ms);
  await page.waitForTimeout(120);
  await page.mouse.down();
  await page.waitForTimeout(70);
  await page.mouse.up();
}

const contexts = await api(`/api/contexts?private_only=true`);
const privatePlaylist =
  contexts.find((c) => c.context_name === 'do not disturb') ??
  contexts.find((c) => c.context_is_private && c.context_type === 'playlist') ??
  contexts[0];

const DJ_REQUEST = 'something warm for a slow evening';

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------
async function captureScreenshots() {
  mkdirSync(shotsDir, { recursive: true });
  const page = await newPage(SHOT_VIEWPORT, { scale: SHOT_SCALE });
  const save = async (name) => {
    await page.mouse.move(SHOT_VIEWPORT.width - 5, 5);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
    console.log(`saved docs/assets/screenshots/${name}.png`);
  };
  const show = async (address) => {
    await page.goto(base + address);
    await settle(page);
  };

  await show('/friends');
  await save('friends');

  await playSongOf('lou');
  await show('/library');
  await save('library');

  // Heatmap: 7d timeframe shows the 7×24 weekday-by-hour grid.
  await playSongOf('Theo');
  await show('/you/listening');
  await page.getByRole('combobox', { name: 'Time range' }).click();
  await page.getByRole('option', { name: 'Last 7 days' }).click();
  await page.waitForTimeout(1200);
  const heatmap = page.getByRole('tab', { name: 'Heatmap' }).first();
  await heatmap.click();
  await heatmap.evaluate((tab) => tab.closest('section').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(1200);
  await save('heatmap');

  // Hidden playlist rebuild: a friend's private playlist.
  await playSongOf('lou');
  await show(`/playlists?context=${encodeURIComponent(privatePlaylist.context_uri)}`);
  await page.waitForFunction(() => !document.body.innerText.includes('Loading tracklist'), null, {
    timeout: 30000,
  });
  await page.waitForTimeout(1500);
  await save('playlists-rebuild');

  const { entries } = await api('/api/library');
  const blend = entries.find((entry) => entry.is_blend);
  await playSongOf('mira');
  await show(`/playlist/${blend.uri.split(':')[2]}`);
  await save('blend');

  // A Jam: two friends come by themselves and add songs.
  const { items } = await api('/api/jam/search?q=let+it+happen');
  await playSong(items[0].uri);
  await show('/jam');
  await page.getByRole('button', { name: 'Start a Jam' }).click();
  for (let i = 0; ; i += 1) {
    const jam = await api('/api/jam');
    if (jam.people.length > 2 && jam.queue.length > 1 && jam.people.every((p) => p.sync === 'in_sync')) break;
    if (i > 120) throw new Error('nobody came to the Jam');
    await sleep(250);
  }
  await settle(page);
  await save('jam');
  await post('/api/jam/leave');

  // The DJ, after somebody asked it for something.
  await show('/playlist/37i9dQZF1EYkqdzj48dyYq');
  await page.getByRole('textbox', { name: 'Tell the DJ what to play' }).fill(DJ_REQUEST);
  await page.keyboard.press('Enter');
  await settle(page, 6000);
  await save('dj');
  await page.context().close();
}

// ---------------------------------------------------------------------------
// ~20 s guided tour → MP4 + GIF
// ---------------------------------------------------------------------------
async function captureVideo() {
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const page = await newPage(VIDEO_VIEWPORT, { withCursor: true });
  await page.goto(`${base}/live`);
  await settle(page, 3000);
  await page.mouse.move(cursor.x, cursor.y);

  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
    frames.push({ data, ts: metadata.timestamp });
    try {
      await cdp.send('Page.screencastFrameAck', { sessionId });
    } catch {}
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  const startedAt = Date.now() / 1000;

  // 1. Now → Listen along with a friend.
  await page.waitForTimeout(900);
  await glideClick(page, await followButton(page), 650);
  await page.waitForTimeout(2000);

  // 2. Your stats → heatmap.
  await openPage(page, 'You', 'Listening');
  await page.waitForTimeout(900);
  const heatmap = page.getByRole('tab', { name: 'Heatmap' }).first();
  await heatmap.evaluate((tab) => tab.closest('section').scrollIntoView({ block: 'center', behavior: 'smooth' }));
  await page.waitForTimeout(700);
  await glideClick(page, heatmap, 650);
  await page.waitForTimeout(1500);

  // 3. Playlists → a friend's private playlist, rebuilt from observed plays.
  await openPage(page, 'Library', 'Playlists');
  await page.waitForTimeout(600);
  await glideClick(page, await byText(page, 'Private'), 500);
  await page.waitForTimeout(400);
  // The playlist may sit below the fold: type it into the library search like a person would.
  await glideClick(page, page.getByPlaceholder('Search library...'), 500);
  await page.keyboard.type(privatePlaylist.context_name, { delay: 55 });
  await page.waitForTimeout(500);
  const item = page.getByText(privatePlaylist.context_name, { exact: true }).first();
  await item.scrollIntoViewIfNeeded();
  await glideClick(page, item, 600);
  await page.waitForTimeout(2200);

  // 4. Taste match → taste bridge for the best-matching pair.
  await openPage(page, 'Friends', 'Taste match');
  await page.waitForTimeout(1200);
  await glideClick(page, page.getByRole('button', { name: /^For / }).first(), 650);
  await smoothScroll(page, 180, 500);
  await page.waitForTimeout(2800);

  await cdp.send('Page.stopScreencast');
  const endedAt = Date.now() / 1000;
  await page.context().close();
  await api('/api/listen-along/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

  // Frames arrive only when something changes: hold each one until the next.
  const list = [];
  frames.forEach((f, i) => {
    const file = path.join(framesDir, `f${String(i).padStart(5, '0')}.png`);
    writeFileSync(file, Buffer.from(f.data, 'base64'));
    const next = frames[i + 1]?.ts ?? endedAt;
    list.push(`file '${file}'`, `duration ${Math.max(0.001, next - f.ts).toFixed(4)}`);
  });
  list.push(`file '${path.join(framesDir, `f${String(frames.length - 1).padStart(5, '0')}.png`)}'`);
  const listFile = path.join(framesDir, 'frames.txt');
  writeFileSync(listFile, list.join('\n') + '\n');
  console.log(`recorded ${frames.length} frames over ${(endedAt - startedAt).toFixed(1)} s`);

  const mp4 = path.join(outDir, 'demo.mp4');
  const ff = (args) => {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`);
  };
  ff(['-f', 'concat', '-safe', '0', '-i', listFile, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', mp4]);
  console.log(`saved ${path.relative(root, mp4)}`);
  ff([
    '-i', mp4,
    '-vf',
    `setpts=PTS/${GIF_SPEED},fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
    '-loop', '0',
    gifPath,
  ]);
  console.log(`saved ${path.relative(root, gifPath)}`);
  rmSync(framesDir, { recursive: true, force: true });
}

try {
  if (only !== 'video') await captureScreenshots();
  if (only !== 'shots') await captureVideo();
} finally {
  await browser.close();
  stopServer();
}
