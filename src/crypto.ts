import * as nodeCrypto from 'node:crypto';
import { argon2idAsync } from '@noble/hashes/argon2.js';

type Bytes = Uint8Array<ArrayBuffer>;
declare const sealed: unique symbol;
export type SealedNote = Bytes & { readonly [sealed]: true };
const utf8 = new TextEncoder();
const magic = utf8.encode('JSPQCIP');
const currentMagic = utf8.encode('JSPQCIP\x02');
const saltStart = magic.length + 1;
const saltLength = 16;
const nonceLength = 12;
const tagLength = 16;
const saltEnd = saltStart + saltLength;
const contentOffset = saltEnd + nonceLength;

const legacyInfo = utf8.encode('Just Simple Post Quantum Cipher v1 / note / AES-256-GCM');
const seedLength = 64;
const secretLength = 32;
const kemLength = 1568;
const legacyHeaderEnd = contentOffset + seedLength + secretLength + tagLength;
const kemEnd = legacyHeaderEnd + kemLength;
const legacyContentOffset = kemEnd + nonceLength;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
export const MAX_FILE_BYTES = legacyContentOffset + tagLength + MAX_NOTE_BYTES;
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

export function checkEnvelope(file: Bytes): 1 | 2 {
  const version = file[magic.length];
  const prefixLength = version === 1 ? legacyContentOffset : contentOffset;
  if (
    (version !== 1 && version !== 2)
    || file.length < prefixLength + tagLength || file.length > prefixLength + tagLength + MAX_NOTE_BYTES
    || !magic.every((byte, index) => byte === file[index])
  ) {
    throw new VaultCryptoError('Invalid or unsupported encrypted note format.');
  }
  return version;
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
    key?.fill(0);
  }
}

async function contentKey(sharedSecret: Bytes, secretSalt: Bytes): Promise<CryptoKey> {
  try {
    const material = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
    return await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-512', salt: secretSalt, info: legacyInfo },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  } finally {
    sharedSecret.fill(0);
  }
}

class NoteKey {
  constructor(
    private readonly header: Bytes,
    private key: CryptoKey | null,
  ) {}

  async seal(plain: Bytes): Promise<SealedNote> {
    try {
      if (!this.key) throw new VaultCryptoError('The note is locked.');
      if (plain.length > MAX_NOTE_BYTES) throw new VaultCryptoError('The note exceeds the 2 MiB limit.');
      const nonce = random(nonceLength);
      const prefix = concat(this.header, nonce);
      const ciphertext = await crypto.subtle.encrypt(aes(nonce, prefix), this.key, plain);
      return concat(prefix, new Uint8Array(ciphertext)) as SealedNote;
    } finally {
      plain.fill(0);
    }
  }

  async decrypt(file: Bytes): Promise<Bytes> {
    if (!this.key) throw new VaultCryptoError('The note is locked.');
    return new Uint8Array(await crypto.subtle.decrypt(
      aes(file.subarray(saltEnd, contentOffset), file.subarray(0, contentOffset)),
      this.key, file.subarray(contentOffset),
    ));
  }

  destroy(): void {
    this.key = null;
  }
}

async function newNoteKey(password: Bytes): Promise<NoteKey> {
  const salt = random(saltLength);
  return new NoteKey(concat(currentMagic, salt), await passwordKey(password, salt));
}

// The v1 reader uses the original offsets and key derivation from 0.4.4.
async function decryptLegacy(file: Bytes, wrappingKey: CryptoKey, isCurrent?: () => boolean): Promise<Bytes> {
  let seed: Bytes | undefined;
  let privateKey: Bytes | undefined;
  try {
    seed = new Uint8Array(await crypto.subtle.decrypt(
      aes(file.subarray(saltEnd, contentOffset), file.subarray(0, saltEnd)),
      wrappingKey, file.subarray(contentOffset, legacyHeaderEnd),
    ));
    const { ml_kem1024 } = await import('@noble/post-quantum/ml-kem.js');
    checkUnlock(isCurrent);
    privateKey = ml_kem1024.keygen(seed.subarray(0, seedLength)).secretKey;
    const sharedSecret = ml_kem1024.decapsulate(file.subarray(legacyHeaderEnd, kemEnd), privateKey);
    const key = await contentKey(sharedSecret, seed.subarray(seedLength));
    checkUnlock(isCurrent);
    return new Uint8Array(await crypto.subtle.decrypt(
      aes(file.subarray(kemEnd, legacyContentOffset), file.subarray(0, legacyContentOffset)),
      key, file.subarray(legacyContentOffset),
    ));
  } finally {
    seed?.fill(0);
    privateKey?.fill(0);
  }
}

