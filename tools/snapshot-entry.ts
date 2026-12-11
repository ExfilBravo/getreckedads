// Node entry: compiles assets/lists into the bundled engine snapshot.
import fs from 'node:fs';
import path from 'node:path';
import { compile, type ListSource } from '../src/background/compile';
import { CATALOG } from '../src/shared/settings';

export function buildSnapshot(root: string, outDir: string) {
  const sources: ListSource[] = CATALOG.filter((l) => l.default).map((l) => ({
    id: l.id,
    trusted: l.trusted,
    format: l.format,
    text: fs.readFileSync(path.join(root, 'assets/lists', `${l.id}.txt`), 'utf8'),
  }));
  const res = compile(sources, fs.readFileSync(path.join(root, 'assets/resources.json'), 'utf8'));
  const bytes = res.engine.serialize();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'engine.bin'), bytes);
  const a = res.attribution;
  const attr = Buffer.alloc(4 + a.ids.byteLength + a.lists.byteLength);
  attr.writeUInt32LE(a.ids.length, 0);
  Buffer.from(a.ids.buffer, a.ids.byteOffset, a.ids.byteLength).copy(attr, 4);
  Buffer.from(a.lists.buffer, a.lists.byteOffset, a.lists.byteLength).copy(attr, 4 + a.ids.byteLength);
  fs.writeFileSync(path.join(outDir, 'attribution.bin'), attr);
  fs.writeFileSync(path.join(outDir, 'popup.txt'), res.popup);
  const meta = { builtAt: fs.readFileSync(path.join(root, 'assets/fetched-at.txt'), 'utf8').trim(), listIds: a.listIds, counts: res.counts };
  fs.writeFileSync(path.join(outDir, 'snapshot.json'), JSON.stringify(meta));
  return { ms: res.ms, size: bytes.length, counts: res.counts };
}
