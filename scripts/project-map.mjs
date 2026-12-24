// Writes PROJECT_MAP.md: a short "where to work" guide plus one line per source file.
// Run with `npm run map` after adding, moving or renaming files.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

// Hooks may start this from any folder.
process.chdir(fileURLToPath(new URL('..', import.meta.url)));

const GUIDE = [
  ['App shell, panels, dialogs, shortcuts', 'src/App.tsx, src/components/'],
  ['Top toolbar and menus', 'src/components/TopToolbar.tsx'],
  ['Selected part panel', 'src/components/PropertyInspector.tsx'],
  ['Schematic drawing (2D)', 'src/canvas/'],
  ['3D view and 3D models', 'src/view3d/, src/view3d/models/'],
  ['Part library, search', 'src/catalog/, src/engine/catalog.ts'],
  ['Add a new part', 'src/engine/parts-extra/, src/engine/builtinDevices.ts'],
  ['Analog solver', 'src/engine/mna/, src/engine/models/, src/engine/sources/'],
  ['Digital logic, FPGA/Verilog', 'src/engine/digital/, src/engine/fpga/'],
  ['Simulation loop and worker', 'src/engine/worker/'],
  ['C/Arduino compiler and libraries, AVR emulation', 'src/engine/mcu/'],
  ['Board pinouts', 'src/engine/boardPinouts.ts'],
  ['AVR assembly, Python, blocks, debugger', 'src/code/, src/python/, src/blocks/, src/debugger/'],
  ['I2C/SPI devices and displays', 'src/engine/protocol/'],
  ['Scope, logic analyzer, DMM', 'src/components/instruments/, src/engine/analyzer/'],
  ['DC/AC/transient analysis, rule checks', 'src/analysis/, src/erc/'],
  ['Breadboard view, bench view', 'src/breadboard/, src/workbench/'],
  ['Lessons, help', 'src/lessons/, src/help/'],
  ['Import, export, share, offline', 'src/interchange/, src/export/, src/share/, public/sw.js'],
  ['App state', 'src/store/'],
  ['Publishing the live site', 'scripts/deploy-pages.mjs, vite.config.ts'],
];

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'scripts', 'tests'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter((f) => /\.(tsx?|mjs|js)$/.test(f) && existsSync(f))
  .sort();

/** The file's own leading comment if it has one, otherwise what it exports. */
function describe(text) {
  const head = text.match(/^\s*(?:\/\*\*?([\s\S]*?)\*\/|((?:\/\/.*\r?\n)+))/);
  if (head) {
    const words = (head[1] ?? head[2])
      .split('\n')
      .map((l) => l.replace(/^\s*(\*|\/\/)?\s?/, '').trim())
      .filter((l) => l && !/^(@|eslint|={3,}|-{3,})/.test(l))
      .join(' ');
    if (words) return words.length > 100 ? `${words.slice(0, 97)}...` : words;
  }
  const names = [...text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function|class|const|let|interface|type|enum)\s+([A-Za-z0-9_]+)/gm)].map(
    (m) => m[1],
  );
  const more = names.length > 4 ? ` +${names.length - 4}` : '';
  return names.length ? `exports ${names.slice(0, 4).join(', ')}${more}` : '';
}

const groups = new Map();
for (const f of files) {
  const dir = dirname(f);
  if (!groups.has(dir)) groups.set(dir, []);
  groups.get(dir).push(f);
}

const out = [
  '# Project map',
  '',
  'Read this instead of exploring the project. Open only the files your task needs.',
  'Do not read node_modules/ or dist/. Regenerate with `npm run map`.',
  '',
  'Browser circuit simulator: React, TypeScript, Vite, Zustand, react-three-fiber.',
  'Checks: `npx tsc -b`, `npx vitest run <name>`, `npx playwright test` (slow, run alone).',
  '',
  '## Where to work',
  '',
  ...GUIDE.map(([task, where]) => `- ${task}: ${where}`),
  '',
  '## Files (name, lines, what it is)',
];
for (const [dir, list] of groups) {
  out.push('', `### ${dir}/`);
  // Test names say enough on their own.
  if (dir.startsWith('tests')) {
    out.push(list.map((f) => basename(f)).join(', '));
    continue;
  }
  for (const f of list) {
    const text = readFileSync(f, 'utf8');
    out.push(`- ${basename(f)} (${text.split('\n').length}) ${describe(text)}`.trimEnd());
  }
}
writeFileSync('PROJECT_MAP.md', `${out.join('\n')}\n`);
console.log(`PROJECT_MAP.md: ${files.length} files`);
