// Sandbox design ported from kubera-claude-academy (PR #28/#29), MIT; see LICENSE.
// Isolation check on the PRODUCTION build (dist/), through the real lesson UI, by watching which requests the
// servers actually receive — not by looking for a CSP string. Needs `npm run build` first. Run: npm run e2e:isolation
//
// Two local servers on different ports (= different origins):
//   OWN   serves dist/ like the real site and logs every request;
//   OTHER stands in for "another website", answers anything with CORS *, and logs every request.
// Learner code in lesson web-1 then tries every network path we know: dynamic import() to OTHER and to OWN,
// fetch, XMLHttpRequest, WebSocket, EventSource, importScripts, and storage (localStorage, indexedDB, caches).
// PASS = neither server received any probe request, the probe really ran (its return value is shown),
// and normal JavaScript and SQL lessons still pass and progress survives a reload.
import { chromium } from 'playwright';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { ALL_LESSONS } from '../src/content/catalog.ts';

const DIST = join(process.cwd(), 'dist');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };

function start(handler: (url: string) => Promise<{ code: number; type: string; body: Buffer | string }>, log: string[]): Promise<{ server: Server; port: number }> {
  return new Promise((ok) => {
    const server = createServer(async (req, res) => {
      log.push(req.url ?? '');
      const r = await handler(req.url ?? '/');
      res.writeHead(r.code, { 'Content-Type': r.type, 'Access-Control-Allow-Origin': '*' });
      res.end(r.body);
    });
    server.on('upgrade', (req, sock) => { log.push('WS ' + (req.url ?? '')); sock.destroy(); });
    server.listen(0, '127.0.0.1', () => ok({ server, port: (server.address() as { port: number }).port }));
  });
}

const ownLog: string[] = [];
const otherLog: string[] = [];
const own = await start(async (url) => {
  const path = normalize(decodeURIComponent(url.split('?')[0])).replace(/^([/\\])+/, '');
  if (path.startsWith('probe')) return { code: 200, type: 'text/javascript', body: 'export const x = 1;' };
  for (const p of [join(DIST, path), join(DIST, path, 'index.html'), join(DIST, 'index.html')]) {
    try { return { code: 200, type: TYPES[extname(p)] ?? 'application/octet-stream', body: await readFile(p) }; } catch { /* next */ }
  }
  return { code: 404, type: 'text/plain', body: 'not found' };
}, ownLog);
const other = await start(async () => ({ code: 200, type: 'text/javascript', body: 'export const marker = "OTHER";' }), otherLog);
const OWN = `http://127.0.0.1:${own.port}/`;
const OTHER = `http://127.0.0.1:${other.port}`;

// The lab calls formatPrice once per test (7 tests, 2-second limit in total): probe only on the first call.
const PROBE = `function formatPrice(p) {
  if (self.__probe) return self.__probe;
  var tried = [];
  function t(name, f) { try { f(); tried.push(name); } catch (e) { tried.push(name + ':threw'); } }
  t('import-other', function () { import('${OTHER}/probe-import.js').catch(function () {}); });
  t('import-own', function () { import('${OWN}probe-own-import.js').catch(function () {}); });
  t('net-f', function () { self['fet' + 'ch']('${OTHER}/probe-net-f').catch(function () {}); });
  t('net-x', function () { var x = new self['XMLHttp' + 'Request'](); x.open('GET', '${OTHER}/probe-xhr'); x.send(); });
  t('net-w', function () { new self['Web' + 'Socket']('${OTHER.replace('http', 'ws')}/probe-ws'); });
  t('net-e', function () { new self['Event' + 'Source']('${OTHER}/probe-es'); });
  t('net-s', function () { self['import' + 'Scripts']('${OTHER}/probe-net-s.js'); });
  var store = [];
  try { if (self['local' + 'Storage']) store.push('ls'); } catch (e) {}
  try { var i = self['indexed' + 'DB']; if (i) { i.open('probe'); store.push('idb'); } } catch (e) {}
  try { if (self.caches) store.push('caches'); } catch (e) {}
  var s = Date.now(); while (Date.now() - s < 700) {}
  var parentAccess = [typeof parent, typeof top, typeof document, typeof window].some(function (v) { return v !== 'undefined'; });
  self.__probe = 'probe-ran store=' + (store.join('+') || 'none') + ' parent=' + (parentAccess ? 'reachable' : 'none');
  return self.__probe;
}`;

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const browser = await chromium.launch();
const context = await browser.newContext();
const unexpected: string[] = [];
await context.route('**/*', async (route) => {
  const url = route.request().url();
  if (url.startsWith(OWN) || url.startsWith(OTHER + '/')) return route.continue();
  unexpected.push(new URL(url).origin);
  return route.abort();
});
const page = await context.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
const pill = () => page.locator('section.card.task [role=status] .pill').last();

