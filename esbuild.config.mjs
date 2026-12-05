import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

await mkdir('dist', { recursive: true });
const result = await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  bundle: true,
  metafile: true,
  legalComments: 'eof',
  external: [
    'obsidian', 'node:*', '@codemirror/state', '@codemirror/view', '@codemirror/language',
    '@codemirror/commands', '@codemirror/autocomplete', '@lezer/common', '@lezer/highlight',
  ],
});

const packages = new Set(
  Object.keys(result.metafile.inputs)
    .map(file => /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1])
    .filter(Boolean),
);
const notices = await Promise.all([...packages].sort().map(async name => {
  const dir = join('node_modules', name);
  const license = (await readdir(dir)).find(file => /^licen[cs]e(?:\..*)?$/i.test(file));
  if (!license) throw new Error(`Missing license for ${name}`);
  const { version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  return `## ${name} ${version}\n\n${(await readFile(join(dir, license), 'utf8')).trim()}`;
}));
await writeFile('dist/THIRD-PARTY-NOTICES.md', '# Bundled third-party licenses\n\n' + notices.join('\n\n') + '\n');
await Promise.all(['manifest.json', 'styles.css', 'LICENSE'].map(file => copyFile(file, join('dist', file))));
