import assert from 'node:assert/strict';
import * as native from 'node:crypto';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { checkEnvelope, createNote, derivePassword, openNote, prepareMigration } from '../src/crypto.ts';
import { NoteStore } from '../src/storage.ts';

const encode = value => new TextEncoder().encode(value);
const phrase = () => encode('fictitious passphrase used for testing');
const content = '# Test content only\n\nPrivate-Ω-🗝-1B52D178';
const file = 'demo.md_';
// Generated using src/crypto.ts from the 0.4.4 tag, with a synthetic passphrase and note.
const legacy = new Uint8Array(Buffer.from(
  await readFile(new URL('./fixtures/0.4.4.md_.base64', import.meta.url), 'utf8'), 'base64',
));
const legacyPhrase = () => encode('PQN legacy fixture passphrase 0.4.4');
const legacyContent = '# Legacy note from 0.4.4\n\nMigration fixture · café · Ω · 🗝\n- [x] Keep the original bytes\n';

test('encrypts new and edited notes, reopens content, and preserves the latest version on conflict', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'just-simple-post-quantum-cipher-'));
  try {
    const store = new NoteStore(directory);
    const pass = phrase();
    const original = await createNote(pass);
    assert.equal(checkEnvelope(original), 2);
    assert.equal(original.length, 52);
    assert.ok(pass.every(byte => byte === 0));
    await store.save(file, original);
    assert.deepEqual(await readdir(directory), [file]);
    await assert.rejects(store.save('plaintext.md_', encode(content)), /format/i);
    await assert.rejects(store.save('unexpected.bin', original), /Invalid note path/);
    assert.deepEqual(await readdir(directory), [file]);
    await assert.rejects(store.save(file, original), { code: 'EEXIST' });
    const first = await openNote(await store.read(file), phrase());
    assert.equal(first.text, '');
    const plaintext = encode(content);
    const edited = await first.key.seal(plaintext);
    assert.ok(plaintext.every(byte => byte === 0));
    const fresh = await first.key.seal(encode(content));
    assert.deepEqual(edited.subarray(0, 24), original.subarray(0, 24));
    assert.notDeepEqual(edited.subarray(24, 36), fresh.subarray(24, 36));
    first.key.destroy();
    await assert.rejects(first.key.seal(encode(content)), /locked/);
    await store.save(file, edited, original);
    await assert.rejects(store.save(file, fresh, original), /changed outside the editor/);
    const disk = await readFile(join(directory, file));
    assert.deepEqual(new Uint8Array(disk), edited);
    assert.equal(disk.includes('Private-'), false);
    assert.equal(disk.includes('fictitious passphrase'), false);
    const reopened = await openNote(await store.read(file), phrase());
    assert.equal(reopened.text, content);
    reopened.key.destroy();
    assert.deepEqual(await readdir(directory), [file]);
  } finally {
    await unlink(join(directory, file)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
});

test('rejects an incorrect passphrase and tampered files', async () => {
  const bytes = await createNote(phrase());
  await assert.rejects(openNote(bytes, encode('wrong passphrase')), /Incorrect passphrase or damaged encrypted file/);
  const tampered = bytes.slice();
  tampered[tampered.length - 1] ^= 1;
  await assert.rejects(openNote(tampered, phrase()), /Incorrect passphrase or damaged encrypted file/);
  for (const offset of [8, 24, 36]) {
    const changed = bytes.slice();
    changed[offset] ^= 1;
    await assert.rejects(openNote(changed, phrase()), /Incorrect passphrase or damaged encrypted file/);
  }
  const unsupported = bytes.slice();
  unsupported[7] = 3;
  await assert.rejects(openNote(unsupported, phrase()), /format/i);
  await assert.rejects(openNote(bytes.subarray(0, 40), phrase()), /format/i);
});

