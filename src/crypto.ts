import * as nodeCrypto from 'node:crypto';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';

type Bytes = Uint8Array<ArrayBuffer>;
declare const sealed: unique symbol;
export type SealedNote = Bytes & { readonly [sealed]: true };
const utf8 = new TextEncoder();
const magic = utf8.encode('JSPQCIP\x01');
const info = utf8.encode('Just Simple Post Quantum Cipher v1 / note / AES-256-GCM');
const saltLength = 16;
const nonceLength = 12;
const seedLength = 64;
const secretLength = 32;
const tagLength = 16;
const kemLength = 1568;
const saltEnd = magic.length + saltLength;
const wrapNonceEnd = saltEnd + nonceLength;
const headerLength = wrapNonceEnd + seedLength + secretLength + tagLength;
const kemEnd = headerLength + kemLength;
const contentOffset = kemEnd + nonceLength;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
export const MAX_FILE_BYTES = contentOffset + tagLength + MAX_NOTE_BYTES;
const argonMemory = 256 * 1024;
const argonPasses = 3;
const argonLanes = 4;
let deriving = false;

type NativeArgon2 = (
  algorithm: 'argon2id',
  options: { message: Bytes; nonce: Bytes; memory: number; parallelism: number; passes: number; tagLength: number },
  done: (error: Error | null, key: Bytes) => void,
) => void;

// Older Obsidian installers embed a Node runtime without native Argon2.
const argon2Export: unknown = Reflect.get(nodeCrypto, 'argon2');
const nativeArgon2 = typeof argon2Export === 'function' ? argon2Export as NativeArgon2 : undefined;

export class VaultCryptoError extends Error {}

export function checkEnvelope(file: Bytes): void {
  if (
    file.length < contentOffset + tagLength || file.length > MAX_FILE_BYTES
    || !magic.every((byte, index) => byte === file[index])
  ) {
    throw new VaultCryptoError('Invalid or unsupported encrypted note format.');
  }
}

function checkUnlock(isCurrent?: () => boolean): void {
  if (isCurrent && !isCurrent()) throw new VaultCryptoError('Unlock canceled.');
}

function random(size: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(size));
}

function concat(...parts: Bytes[]): Bytes {
  const output = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function aes(iv: Bytes, additionalData: Bytes): AesGcmParams {
  return { name: 'AES-GCM', iv, additionalData, tagLength: 128 };
}

export async function derivePassword(password: Bytes, salt: Bytes): Promise<Bytes> {
  const argon2 = nativeArgon2;
  if (argon2) {
    try {
      return await new Promise<Bytes>((resolve, reject) => {
        argon2('argon2id', {
          message: password, nonce: salt, memory: argonMemory,
          parallelism: argonLanes, passes: argonPasses, tagLength: 32,
        }, (error, output) => {
          if (error) reject(error);
          else resolve(output);
        });
      });
    } catch (error) {
      // Electron can expose the Node API even when its crypto build lacks Argon2.
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ERR_CRYPTO_ARGON2_NOT_SUPPORTED')) {
        throw error;
      }
    }
  }
  return argon2idAsync(password, salt, {
    m: argonMemory, t: argonPasses, p: argonLanes, dkLen: 32, version: 0x13,
    maxmem: 258 * 1024 * 1024, asyncTick: 8,
  });
}

async function passwordKey(password: Bytes, salt: Bytes): Promise<CryptoKey> {
  let key: Bytes | undefined;
  try {
    if (deriving) throw new VaultCryptoError('Wait for the other unlock to finish.');
    if (!password.length || password.length > 1024) throw new VaultCryptoError('Invalid passphrase.');
    deriving = true;
    try {
      key = await derivePassword(password, salt);
    } finally {
      deriving = false;
    }
    return await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    password.fill(0);
    key?.fill(0);
  }
}

