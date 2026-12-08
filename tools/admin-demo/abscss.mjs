import fs from 'node:fs'; import path from 'node:path';
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
for (const f of walk(process.argv[2] || 'out').filter(f => f.endsWith('.css'))) {
  let s = fs.readFileSync(f, 'utf8'); let changed = false;
  for (const m of [...s.matchAll(/url\(\s*['"]?(\/(?!\/)[^'")]+)['"]?\s*\)/g)]) {
    const rel = m[1].slice(1).split(/[?#]/)[0]; const dest = path.join(process.argv[2] || 'out', rel);
    if (!fs.existsSync(dest)) { const r = await fetch('http://127.0.0.1:18095/' + rel); if (r.ok) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer())); console.log('got', rel); } else console.log('miss', rel, r.status); }
    changed = true;
  }
  if (changed) { s = s.replace(/url\(\s*(['"]?)\/(?!\/)/g, 'url($1/demo/'); fs.writeFileSync(f, s); console.log('rewrote', f); }
}