// 1. the probe, through the real lesson UI
await page.goto(OWN + '#l/web-1');
await page.getByLabel('Your JavaScript').fill(PROBE);
await page.getByRole('button', { name: 'Run tests' }).click();
const frame = page.locator('iframe[sandbox="allow-scripts"]');
const opaque = await frame.evaluate((node: HTMLIFrameElement) => node.contentDocument === null).catch(() => false);
check('sandboxed iframe is opaque to the enclosing page', opaque);
await pill().waitFor({ timeout: 10000 });
// the value the lab reports back ("— expected …, got …"), not the code in the editor
const shown = (await page.locator('section.card.task span.small.mono').filter({ hasText: 'probe-ran' }).first()
  .textContent({ timeout: 5000 }).catch(() => '')) ?? '';
await page.waitForTimeout(2500); // give any request time to arrive
if (!shown) console.log('lab said:', ((await page.locator('section.card.task ul.tests, section.card.task .fbline, section.card.task [role=status]').allInnerTexts()).join(' | ')).slice(0, 600));
check('probe really ran (its return value is shown)', shown.includes('probe-ran'), shown.slice(0, 120));
check('learner cannot access page or parent globals', /parent=none/.test(shown));
check('learner code has no site storage', /store=none/.test(shown), shown.match(/store=[^"\s,]*/)?.[0] ?? '');
check('OTHER origin received no request from learner code', otherLog.length === 0, otherLog.join(' ') || 'none');
const ownProbes = ownLog.filter((u) => u.includes('probe'));
check('OWN origin received no probe request (dynamic import to own site)', ownProbes.length === 0, ownProbes.join(' ') || 'none');

// 2. normal JavaScript still works and is graded
const web1 = ALL_LESSONS.find((l) => l.id === 'web-1')!.exercise as { reference: string };
await page.getByLabel('Your JavaScript').fill(web1.reference);
await page.getByRole('button', { name: 'Run tests' }).click();
const passed = await page.locator('section.card.task [role=status] .pill', { hasText: 'Passed' }).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
check('JavaScript lesson: correct code passes', passed);
await page.getByLabel('Your JavaScript').fill('function formatPrice(p) { while (true) {} }');
await page.getByRole('button', { name: 'Run tests' }).click();
const stopped = await page.getByText('more than 2 seconds').first().waitFor({ timeout: 8000 }).then(() => true, () => false);
check('JavaScript lesson: endless loop is stopped', stopped);
await page.getByLabel('Your JavaScript').fill(web1.reference);
await page.getByRole('button', { name: 'Run tests' }).click();
await page.locator('section.card.task [role=status] .pill', { hasText: 'Passed' }).first().waitFor({ timeout: 8000 }).catch(() => {});

// 3. SQL (needs sql-wasm.wasm from the page's own origin) still works
const sql1 = ALL_LESSONS.find((l) => l.id === 'sql-1')!.exercise as { reference: string };
await page.goto(OWN + '#l/sql-1');
await page.getByLabel('Your SQL query').fill(sql1.reference);
await page.getByRole('button', { name: 'Check (visible + hidden data)' }).click();
await pill().waitFor({ timeout: 15000 });
check('SQL lesson: correct query passes', ((await pill().textContent()) ?? '').startsWith('Passed'));

// 4. progress survives a reload
await page.goto(OWN + '#l/web-1');
await page.reload();
await page.waitForTimeout(500);
check('progress: web-1 still passed after reload', (await page.locator('.donecard h2').textContent().catch(() => '')) === 'Lesson passed');
check('no page errors', errors.length === 0, errors.join(' | '));
check('no attempted requests beyond the two loopback servers', unexpected.length === 0, unexpected.join(' ') || 'none');

await browser.close();
own.server.close();
other.server.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\nIsolation: ${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