async function contentKey(sharedSecret: Bytes, secretSalt: Bytes): Promise<CryptoKey> {
  try {
    const material = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
    return await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-512', salt: secretSalt, info },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  } finally {
    sharedSecret.fill(0);
  }
}

class NoteKey {
  private destroyed = false;

  constructor(
    private readonly header: Bytes,
    private readonly publicKey: Bytes,
    private readonly secretSalt: Bytes,
  ) {}

  async seal(plain: Bytes): Promise<SealedNote> {
    let salt: Bytes | undefined;
    try {
      if (this.destroyed) throw new VaultCryptoError('The note is locked.');
      if (plain.length > MAX_NOTE_BYTES) throw new VaultCryptoError('The note exceeds the 2 MiB limit.');
      salt = this.secretSalt.slice();
      const { cipherText, sharedSecret } = ml_kem1024.encapsulate(this.publicKey);
      const nonce = random(nonceLength);
      const prefix = concat(this.header, cipherText, nonce);
      const key = await contentKey(sharedSecret, salt);
      const ciphertext = await crypto.subtle.encrypt(aes(nonce, prefix), key, plain);
      return concat(prefix, new Uint8Array(ciphertext)) as SealedNote;
    } finally {
      plain.fill(0);
      salt?.fill(0);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.secretSalt.fill(0);
  }
}

export async function createNote(password: Bytes): Promise<SealedNote> {
  const salt = random(saltLength);
  const nonce = random(nonceLength);
  const seed = random(seedLength + secretLength);
  try {
    const wrappingKey = await passwordKey(password, salt);
    const wrapped = new Uint8Array(await crypto.subtle.encrypt(aes(nonce, concat(magic, salt)), wrappingKey, seed));
    const { publicKey, secretKey } = ml_kem1024.keygen(seed.subarray(0, seedLength));
    secretKey.fill(0);
    const key = new NoteKey(concat(magic, salt, nonce, wrapped), publicKey, seed.subarray(seedLength));
    try {
      return await key.seal(new Uint8Array(0));
    } finally {
      key.destroy();
    }
  } finally {
    password.fill(0);
    seed.fill(0);
  }
}

export async function openNote(
  file: Bytes, password: Bytes, isCurrent?: () => boolean,
): Promise<{ key: NoteKey; text: string }> {
  let seed: Bytes | undefined;
  let privateKey: Bytes | undefined;
  let plain: Bytes | undefined;
  try {
    checkEnvelope(file);
    checkUnlock(isCurrent);
    const wrappingKey = await passwordKey(password, file.subarray(magic.length, saltEnd));
    checkUnlock(isCurrent);
    seed = new Uint8Array(await crypto.subtle.decrypt(
      aes(file.subarray(saltEnd, wrapNonceEnd), file.subarray(0, saltEnd)),
      wrappingKey, file.subarray(wrapNonceEnd, headerLength),
    ));
    checkUnlock(isCurrent);
    const { publicKey, secretKey } = ml_kem1024.keygen(seed.subarray(0, seedLength));
    privateKey = secretKey;
    const sharedSecret = ml_kem1024.decapsulate(file.subarray(headerLength, kemEnd), privateKey);
    const key = await contentKey(sharedSecret, seed.subarray(seedLength));
    checkUnlock(isCurrent);
    plain = new Uint8Array(await crypto.subtle.decrypt(
      aes(file.subarray(kemEnd, contentOffset), file.subarray(0, contentOffset)),
      key, file.subarray(contentOffset),
    ));
    checkUnlock(isCurrent);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
    return {
      key: new NoteKey(file.slice(0, headerLength), publicKey, seed.slice(seedLength)),
      text,
    };
  } catch (error) {
    if (error instanceof VaultCryptoError) throw error;
    throw new VaultCryptoError('Incorrect passphrase or damaged encrypted file.');
  } finally {
    password.fill(0);
    seed?.fill(0);
    privateKey?.fill(0);
    plain?.fill(0);
  }
}
