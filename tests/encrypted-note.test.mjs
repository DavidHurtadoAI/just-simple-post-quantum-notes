import assert from 'node:assert/strict';
import * as native from 'node:crypto';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { createNote, openNote } from '../src/crypto.ts';
import { NoteStore } from '../src/storage.ts';

const encode = value => new TextEncoder().encode(value);
const phrase = () => encode('fictitious passphrase used for testing');
const content = '# Test content only\n\nPrivate-Ω-🗝-1B52D178';
const file = 'demo.mdx';

test('encrypts new and edited notes, reopens content, and preserves the latest version on conflict', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'just-simple-post-quantum-cipher-'));
  try {
    const store = new NoteStore(directory);
    const pass = phrase();
    const original = await createNote(pass);
    assert.ok(pass.every(byte => byte === 0));
    await store.save(file, original);
    assert.deepEqual(await readdir(directory), [file]);
    await assert.rejects(store.save('plaintext.mdx', encode(content)), /format/i);
    await assert.rejects(store.save('unexpected.bin', original), /Invalid note path/);
    assert.deepEqual(await readdir(directory), [file]);
    await assert.rejects(store.save(file, original), { code: 'EEXIST' });
    const first = await openNote(await store.read(file), phrase());
    assert.equal(first.text, '');
    const plaintext = encode(content);
    const edited = await first.key.seal(plaintext);
    assert.ok(plaintext.every(byte => byte === 0));
    const fresh = await first.key.seal(encode(content));
    assert.notDeepEqual(edited.subarray(148, 1716), fresh.subarray(148, 1716));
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
  for (const offset of [24, 36, 148, 1716]) {
    const changed = bytes.slice();
    changed[offset] ^= 1;
    await assert.rejects(openNote(changed, phrase()), /Incorrect passphrase or damaged encrypted file/);
  }
  await assert.rejects(openNote(bytes.subarray(0, 40), phrase()), /format/i);
});

test('cancels unlock when the request becomes inactive during key derivation', async () => {
  const file = await createNote(phrase());
  const password = phrase();
  let checkpoints = 0;
  await assert.rejects(openNote(file, password, () => ++checkpoints === 1), /canceled/i);
  assert.equal(checkpoints, 2);
  assert.ok(password.every(byte => byte === 0));
});

test('converts an existing Markdown note to .mdx and leaves the original in place on conflict', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'just-simple-vault-convert-'));
  const source = join(directory, 'original.md');
  const destination = join(directory, 'original.mdx');
  try {
    const store = new NoteStore(directory);
    await writeFile(source, content);
    assert.deepEqual(await store.convertMarkdown('original.md', phrase(), () => true), {
      path: 'original.mdx', originalKept: false,
    });
    const ciphertext = await readFile(destination);
    assert.equal(ciphertext.includes('Private-'), false);
    const reopened = await openNote(await store.read('original.mdx'), phrase());
    assert.equal(reopened.text, content);
    reopened.key.destroy();
    assert.deepEqual(await readdir(directory), ['original.mdx']);

    await writeFile(source, 'Another Markdown note');
    await assert.rejects(store.convertMarkdown('original.md', phrase(), () => true), { code: 'EEXIST' });
    assert.equal(await readFile(source, 'utf8'), 'Another Markdown note');
    assert.deepEqual(await readFile(destination), ciphertext);
  } finally {
    for (const file of [source, destination]) {
      await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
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
