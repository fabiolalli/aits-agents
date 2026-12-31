// Fails when plugins/aits, skills/aits or directory/ differ from what the spec generates: adapters are never edited by hand.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aits-adapters-'));
execFileSync('node', ['dist/aits.mjs', 'build', '--target', 'all', '--out', out], { stdio: 'ignore' });
const list = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort() : []);
const diffs = [];
for (const rel of ['plugins/aits', 'skills/aits', 'directory/aits-decisions']) {
  const a = path.join(out, rel), b = rel;
  const files = new Set([...list(a), ...list(b)]);
  for (const f of files) {
    const pa = path.join(a, f), pb = path.join(b, f);
    if (!fs.existsSync(pa) || !fs.existsSync(pb) || !fs.readFileSync(pa).equals(fs.readFileSync(pb))) diffs.push(path.join(rel, f));
  }
}
// The marketplace entry is written by hand: its version has to follow the plugin it lists.
const plugin = JSON.parse(fs.readFileSync('plugins/aits/.claude-plugin/plugin.json', 'utf8')).version;
const listed = JSON.parse(fs.readFileSync('.claude-plugin/marketplace.json', 'utf8')).plugins.find((p) => p.name === 'aits').version;
if (listed !== plugin) { console.error(`marketplace.json lists aits ${listed}, the plugin is ${plugin}`); process.exit(1); }
if (diffs.length) { console.error('adapters out of sync, run npm run build:adapters:\n' + diffs.join('\n')); process.exit(1); }
console.log('adapters in sync with spec/');
