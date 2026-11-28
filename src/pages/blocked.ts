import { CATALOG } from '../shared/settings';
// "Strict blocking" page shown instead of a blocked top-level navigation.
const info = JSON.parse(decodeURIComponent(location.hash.slice(1) || '%7B%7D')) as { url?: string; filter?: string; list?: string };
const url = info.url || '';
document.getElementById('url')!.textContent = url;
const why = document.getElementById('why')!;
if (info.filter) {
  why.append('Rule ');
  const code = document.createElement('code');
  code.textContent = info.filter;
  why.append(code);
  if (info.list) why.append(` from ${CATALOG.find((l) => l.id === info.list)?.title || (info.list === 'my-filters' ? 'My filters' : info.list)}`);
}
document.getElementById('back')!.addEventListener('click', () => { if (history.length > 1) history.back(); else window.close(); });
document.getElementById('once')!.addEventListener('click', async () => {
  await browser.runtime.sendMessage({ type: 'blocked:allow', url, scope: 'once' });
  location.replace(url);
});
document.getElementById('always')!.addEventListener('click', async () => {
  await browser.runtime.sendMessage({ type: 'blocked:allow', url, scope: 'site' });
  location.replace(url);
});
