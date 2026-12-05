import { FileView, Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { MAX_NOTE_BYTES, openNote, VaultCryptoError } from './crypto.ts';
import { FILE_EXTENSION, NoteStore } from './storage.ts';

export const VIEW_TYPE = 'just-simple-post-quantum-cipher-note';
const READ_MS = 10_000;
const EDIT_IDLE_MS = 30_000;
const SAVE_DELAY_MS = 700;
const encoder = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;
type Mode = 'read' | 'edit';

interface Session {
  path: string;
  key: Awaited<ReturnType<typeof openNote>>['key'];
  editor: EditorView;
  previous: Bytes;
  pending: Promise<void>;
  dirty: boolean;
}

export class VaultView extends FileView {
  private session: Session | null = null;
  private note: TFile | null = null;
  private epoch = 0;
  private unlocking = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private lockTimer?: ReturnType<typeof setTimeout>;
  private flushing = Promise.resolve();

  constructor(
    leaf: WorkspaceLeaf,
    private readonly store: NoteStore,
    private readonly checkPlugins: () => Promise<string>,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getIcon(): string {
    return 'lock-keyhole';
  }

  onOpen(): Promise<void> {
    const doc = this.contentEl.ownerDocument;
    if (doc.defaultView) {
      this.registerDomEvent(doc.defaultView, 'blur', () => void this.lock());
      this.registerDomEvent(doc.defaultView, 'pagehide', () => void this.lock());
    }
    this.registerDomEvent(doc, 'visibilitychange', () => {
      if (doc.hidden) void this.lock();
    });
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      if (leaf !== this.leaf) void this.lock();
    }));
    return Promise.resolve();
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.note = file;
    await this.lock();
  }

  async onUnloadFile(): Promise<void> {
    this.note = null;
    await this.lock();
  }

  async onClose(): Promise<void> {
    this.note = null;
    await this.lock();
  }

  lock(): Promise<void> {
    this.epoch++;
    this.unlocking = false;
    clearTimeout(this.saveTimer);
    clearTimeout(this.lockTimer);
    const session = this.session;
    if (session) {
      this.save();
      session.editor.destroy();
      session.key.destroy();
      this.session = null;
      this.flushing = session.pending;
    }
    this.showLocked();
    return this.flushing;
  }

  private showLocked(): void {
    for (const input of this.contentEl.querySelectorAll('input')) input.value = '';
    this.contentEl.empty();
    const note = this.note;
    if (!note) return;
    this.contentEl.addClass('jsvault-view');
    const form = this.contentEl.createEl('form', { cls: 'jsvault-form' });
    form.createEl('h2', { text: 'Encrypted note' });
    const pass = form.createEl('label', { text: 'Passphrase' }).createEl('input', {
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    const actions = form.createDiv({ cls: 'jsvault-actions' });
    const read = actions.createEl('button', { type: 'submit', cls: 'mod-cta', text: 'View for 10 seconds' });
    const edit = actions.createEl('button', { type: 'submit', text: 'Edit' });
    const status = form.createEl('p', { cls: 'jsvault-status', attr: { role: 'status' } });
    const warning = form.createEl('p', { cls: 'jsvault-warning' });
    void this.checkPlugins().then(message => warning.setText(message));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.unlocking || !pass.value) return;
      const password = encoder.encode(pass.value);
      pass.value = '';
      this.unlocking = read.disabled = edit.disabled = true;
      status.setText('Decrypting…');
      const epoch = this.epoch;
      void this.unlock(note, password, event.submitter === edit ? 'edit' : 'read', epoch)
        .catch(error => {
          if (epoch === this.epoch) {
            status.setText(error instanceof VaultCryptoError ? error.message : 'Could not open the encrypted note.');
          }
        }).finally(() => {
          if (epoch === this.epoch) this.unlocking = read.disabled = edit.disabled = false;
        });
    });
  }

  private async unlock(note: TFile, password: Bytes, mode: Mode, epoch: number): Promise<void> {
    const isCurrent = () => epoch === this.epoch && this.contentEl.ownerDocument.hasFocus();
    try {
      await this.flushing;
      if (epoch !== this.epoch) return;
      const path = note.path;
      const bytes = await this.store.read(path);
      if (epoch !== this.epoch) return;
      const opened = await openNote(bytes, password, isCurrent);
      if (!isCurrent()) {
        opened.key.destroy();
        return;
      }
      try {
        this.showEditor(opened.text, mode, { path, previous: bytes, key: opened.key });
      } catch (error) {
        opened.key.destroy();
        this.lock();
        new Notice('Could not open the encrypted note editor.');
        throw error;
      }
    } finally {
      password.fill(0);
    }
  }

  private showEditor(text: string, mode: Mode, data: Pick<Session, 'path' | 'previous' | 'key'>): void {
    this.contentEl.empty();
    const toolbar = this.contentEl.createDiv({ cls: 'jsvault-actions' });
    const button = toolbar.createEl('button', { text: 'Lock' });
    button.addEventListener('click', () => void this.lock());
    if (mode === 'edit') {
      toolbar.createEl('button', { text: 'Save encrypted note' }).addEventListener('click', () => this.save());
    }
    toolbar.createSpan({ text: mode === 'edit' ? 'Editing · locks after 30 seconds of inactivity' : 'Read-only · locks after 10 seconds' });
    const editor = new EditorView({
      parent: this.contentEl.createDiv({ cls: 'jsvault-editor' }),
      state: EditorState.create({
        doc: text,
        extensions: [
          markdown({ addKeymap: false, completeHTMLTags: false }),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          EditorState.readOnly.of(mode === 'read'),
          EditorView.editable.of(mode === 'edit'),
          EditorView.contentAttributes.of({
            'aria-label': 'Private note', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off',
          }),
          EditorView.domEventHandlers({
            copy: event => this.preventExport(event),
            cut: event => this.preventExport(event),
            dragstart: event => this.preventExport(event),
            keydown: () => { if (mode === 'edit') this.armLock(EDIT_IDLE_MS); return false; },
            pointerdown: () => { if (mode === 'edit') this.armLock(EDIT_IDLE_MS); return false; },
          }),
          ...(mode === 'edit' ? [
            history(),
            keymap.of([{ key: 'Mod-s', run: () => { this.save(); return true; } }, ...defaultKeymap, ...historyKeymap]),
            EditorState.changeFilter.of(transaction => {
              if (!transaction.docChanged || transaction.newDoc.length <= MAX_NOTE_BYTES / 3) return true;
              if (transaction.newDoc.length > MAX_NOTE_BYTES) return false;
              const next = encoder.encode(transaction.newDoc.toString());
              const fits = next.length <= MAX_NOTE_BYTES;
              next.fill(0);
              return fits;
            }),
            EditorView.updateListener.of(update => {
              if (!update.docChanged || !this.session) return;
              this.session.dirty = true;
              this.armLock(EDIT_IDLE_MS);
              clearTimeout(this.saveTimer);
              this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
            }),
          ] : []),
        ],
      }),
    });
    this.session = { ...data, editor, pending: Promise.resolve(), dirty: false };
    editor.focus();
    this.armLock(mode === 'read' ? READ_MS : EDIT_IDLE_MS);
  }

  private preventExport(event: Event): boolean {
    event.preventDefault();
    return true;
  }

  private armLock(ms: number): void {
    clearTimeout(this.lockTimer);
    this.lockTimer = setTimeout(() => void this.lock(), ms);
  }

  private save(): void {
    const session = this.session;
    if (!session?.dirty) return;
    session.dirty = false;
    const sealed = session.key.seal(encoder.encode(session.editor.state.doc.toString())).catch(() => null);
    session.pending = session.pending.then(async () => {
      const ciphertext = await sealed;
      if (!ciphertext) {
        if (this.session === session) session.dirty = true;
        new Notice('Could not encrypt the changes to the note.');
        return;
      }
      try {
        await this.store.save(session.path, ciphertext, session.previous);
        session.previous = ciphertext;
      } catch {
        try {
          const recovery = `Recovery-${crypto.randomUUID()}.${FILE_EXTENSION}`;
          await this.store.save(recovery, ciphertext);
          new Notice(`Could not replace the note. An encrypted copy was saved to ${recovery}.`, 12_000);
        } catch {
          if (this.session === session) session.dirty = true;
          new Notice('Could not save your changes or create an encrypted recovery copy.', 12_000);
        }
      }
    });
  }
}
