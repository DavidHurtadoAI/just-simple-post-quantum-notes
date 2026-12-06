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
// These npm packages omit the license from their source commit f85444e5abd102b197bd2959880766de8dbaab3e.
const useZxcvbnLicense = new Set([
  '@zxcvbn-ts/core@4.3.0',
  '@zxcvbn-ts/language-common@4.2.0',
  '@zxcvbn-ts/language-en@4.1.2',
  '@zxcvbn-ts/language-es-es@4.1.3',
]);
const notices = await Promise.all([...packages].sort().map(async name => {
  const dir = join('node_modules', name);
  const { version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  const files = await readdir(dir);
  const license = files.find(file => /^licen[cs]e(?:\..*)?$/i.test(file));
  const licensePath = license ? join(dir, license)
    : useZxcvbnLicense.has(`${name}@${version}`) ? join('licenses', 'zxcvbn-ts.txt') : undefined;
  if (!licensePath) throw new Error(`Missing license for ${name} ${version}`);
  const noticePaths = files.filter(file => ['NOTICE.md', 'THIRD_PARTY_LICENSES.md'].includes(file)).map(file => join(dir, file));
  const texts = await Promise.all([licensePath, ...noticePaths].map(path => readFile(path, 'utf8')));
  return `## ${name} ${version}\n\n${texts.map(text => text.trim()).join('\n\n')}`;
}));
await writeFile('dist/THIRD-PARTY-NOTICES.md', '# Bundled third-party licenses\n\n' + notices.join('\n\n') + '\n');
await Promise.all(['manifest.json', 'styles.css', 'LICENSE'].map(file => copyFile(file, join('dist', file))));
