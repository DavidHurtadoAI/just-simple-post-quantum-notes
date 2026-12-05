import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createNote, openNote } from '../src/crypto.ts';
import { NoteStore } from '../src/storage.ts';

const root = await realpath(resolve(import.meta.dirname, '../../../@Nexus-dev'));
if (!/[\\/]@Obsidian-dev[\\/]@Nexus-dev$/i.test(root)) throw new Error('Unexpected test vault.');
const phrase = 'Fictitious passphrase for the forced-close test 0439';
const baseline = '# Forced-close QA\n\nEncrypted version saved before forced termination.';
const encoder = new TextEncoder();
const [action, ...args] = process.argv.slice(2);
const fixturePattern = /^Pruebas\/JSPQ-forced-close-QA-[a-f0-9]{12}\.jspq$/;

if (action === 'create') {
  const store = new NoteStore(root);
  const fixtures = [];
  for (const mode of ['pending', 'during-replace']) {
    const path = `Pruebas/JSPQ-forced-close-QA-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}.jspq`;
    const empty = await createNote(encoder.encode(phrase));
    const opened = await openNote(empty, encoder.encode(phrase));
    const sealed = await opened.key.seal(encoder.encode(baseline));
    opened.key.destroy();
    await store.save(path, sealed);
    fixtures.push({ mode, path });
  }
  console.log(JSON.stringify({ fixtures, start: Date.now() }));
} else if (action === 'scan') {
  const [started, ...traces] = args;
  const proofs = traces.map(value => JSON.parse(value));
  for (const { path, temporary, marker } of proofs) {
    if (!fixturePattern.test(path) || !/^JSPQ-QA-[0-9a-f-]{36}$/.test(marker)
        || (temporary && !/^\.jspq-[0-9a-f-]{36}\.tmp$/.test(temporary))) {
      throw new Error('Unexpected values in the test record.');
    }
  }
  if (!proofs.length || !Number.isSafeInteger(Number(started))) throw new Error('Missing forced-close test data.');

  const strings = [phrase, ...proofs.map(proof => proof.marker)];
  const patterns = strings.flatMap(value => [Buffer.from(value, 'utf8'), Buffer.from(value, 'utf16le')]);
  const overlap = Math.max(...patterns.map(pattern => pattern.length)) - 1;
  const roamingObsidian = join(process.env.APPDATA, 'Obsidian');
  const local = process.env.LOCALAPPDATA;
  const scope = [
    { name: '@Nexus-dev configuration and temporary files', path: root },
    { name: 'Obsidian profile caches, file recovery, and Crashpad', path: roamingObsidian },
    { name: 'User temporary files modified during the test', path: tmpdir(), since: Number(started) - 1000 },
    { name: 'User crash dumps', path: join(local, 'CrashDumps'), since: Number(started) - 1000 },
    { name: 'User Windows Error Reporting files', path: join(local, 'Microsoft', 'Windows', 'WER'), since: Number(started) - 1000 },
  ];

  const reports = await Promise.all(scope.map(async scopeEntry => {
    const report = { scope: scopeEntry.name, readable: 0, unreadable: 0, lockFiles: 0, hits: [], dumps: 0, absent: false };
    async function scan(path, top = false) {
      try {
        const info = await lstat(path);
        if (info.isDirectory()) {
          for (const entry of await readdir(path)) await scan(join(path, entry));
        } else if (info.isFile() && (!scopeEntry.since || info.mtimeMs >= scopeEntry.since || info.birthtimeMs >= scopeEntry.since)) {
          if (path.endsWith('.dmp') && info.mtimeMs >= Number(started) - 1000) report.dumps++;
          let previous = Buffer.alloc(0);
          for await (const chunk of createReadStream(path)) {
            const block = Buffer.concat([previous, chunk]);
            if (patterns.some(pattern => block.includes(pattern))) {
              report.hits.push(relative(scopeEntry.path, path));
              break;
            }
            previous = block.subarray(-overlap);
          }
          report.readable++;
        }
      } catch (error) {
        if (top && error.code === 'ENOENT') report.absent = true;
        else if (error.code !== 'ENOENT') {
          report.unreadable++;
          if (/^(?:LOCK|SingletonLock|lockfile)$/i.test(basename(path))) report.lockFiles++;
        }
      }
    }
    await scan(scopeEntry.path, true);
    return report;
  }));
  async function decrypt(path) {
    const bytes = new Uint8Array(await readFile(path));
    const opened = await openNote(bytes, encoder.encode(phrase));
    opened.key.destroy();
    return opened.text;
  }
  const decrypted = [];
  for (const proof of proofs) {
    const text = await decrypt(join(root, proof.path));
    const verify = { mode: proof.mode, originalIntact: text === baseline };
    if (proof.temporary) {
      const temporary = await decrypt(join(root, dirname(proof.path), proof.temporary));
      verify.temporaryAuthenticated = temporary === baseline + '\n' + proof.marker;
    }
    decrypted.push(verify);
  }
  console.log(JSON.stringify({ reports, decrypted }));
} else {
  throw new Error('Unknown test action.');
}
