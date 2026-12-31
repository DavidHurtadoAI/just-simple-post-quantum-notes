import { randomUUID } from 'node:crypto';
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkEnvelope, MAX_FILE_BYTES, type SealedNote } from './crypto.ts';

export const FILE_EXTENSION = 'md_';
type Bytes = Uint8Array<ArrayBuffer>;

interface Replacement {
  backup?: string;
  isCurrent: () => boolean;
}

export class NoteStore {
  private readonly writes = new Map<string, Promise<void>>();

  constructor(private readonly root: string) {}

  private async target(path: string): Promise<string> {
    const root = await realpath(this.root);
    const target = resolve(root, path);
    const relativePath = relative(root, target);
    if (isAbsolute(relativePath) || relativePath.startsWith(`..${sep}`)
        || !target.endsWith('.' + FILE_EXTENSION)) {
      throw new Error('Invalid note path.');
    }
    const parent = await realpath(dirname(target));
    const relativeParent = relative(root, parent);
    if (relativeParent === '..' || isAbsolute(relativeParent) || relativeParent.startsWith(`..${sep}`)) {
      throw new Error('The note is outside the vault.');
    }
    return target;
  }

  private async readTarget(target: string): Promise<Bytes> {
    if (!(await lstat(target)).isFile()) throw new Error('Expected a local note file.');
    const file = await open(target, 'r');
    try {
      const size = (await file.stat()).size;
      if (size > MAX_FILE_BYTES) throw new Error('The encrypted file exceeds the note size limit.');
      const bytes = new Uint8Array(size + 1);
      let total = 0;
      while (total < bytes.length) {
        const { bytesRead } = await file.read(bytes, total, bytes.length - total, total);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (total !== size) throw new Error('The file changed while it was being read.');
      return bytes.subarray(0, size);
    } finally {
      await file.close();
    }
  }

  async read(path: string): Promise<Bytes> {
    return this.readTarget(await this.target(path));
  }

  async save(path: string, ciphertext: SealedNote, previous?: Bytes): Promise<void> {
    if (checkEnvelope(ciphertext) !== 2 || (previous && checkEnvelope(previous) !== 2)) {
      throw new Error('Legacy notes must be migrated before saving changes.');
    }
    const target = await this.target(path);
    await this.queueWrite(target, () => this.writeTarget(target, ciphertext, previous));
  }

  async migrate(path: string, previous: Bytes, ciphertext: SealedNote, isCurrent: () => boolean): Promise<string> {
    if (checkEnvelope(previous) !== 1 || checkEnvelope(ciphertext) !== 2) {
      throw new Error('Migration requires a legacy note and a current-format replacement.');
    }
    const target = await this.target(path);
    const backupName = `V1-backup-${randomUUID()}.${FILE_EXTENSION}`;
    const backup = join(dirname(target), backupName);
    await this.queueWrite(target, () => this.writeTarget(target, ciphertext, previous, { backup, isCurrent }));
    return join(dirname(path), backupName).split(sep).join('/');
  }

  // Older copies keep the previous passphrase, so this leaves none beside the note.
  async replace(path: string, previous: Bytes, ciphertext: SealedNote, isCurrent: () => boolean): Promise<void> {
    checkEnvelope(previous);
    if (checkEnvelope(ciphertext) !== 2) throw new Error('Expected a current-format replacement.');
    const target = await this.target(path);
    await this.queueWrite(target, () => this.writeTarget(target, ciphertext, previous, { isCurrent }));
  }

  private async queueWrite(target: string, write: () => Promise<void>): Promise<void> {
    const operation = (this.writes.get(target) ?? Promise.resolve())
      .catch(() => undefined)
      .then(write);
    this.writes.set(target, operation);
    try {
      await operation;
    } finally {
      if (this.writes.get(target) === operation) this.writes.delete(target);
    }
  }

  private async checkUnchanged(target: string, previous: Bytes): Promise<void> {
    const current = await this.readTarget(target);
    if (!Buffer.from(previous).equals(current)) throw new Error('The note changed outside the editor.');
  }

  private async writeTarget(target: string, ciphertext: Bytes, previous?: Bytes, replacement?: Replacement): Promise<void> {
    const temporary = join(dirname(target), `.${FILE_EXTENSION}-${randomUUID()}.tmp`);
    const file = await open(temporary, 'wx', 0o600);
    try {
      try {
        await file.writeFile(ciphertext);
        await file.sync();
      } finally {
        await file.close();
      }
      if (previous) {
        if (replacement) {
          await this.checkUnchanged(target, previous);
          if (!Buffer.from(ciphertext).equals(await this.readTarget(temporary))) {
            throw new Error('Could not verify the staged encrypted note.');
          }
          if (!replacement.isCurrent()) throw new Error('Replacement canceled.');
          if (replacement.backup) {
            await this.writeTarget(replacement.backup, previous);
            await this.checkUnchanged(replacement.backup, previous);
          }
        }
        await this.checkUnchanged(target, previous);
        if (replacement && !replacement.isCurrent()) throw new Error('Replacement canceled.');
        await rename(temporary, target);
      } else {
        // Publish the completed file without overwriting a concurrent creation.
        await link(temporary, target);
      }
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }
}
