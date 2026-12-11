// Web Worker: compiles filter lists off the background page's main thread so
// request blocking never stalls while lists are rebuilt.
import { compile, type ListSource } from './compile';

self.onmessage = (ev: MessageEvent<{ id: string; sources: ListSource[]; resourcesJson: string }>) => {
  const { id, sources, resourcesJson } = ev.data;
  try {
    const r = compile(sources, resourcesJson);
    const bytes = r.engine.serialize();
    (self as unknown as Worker).postMessage(
      { id, result: { bytes, attr: r.attribution, counts: r.counts, popup: r.popup, ms: r.ms } },
      [bytes.buffer, r.attribution.ids.buffer, r.attribution.lists.buffer],
    );
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, error: String((e as Error).stack || e) });
  }
};
