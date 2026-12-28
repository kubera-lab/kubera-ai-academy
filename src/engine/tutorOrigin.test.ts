import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../../functions/api/tutor.ts';

const url = 'https://academy.example/api/tutor';
const request = (origin?: string) => new Request(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(origin !== undefined ? { origin } : {}) },
  body: JSON.stringify({ lessonId: 'test', question: 'What is SQL?', lang: 'en' }),
});

test('malformed and opaque Origin headers return 400 without contacting AI', async () => {
  for (const origin of ['not a URL', 'null', '']) {
    const response = await onRequestPost({ request: request(origin), env: {} });
    assert.equal(response.status, 400, origin);
    assert.deepEqual(await response.json(), { error: 'bad_request' });
  }
});

test('cross-origin, wrong scheme, and URL-with-path Origin headers return 400', async () => {
  for (const origin of ['https://other.example', 'http://academy.example', 'https://academy.example/extra', 'https://user@academy.example']) {
    const response = await onRequestPost({ request: request(origin), env: {} });
    assert.equal(response.status, 400, origin);
  }
});

test('same-origin and absent Origin continue to normal request checks', async () => {
  for (const origin of ['https://academy.example', undefined]) {
    const response = await onRequestPost({ request: request(origin), env: {} });
    assert.equal(response.status, 503); // AI is deliberately absent, no network calls.
    assert.deepEqual(await response.json(), { error: 'unavailable' });
  }
});