test('opens a file written by 0.4.4 and migrates it byte-for-byte using the same phrase', async () => {
  assert.equal(checkEnvelope(legacy), 1);
  assert.deepEqual(await openNote(legacy, legacyPhrase()), { key: null, text: legacyContent });
  const wrong = encode('incorrect passphrase');
  await assert.rejects(prepareMigration(legacy, wrong), /Incorrect passphrase or damaged encrypted file/);
  assert.ok(wrong.every(byte => byte === 0));
  const corrupted = legacy.slice();
  corrupted[148] ^= 1;
  await assert.rejects(prepareMigration(corrupted, legacyPhrase()), /damaged encrypted file/);

  const pass = legacyPhrase();
  const converted = await prepareMigration(legacy, pass);
  try {
    assert.ok(pass.every(byte => byte === 0));
    assert.equal(checkEnvelope(converted.ciphertext), 2);
    assert.equal(converted.text, legacyContent);
    const bytes = converted.ciphertext;
    assert.notDeepEqual(bytes.subarray(8, 24), legacy.subarray(8, 24));
    assert.equal(bytes.length, 52 + encode(legacyContent).length);
    const derived = await derivePassword(legacyPhrase(), bytes.subarray(8, 24));
    const key = await crypto.subtle.importKey('raw', derived, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.subarray(24, 36), additionalData: bytes.subarray(0, 36), tagLength: 128,
    }, key, bytes.subarray(36));
    assert.deepEqual(new Uint8Array(plain), encode(legacyContent));
  } finally {
    converted.key.destroy();
  }
});

test('migration preserves the original and an exact backup, including when replacement is canceled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'just-simple-vault-migration-'));
  try {
    const filename = join(directory, file);
    await writeFile(filename, legacy);
    const store = new NoteStore(directory);
    const converted = await prepareMigration(legacy, legacyPhrase());
    converted.key.destroy();
    await assert.rejects(store.save(file, converted.ciphertext, legacy), /must be migrated/);

    const changed = legacy.slice();
    changed[changed.length - 1] ^= 1;
    await writeFile(filename, changed);
    await assert.rejects(store.migrate(file, legacy, converted.ciphertext, () => true), /changed outside the editor/);
    assert.deepEqual(await store.read(file), changed);
    assert.deepEqual(await readdir(directory), [file]);
    await writeFile(filename, legacy);

    let checkpoints = 0;
    await assert.rejects(store.migrate(file, legacy, converted.ciphertext, () => ++checkpoints === 1), /canceled/);
    assert.deepEqual(await store.read(file), legacy);
    const interruptedBackup = (await readdir(directory)).find(name => name !== file);
    assert.match(interruptedBackup, /^V1-backup-.+\.md_$/);
    assert.deepEqual(await store.read(interruptedBackup), legacy);

    const backup = await store.migrate(file, legacy, converted.ciphertext, () => true);
    assert.notEqual(backup, interruptedBackup);
    assert.deepEqual(await store.read(backup), legacy);
    assert.deepEqual(await store.read(file), converted.ciphertext);
    const opened = await openNote(await store.read(file), legacyPhrase());
    assert.equal(opened.text, legacyContent);
    opened.key.destroy();
    assert.deepEqual((await readdir(directory)).sort(), [backup, interruptedBackup, file].sort());
  } finally {
    for (const name of await readdir(directory)) await unlink(join(directory, name));
    await rmdir(directory);
  }
});

test('cancels unlock when the request becomes inactive during key derivation', async () => {
  const file = await createNote(phrase());
  const password = phrase();
  let checkpoints = 0;
  await assert.rejects(openNote(file, password, () => ++checkpoints === 1), /canceled/i);
  assert.equal(checkpoints, 2);
  assert.ok(password.every(byte => byte === 0));
});

test('leaves ordinary Markdown outside the encrypted note store', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'just-simple-vault-markdown-'));
  const source = join(directory, 'original.md');
  try {
    const store = new NoteStore(directory);
    await writeFile(source, content);
    await assert.rejects(store.read('original.md'), /Invalid note path/);
    await assert.rejects(store.save('original.md', await createNote(phrase())), /Invalid note path/);
    assert.equal(await readFile(source, 'utf8'), content);
    assert.deepEqual(await readdir(directory), ['original.md']);
  } finally {
    await unlink(source).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
});

test('ML-KEM-1024 interoperates with the native Node implementation', {
  skip: typeof native.decapsulate !== 'function',
}, () => {
  const { publicKey, privateKey } = native.generateKeyPairSync('ml-kem-1024');
  // RFC 9935 SubjectPublicKeyInfo ends in the public key's raw 1568 bytes.
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-1568);
  const { cipherText, sharedSecret } = ml_kem1024.encapsulate(raw);
  assert.deepEqual(native.decapsulate(privateKey, cipherText), Buffer.from(sharedSecret));
});
