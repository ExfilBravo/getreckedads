// Puts the logo on the add-on's store page (Mozilla makes the smaller sizes from it).
//   node tools/amo-icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { amo } from './amo-api.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADDON = 'addons/addon/getrreckedads@effectiverange/';
const form = new FormData();
form.append('icon', new Blob([fs.readFileSync(path.join(root, 'src/static/icons/icon-128.png'))], { type: 'image/png' }), 'icon-128.png');
const r = await amo('PATCH', ADDON, { form });
console.log(r.status, r.status < 300 ? r.data.icon_url : JSON.stringify(r.data).slice(0, 400));
if (r.status >= 300) process.exit(1);
