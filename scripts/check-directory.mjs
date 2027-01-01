// Checks the directory edition against the rules a public plugin directory applies to publishers it
// has not verified: text and images only, nothing that runs. The directory's own validation decides;
// this catches a regression before a release.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? 'directory/aits-decisions';
const problems = [];
const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(dir, f)).isFile());
let textBytes = 0;
for (const f of files) {
  const buf = fs.readFileSync(path.join(dir, f));
  const base = path.basename(f);
  if (/\.(png|jpe?g)$/i.test(f)) continue;
  textBytes += buf.length;
  if (!/\.(md|json|ya?ml)$/.test(f) && base !== 'LICENSE') problems.push(`${f}: file type not accepted`);
  if (/^(hooks|\.mcp|\.lsp|monitors|settings|package|package-lock)\.json$/.test(base) || /^(claude|claude\.local|agents)\.md$/i.test(base)) problems.push(`${f}: name reserved for something that runs or configures the client`);
  const text = buf.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buf) || text.includes('\0')) problems.push(`${f}: not clean UTF-8`);
  if (text.startsWith('#!')) problems.push(`${f}: starts with #!`);
  if (buf.length > 256 * 1024) problems.push(`${f}: over 256 KiB`);
  if (/\b(aits\.mjs|npx|npm (i|install|ci|run)|pip install|curl )/.test(text)) problems.push(`${f}: names a command to run`);
  if (/^\s*!`/m.test(text)) problems.push(`${f}: inline shell line`);
  if (/\$\((?!\{)|\$CLAUDE|AITS_PLUGIN_ROOT/.test(text)) problems.push(`${f}: shell variable or substitution`);
  if (/(^|[\s(])@[A-Za-z~./]/m.test(text.replace(/```[\s\S]*?```/g, ''))) problems.push(`${f}: an @ reference outside code`);
  if (/\.md$/.test(f) && /^(agents|commands)\//.test(f)) {
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
    if (!fm) problems.push(`${f}: no front matter`);
    else for (const l of fm.split('\n')) if (!/^[a-z-]+: ("(\\.|[^"\\])*")$/.test(l)) problems.push(`${f}: front matter line is not key: "value": ${l.slice(0, 60)}`);
    if (/^(hooks|mcpServers|allowed-tools):/m.test(fm ?? '')) problems.push(`${f}: front matter grants something`);
  }
  // Every file the text points to has to exist in this edition.
  for (const m of text.matchAll(/`(?:\$\{CLAUDE_PLUGIN_ROOT\}\/)?\/?((?:references|playbooks|graphs|schemas|templates|agents)\/[a-z0-9_.-]+\.(?:md|json|yaml))`/g)) if (!fs.existsSync(path.join(dir, m[1]))) problems.push(`${f}: points to ${m[1]}, which is not there`);
}
if (textBytes > 500 * 1024) problems.push(`text files are ${Math.round(textBytes / 1024)} KiB, limit 500`);
const readmeFile = path.join(dir, 'README.md');
const readme = (fs.existsSync(readmeFile) ? fs.readFileSync(readmeFile, 'utf8') : '').replace(/```[\s\S]*?```/g, '');
if (readme.split(/\s+/).length < 40) problems.push('README.md: under 40 words');
const need = ['LICENSE', 'PRIVACY.md', '.claude-plugin/plugin.json', '.claude-plugin/icon.png'];
for (const n of need) if (!fs.existsSync(path.join(dir, n))) problems.push(`${n}: missing`);
if (!problems.some((p) => p.includes('icon'))) {
  const png = fs.readFileSync(path.join(dir, '.claude-plugin/icon.png'));
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (w !== h || w < 512 || w > 2048 || png.length > 2 * 1024 * 1024) problems.push(`icon.png: ${w}x${h}, ${png.length} bytes`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`${dir}: ${files.length} files, ${Math.round(textBytes / 1024)} KiB of text, nothing that runs`);
