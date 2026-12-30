// Updating the add-on: an engine saved by an older compiler is rebuilt once,
// and the rebuilt one is then reused on later starts.
import { start, serve, waitForEngine, sleep, UUID } from './harness.mjs';

const PORT = 8799;
const srv = await serve(PORT, {});
const { browser, close, ctl, ext } = await start({ port: PORT });
let failures = 0;
let step = 'start';
const check = (name, pass, extra = '') => { console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!pass) failures++; };
// One of our own pages, kept open: it can reach the add-on's database.
const mine = await browser.newPage();
await mine.goto(`moz-extension://${UUID}/blocked.html`).catch(() => {});
await sleep(800);
const own = (fn, arg) => mine.evaluate(fn, arg);
const saved = (strip) => own(async (strip) => {
  const db = await new Promise((r, j) => { const q = indexedDB.open('grads', 1); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
  const e = await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').get('engine'); q.onsuccess = () => r(q.result); });
  if (e && strip) { delete e.compiler; await new Promise((r) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(e, 'engine'); t.oncomplete = r; }); }
  db.close();
  return e ? { compiler: e.compiler, builtAt: e.builtAt } : null;
}, strip);
// Restarts the background page: the same start-up code as after an update.
const restart = async () => {
  await own(() => { browser.extension.getBackgroundPage().location.reload(); }).catch(() => {});
  await sleep(2000);
  await ctl.reload();
  await waitForEngine(ext, 15000);
};
const settled = async () => { for (let i = 0; i < 40; i++) { const { engine } = await ext({ type: 'dash:get' }); if (!engine.updating && engine.source !== 'bundled') return engine; await sleep(500); } return (await ext({ type: 'dash:get' })).engine; };
try {
  await waitForEngine(ext);
  await ext({ type: 'lists:update' });
  const first = await saved(false);
  check('a built engine is saved with its compiler version', first?.compiler >= 2, JSON.stringify(first));
  step = 'strip';
  await saved(true); // as 0.4.3 left it
  step = 'restart';
  await restart();
  step = 'settle';
  const after = await settled();
  const second = await saved(false);
  check('an engine from an older version is rebuilt', after.source === 'rebuilt' && second.compiler === first.compiler && second.builtAt > first.builtAt, `${after.source} ${JSON.stringify(second)} ${after.lastError || ''}`);
  step = 'second restart';
  await restart();
  const again = await settled();
  check('the rebuilt engine is reused at the next start', again.source === 'cache' && (await saved(false)).builtAt === second.builtAt, again.source);
} catch (e) { console.log('FAIL', step, e.message); failures++; } finally { await close(); srv.close(); }
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
