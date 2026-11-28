// TEST BUILDS ONLY: lets the e2e harness talk to the background page from a
// control page served on 127.0.0.1, since WebDriver cannot open extension pages.
window.addEventListener('message', async (ev) => {
  if (ev.source !== window || !ev.data || ev.data.__grTest === undefined) return;
  const { __grTest: id, msg } = ev.data;
  let result: unknown;
  let error: string | undefined;
  try { result = await browser.runtime.sendMessage(msg); } catch (e) { error = String(e); }
  window.postMessage({ __grTestReply: id, result: JSON.parse(JSON.stringify(result ?? null)), error }, '*');
});
