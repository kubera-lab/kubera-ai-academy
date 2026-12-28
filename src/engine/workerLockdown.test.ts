// Sandbox design ported from kubera-claude-academy (PR #28/#29), MIT; see LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCKED_WORKER_GLOBALS, lockDownWorkerScope } from '../runtime/code.ts';

// A stand-in for a worker global: network APIs live both on the object and on its prototype,
// as they do on DedicatedWorkerGlobalScope / WorkerGlobalScope in browsers.
function fakeWorkerScope() {
  const proto = { fetch: () => 'net', importScripts: () => 'net', indexedDB: {} as object };
  const scope = Object.create(proto) as Record<string, unknown>;
  scope.XMLHttpRequest = function XHR() {};
  scope.WebSocket = function WS() {};
  scope.keepMe = 42;
  return { scope, proto };
}

test('network and storage APIs are removed from the scope and its prototypes', () => {
  const { scope, proto } = fakeWorkerScope();
  lockDownWorkerScope(scope, BLOCKED_WORKER_GLOBALS);
  for (const name of ['fetch', 'importScripts', 'indexedDB', 'XMLHttpRequest', 'WebSocket']) {
    assert.equal(scope[name], undefined, `${name} still reachable on scope`);
  }
  assert.equal((proto as Record<string, unknown>).fetch, undefined, 'fetch still reachable on prototype');
  assert.equal(scope.keepMe, 42, 'unrelated globals must stay');
});

test('learner code cannot reach or restore the original API', () => {
  const { scope, proto } = fakeWorkerScope();
  const original = proto.fetch;
  lockDownWorkerScope(scope, BLOCKED_WORKER_GLOBALS);
  // plain assignment to the locked, inherited property fails (modules are strict)
  assert.throws(() => { (scope as { fetch: unknown }).fetch = () => 'net'; }, TypeError);
  // the prototype slot itself cannot be redefined
  assert.throws(() => Object.defineProperty(proto, 'fetch', { value: original }), TypeError);
  // and the original function is no longer reachable anywhere on the chain
  let o: object | null = scope;
  while (o) {
    assert.notEqual(Object.getOwnPropertyDescriptor(o, 'fetch')?.value, original);
    o = Object.getPrototypeOf(o);
  }
});

test('nothing is added to Object.prototype', () => {
  const { scope } = fakeWorkerScope();
  lockDownWorkerScope(scope, BLOCKED_WORKER_GLOBALS);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'fetch'), false);
  assert.equal(({} as Record<string, unknown>).navigator, undefined);
});