function decode(plain: Bytes): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
}

export async function createNote(password: Bytes): Promise<SealedNote> {
  let key: NoteKey | undefined;
  try {
    key = await newNoteKey(password);
    password.fill(0);
    return await key.seal(new Uint8Array(0));
  } finally {
    password.fill(0);
    key?.destroy();
  }
}

// Clears the passphrase as soon as the key is derived.
async function openBytes(
  file: Bytes, password: Bytes, isCurrent?: () => boolean,
): Promise<{ key: NoteKey | null; plain: Bytes }> {
  let key: NoteKey | undefined;
  try {
    const version = checkEnvelope(file);
    checkUnlock(isCurrent);
    const derived = await passwordKey(password, file.subarray(saltStart, saltEnd));
    password.fill(0);
    checkUnlock(isCurrent);
    if (version === 1) return { key: null, plain: await decryptLegacy(file, derived, isCurrent) };
    key = new NoteKey(file.slice(0, saltEnd), derived);
    return { key, plain: await key.decrypt(file) };
  } catch (error) {
    key?.destroy();
    if (error instanceof VaultCryptoError) throw error;
    throw new VaultCryptoError('Incorrect passphrase or damaged encrypted file.');
  } finally {
    password.fill(0);
  }
}

export async function openNote(
  file: Bytes, password: Bytes, isCurrent?: () => boolean,
): Promise<{ key: NoteKey | null; text: string }> {
  const { key, plain } = await openBytes(file, password, isCurrent);
  try {
    checkUnlock(isCurrent);
    return { key, text: decode(plain) };
  } catch (error) {
    key?.destroy();
    if (error instanceof VaultCryptoError) throw error;
    throw new VaultCryptoError('Incorrect passphrase or damaged encrypted file.');
  } finally {
    plain.fill(0);
  }
}

// Seals the note in the current format with a new salt and key, and verifies the result.
async function reencrypt(
  file: Bytes, password: Bytes, newPassword: Bytes, isCurrent?: () => boolean,
): Promise<{ key: NoteKey; text: string; ciphertext: SealedNote }> {
  let key: NoteKey | undefined;
  let plain: Bytes | undefined;
  let verified: Bytes | undefined;
  try {
    const opened = await openBytes(file, password, isCurrent);
    opened.key?.destroy();
    plain = opened.plain;
    const text = decode(plain);
    checkUnlock(isCurrent);
    key = await newNoteKey(newPassword);
    newPassword.fill(0);
    checkUnlock(isCurrent);
    const ciphertext = await key.seal(plain.slice());
    const reopened = verified = await key.decrypt(ciphertext);
    checkUnlock(isCurrent);
    if (plain.length !== reopened.length || !plain.every((byte, index) => byte === reopened[index])) {
      throw new VaultCryptoError('Could not verify the encrypted note.');
    }
    return { key, text, ciphertext };
  } catch (error) {
    key?.destroy();
    if (error instanceof VaultCryptoError) throw error;
    throw new VaultCryptoError('Could not prepare the encrypted note.');
  } finally {
    password.fill(0);
    newPassword.fill(0);
    plain?.fill(0);
    verified?.fill(0);
  }
}

export async function prepareMigration(
  file: Bytes, password: Bytes, isCurrent?: () => boolean,
): Promise<{ key: NoteKey; text: string; ciphertext: SealedNote }> {
  if (checkEnvelope(file) !== 1) {
    password.fill(0);
    throw new VaultCryptoError('Only legacy format (v1) notes can be migrated.');
  }
  return reencrypt(file, password, password.slice(), isCurrent);
}

export async function changePassphrase(
  file: Bytes, password: Bytes, newPassword: Bytes, isCurrent?: () => boolean,
): Promise<SealedNote> {
  const { key, ciphertext } = await reencrypt(file, password, newPassword, isCurrent);
  key.destroy();
  return ciphertext;
}
