import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { argon2idAsync } from '@noble/hashes/argon2.js';

test('JavaScript Argon2id matches the RFC 9106 section 5.3 vector', async () => {
  const output = await argon2idAsync(new Uint8Array(32).fill(1), new Uint8Array(16).fill(2), {
    m: 32, t: 3, p: 4, dkLen: 32, version: 0x13,
    key: new Uint8Array(8).fill(3), personalization: new Uint8Array(12).fill(4),
  });
  assert.equal(Buffer.from(output).toString('hex'), '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659');
});

test('the Electron fallback matches the v1 Argon2id reference output', async t => {
  const mockNative = typeof crypto.argon2 === 'function'
    ? t.mock.method(crypto, 'argon2', (_algorithm, _options, callback) => {
      callback(Object.assign(new Error('Native Argon2 is unavailable'), { code: 'ERR_CRYPTO_ARGON2_NOT_SUPPORTED' }));
    })
    : null;
  syncBuiltinESMExports();
  try {
    // Load after making the native export behave like Electron's unsupported API.
    const { derivePassword } = await import('../src/crypto.ts');
    const passphrase = new TextEncoder().encode('JSPQ Argon2id fallback test passphrase');
    const salt = Uint8Array.from({ length: 16 }, (_, index) => index);
    const output = await derivePassword(passphrase, salt);
    // Independently computed with Node 24.12 native Argon2id at 256 MiB, t=3, p=4, and 32 output bytes.
    assert.equal(Buffer.from(output).toString('hex'), '49c0beeb1d7f50e1939173b9d69e057d40a4e87c223a2a7e5437a9cb0b8e862f');
    if (mockNative) assert.equal(mockNative.mock.callCount(), 1);
  } finally {
    mockNative?.mock.restore();
    syncBuiltinESMExports();
  }
});
