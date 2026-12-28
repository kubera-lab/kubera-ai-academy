// Sandbox design ported from kubera-claude-academy (PR #28/#29), MIT; see LICENSE.
// Runs learner JavaScript for real, inside a disposable Web Worker with a time limit.
// The worker has no access to the page, cookies or local storage, and is terminated after each run.
// Network and storage isolation is enforced by the browser, not by the source-text check in grade.ts:
//  1. the worker is started inside a disposable sandboxed iframe (opaque origin) whose own policy is
//     LEARNER_CSP (default-src 'none'); the blob: worker inherits it, so the browser blocks network requests under this policy,
//     including dynamic import() to this site or another one (found by GPT's review of PR #28);
//  2. lockDownWorkerScope() also removes network/storage APIs inside the worker (defence in depth).
// e2e/isolation.ts checks this on the production build by watching which requests servers actually receive.
import { evaluateCode, type CodeRun, type CodeTest } from '../engine/grade.ts';

/** Globals a learner's code must not reach inside the worker. */
export const BLOCKED_WORKER_GLOBALS = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts',
  'indexedDB', 'caches', 'BroadcastChannel', 'Request', 'Response', 'Headers',
  'Worker', 'SharedWorker', 'RTCPeerConnection', 'navigator',
] as const;

/**
 * Removes the blocked globals from `scope` and from every prototype in its chain that owns them.
 * Each one is redefined as a non-writable, non-configurable `undefined`, so it cannot be put back.
 * Self-contained on purpose: it is serialised into the worker source with Function.prototype.toString().
 */
export function lockDownWorkerScope(scope: object, names: readonly string[]): string[] {
  const blocked: string[] = [];
  for (const name of names) {
    let o: object | null = scope;
    while (o && o !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(o, name)) {
        try {
          Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false, enumerable: false });
          blocked.push(name);
        } catch {
          // already non-configurable: leave it; the CSP layer still applies
        }
      }
      o = Object.getPrototypeOf(o);
    }
  }
  return blocked;
}

const WORKER_SRC = `const lockDownWorkerScope = ${lockDownWorkerScope.toString()};
lockDownWorkerScope(self, ${JSON.stringify(BLOCKED_WORKER_GLOBALS)});
const evaluateCode = ${evaluateCode.toString()};
self.onmessage = (e) => { const d = e.data; self.postMessage(evaluateCode(d.src, d.fnName, d.tests)); };`;

/**
 * Policy for the learner's context only. The page keeps its own, looser policy (it must load its scripts and
 * sql-wasm.wasm). default-src 'none' closes every network path, including dynamic import() and importScripts to
 * this site or any other, fetch/XHR/WebSocket/EventSource; blob: is needed to start the worker, 'unsafe-eval'
 * for evaluateCode (new Function).
 */
export const LEARNER_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// A disposable sandboxed frame (opaque origin: no cookies, localStorage, indexedDB of the site) with LEARNER_CSP.
// It starts a blob: worker, which inherits the frame's policy, and passes the result back to the page.
const FRAME_HTML = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${LEARNER_CSP}"><script>
addEventListener('message', function (e) {
  if (e.source !== parent || !e.data || typeof e.data.nonce !== 'string') return;
  var d = e.data, w;
  var reply = function (result) { parent.postMessage({ nonce: d.nonce, result: result }, '*'); };
  try { w = new Worker(URL.createObjectURL(new Blob([d.workerSrc], { type: 'text/javascript' }))); }
  catch (err) { reply({ compileError: 'runner blocked: ' + (err && err.message), runs: [] }); return; }
  w.onmessage = function (m) { reply(m.data); };
  w.onerror = function (m) { m.preventDefault(); reply({ compileError: m.message || 'error', runs: [] }); };
  w.postMessage(d.payload);
});
<\/script>`;

type RunResult = { compileError?: string; runs: CodeRun[] } | 'timeout';

export function runInWorker(src: string, fnName: string, tests: CodeTest[], timeoutMs = 2000): Promise<RunResult> {
  return new Promise((resolve) => {
    const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('');
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts'); // no allow-same-origin: opaque origin, no site storage
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
    frame.srcdoc = FRAME_HTML;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (v: RunResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(guard);
      window.removeEventListener('message', onMsg);
      frame.remove(); // discarding the frame terminates its worker (also an endless loop)
      resolve(v);
    };
    const onMsg = (e: MessageEvent) => {
      if (e.source === frame.contentWindow && e.origin === 'null' && e.data && e.data.nonce === nonce) done(e.data.result as RunResult);
    };
    const guard = setTimeout(() => done('timeout'), timeoutMs + 5000); // frame never loaded
    window.addEventListener('message', onMsg);
    frame.addEventListener('load', () => {
      timer = setTimeout(() => done('timeout'), timeoutMs);
      frame.contentWindow?.postMessage({
        nonce, workerSrc: WORKER_SRC,
        payload: { src, fnName, tests: tests.map(({ id, args, expect, tol }) => ({ id, args, expect, tol })) },
      }, '*');
    }, { once: true });
    document.body.appendChild(frame);
  });
}
