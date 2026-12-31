import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { changePassphrase, checkEnvelope, createNote, openNote } from '../src/crypto.ts';
import { NoteStore } from '../src/storage.ts';

const encode = value => new TextEncoder().encode(value);
const oldPhrase = () => encode('fictitious old passphrase for tests');
const newPhrase = () => encode('fictitious new passphrase for tests');
const content = '# Test content only\n\nPrivate-Ω-🗝-7C20A9E4';
const file = 'demo.md_';

async function noteWithContent() {
  const { key } = await openNote(await createNote(oldPhrase()), oldPhrase());
  const bytes = await key.seal(encode(content));
  key.destroy();
  return bytes;
}

test('changes the passphrase, keeps the content, and leaves no copy beside the note', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'just-simple-vault-passphrase-'));
  try {
    const store = new NoteStore(directory);
    const original = await noteWithContent();
    await store.save(file, original);

    const current = oldPhrase();
    const next = newPhrase();
    const changed = await changePassphrase(original, current, next);
    assert.ok(current.every(byte => byte === 0) && next.every(byte => byte === 0));
    assert.notDeepEqual(changed.subarray(8, 24), original.subarray(8, 24), 'the salt must be new');

    let checkpoints = 0;
    await assert.rejects(store.replace(file, original, changed, () => ++checkpoints === 1), /canceled/);
    assert.deepEqual(await store.read(file), original);
    await assert.rejects(store.replace(file, changed, changed, () => true), /changed outside the editor/);
    assert.deepEqual(await store.read(file), original);

    await store.replace(file, original, changed, () => true);
    assert.deepEqual(await readdir(directory), [file]);
    const saved = await store.read(file);
    const opened = await openNote(saved, newPhrase());
    assert.equal(opened.text, content);
    opened.key.destroy();
    await assert.rejects(openNote(saved, oldPhrase()), /Incorrect passphrase/);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test('an incorrect current passphrase or a cancellation produces no replacement', async () => {
  const original = await createNote(oldPhrase());
  const wrong = encode('incorrect passphrase');
  const next = newPhrase();
  await assert.rejects(changePassphrase(original, wrong, next), /Incorrect passphrase or damaged encrypted file/);
  assert.ok(wrong.every(byte => byte === 0) && next.every(byte => byte === 0));

  let checkpoints = 0;
  const canceled = newPhrase();
  await assert.rejects(changePassphrase(original, oldPhrase(), canceled, () => ++checkpoints < 2), /canceled/);
  assert.ok(canceled.every(byte => byte === 0));
});

test('changing the passphrase of a 0.4.4 note saves it in the current format', async () => {
  const legacy = new Uint8Array(Buffer.from(
    await readFile(new URL('./fixtures/0.4.4.md_.base64', import.meta.url), 'utf8'), 'base64',
  ));
  const legacyPhrase = () => encode('PQN legacy fixture passphrase 0.4.4');
  const changed = await changePassphrase(legacy, legacyPhrase(), newPhrase());
  assert.equal(checkEnvelope(changed), 2);
  const opened = await openNote(changed, newPhrase());
  assert.equal(opened.text, (await openNote(legacy, legacyPhrase())).text);
  opened.key.destroy();
});
