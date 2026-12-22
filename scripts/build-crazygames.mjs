// Writes the CrazyGames upload to dist/crazygames: the same game files, with the platform flag and SDK added to index.html.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const out = new URL('dist/crazygames/', root);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ['app.js', 'game.js', 'quick.js', 'voice.js', 'portal.js', 'firebase-config.js', 'style.css']) cpSync(new URL(f, root), new URL(f, out));
const html = readFileSync(new URL('index.html', root), 'utf8')
  .replace('<html lang="en">', '<html lang="en" data-platform="crazygames">')
  .replace('</head>', '  <script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>\n</head>');
assert(html.includes('data-platform="crazygames"') && html.includes('crazygames-sdk-v3.js'), 'index.html changed: update the replacements');
writeFileSync(new URL('index.html', out), html);
console.log('Built dist/crazygames');
