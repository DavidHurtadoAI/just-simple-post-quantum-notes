import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkEnvelope, createNote, MAX_FILE_BYTES, MAX_NOTE_BYTES, type SealedNote } from './crypto.ts';

export const FILE_EXTENSION = 'mdx';
type Bytes = Uint8Array<ArrayBuffer>;

export class ConversionError extends Error {}

export function encryptedPathFor(markdownPath: string): string {
  return markdownPath.slice(0, -3) + '.' + FILE_EXTENSION;
}

export class NoteStore {
  private readonly writes = new Map<string, Promise<void>>();

  constructor(private readonly root: string) {}

  private async target(path: string, extension = FILE_EXTENSION): Promise<string> {
    const root = await realpath(this.root);
    const target = resolve(root, path);
    const relativePath = relative(root, target);
    if (isAbsolute(relativePath) || relativePath.startsWith(`..${sep}`)
        || !target.endsWith('.' + extension)) {
      throw new Error('Invalid note path.');
    }
    const parent = await realpath(dirname(target));
    const relativeParent = relative(root, parent);
    if (relativeParent === '..' || isAbsolute(relativeParent) || relativeParent.startsWith(`..${sep}`)) {
      throw new Error('The note is outside the vault.');
    }
    return target;
  }

  private async readTarget(target: string, maxBytes = MAX_FILE_BYTES): Promise<Bytes> {
    if (!(await lstat(target)).isFile()) throw new Error('Expected a local note file.');
    const file = await open(target, 'r');
    try {
      const size = (await file.stat()).size;
      if (size > maxBytes) throw new ConversionError('The file exceeds the 2 MiB note size limit.');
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

  async convertMarkdown(path: string, password: Bytes, canReplace: () => boolean): Promise<{
    path: string; originalKept: boolean;
  } | undefined> {
    let original: Bytes | undefined;
    try {
      const source = await this.target(path, 'md');
      const destination = encryptedPathFor(path);
      original = await this.readTarget(source, MAX_NOTE_BYTES);
      // Reject an encoding the encrypted note editor could not open.
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(original);
      } catch {
        throw new ConversionError('The original note must be UTF-8 Markdown.');
      }
      const fingerprint = createHash('sha256').update(original).digest('hex');
      const ciphertext = await createNote(password, original);
      if (!canReplace()) return;
      if (!(await this.matchesMarkdown(source, fingerprint))) {
        throw new ConversionError('The original note changed while encrypting it. Review the changes and try again.');
      }
      if (!canReplace()) return;
      await this.save(destination, ciphertext);
      // The completed encrypted file is already on disk. Keep both files if it is
      // unsafe to remove the source or if the filesystem refuses the removal.
      try {
        if (canReplace() && await this.matchesMarkdown(source, fingerprint) && canReplace()) {
          await unlink(source);
          return { path: destination, originalKept: false };
        }
      } catch {
        // The encrypted copy does not depend on the original being removed.
      }
      return { path: destination, originalKept: true };
    } finally {
      password.fill(0);
      original?.fill(0);
    }
  }

  private async matchesMarkdown(path: string, fingerprint: string): Promise<boolean> {
    const bytes = await this.readTarget(path, MAX_NOTE_BYTES);
    try {
      return createHash('sha256').update(bytes).digest('hex') === fingerprint;
    } finally {
      bytes.fill(0);
    }
  }

  async save(path: string, ciphertext: SealedNote, previous?: Bytes): Promise<void> {
    checkEnvelope(ciphertext);
    const target = await this.target(path);
    const operation = (this.writes.get(target) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.writeTarget(target, ciphertext, previous));
    this.writes.set(target, operation);
    try {
      await operation;
    } finally {
      if (this.writes.get(target) === operation) this.writes.delete(target);
    }
  }

  private async writeTarget(target: string, ciphertext: SealedNote, previous?: Bytes): Promise<void> {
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
        const current = await this.readTarget(target);
        if (!Buffer.from(previous).equals(current)) throw new Error('The note changed outside the editor.');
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
