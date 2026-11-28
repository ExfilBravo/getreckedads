// node --test tests/unit/ : link cleaning and redirect unwrapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const out = path.resolve('.build/links.test.bundle.mjs');
await esbuild.build({ entryPoints: ['src/shared/links.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { cleanUrl, unwrapUrl } = await import(pathToFileURL(out).href);

test('strips common tracking parameters, keeps real ones', () => {
  assert.equal(cleanUrl('https://shop.example/item?id=5&utm_source=x&utm_medium=y&fbclid=abc&gclid=1'), 'https://shop.example/item?id=5');
  assert.equal(cleanUrl('https://a.example/?q=cats&mc_eid=9#top'), 'https://a.example/?q=cats#top');
  assert.equal(cleanUrl('https://a.example/?utm_source=only'), 'https://a.example/');
  assert.equal(cleanUrl('https://a.example/?page=2'), null);
});

test('site-specific parameters only on their sites', () => {
  assert.equal(cleanUrl('https://youtu.be/dQw4w9WgXcQ?si=abcdef'), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(cleanUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&pp=ygUE'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(cleanUrl('https://example.com/?si=keep'), null);
});

test('unwraps known redirect wrappers', () => {
  assert.equal(unwrapUrl('https://www.google.com/url?q=https://example.com/a&sa=D'), 'https://example.com/a');
  assert.equal(unwrapUrl('https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2F&h=x'), 'https://example.com/');
  assert.equal(unwrapUrl('https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.org%2F&event=x'), 'https://example.org/');
  assert.equal(unwrapUrl('https://steamcommunity.com/linkfilter/?u=https://example.net/'), 'https://example.net/');
  assert.equal(unwrapUrl('https://out.reddit.com/t3_x?url=https%3A%2F%2Fexample.com%2F&token=1'), 'https://example.com/');
});

test('never unwraps to non-http targets or security scanners', () => {
  assert.equal(unwrapUrl('https://www.google.com/url?q=javascript:alert(1)'), null);
  assert.equal(unwrapUrl('https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com'), null);
  assert.equal(unwrapUrl('https://example.com/url?q=https://evil.example/'), null);
});
