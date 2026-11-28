// Small client for addons.mozilla.org's API (v5), authenticated with the key in
// amo-credentials.json (JWT, never printed).
//   node tools/amo-api.mjs GET <path>             e.g. accounts/profile/
//   node tools/amo-api.mjs PATCH <path> <json-file>
//   node tools/amo-api.mjs UPLOAD <path> <field> <file> [extra-json]   (multipart POST)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cred = JSON.parse(fs.readFileSync(path.join(root, 'amo-credentials.json'), 'utf8'));
const API = 'https://addons.mozilla.org/api/v5/';

const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: cred.issuer, jti: crypto.randomUUID(), iat: now, exp: now + 60 }));
  const sig = b64u(crypto.createHmac('sha256', cred.secret).update(`${head}.${body}`).digest());
  return `${head}.${body}.${sig}`;
}

export async function amo(method, p, { json, form } = {}) {
  const headers = { Authorization: `JWT ${jwt()}` };
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const res = await fetch(API + p.replace(/^\//, ''), { method, headers, body });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [method, p, a, b, c] = process.argv.slice(2);
  let r;
  if (method === 'UPLOAD') {
    const form = new FormData();
    form.append(a, new Blob([fs.readFileSync(b)]), path.basename(b));
    for (const [k, v] of Object.entries(c ? JSON.parse(c) : {})) form.append(k, String(v));
    r = await amo('POST', p, { form });
  } else {
    r = await amo(method, p, a ? { json: JSON.parse(fs.readFileSync(a, 'utf8')) } : {});
  }
  console.log(r.status, typeof r.data === 'string' ? r.data.slice(0, 2000) : JSON.stringify(r.data, null, 1).slice(0, 6000));
}
