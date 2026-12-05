import { FileView, Notice, setIcon, type TFile, type WorkspaceLeaf } from 'obsidian';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { MAX_NOTE_BYTES, openNote, VaultCryptoError } from './crypto.ts';
import { FILE_EXTENSION, NoteStore } from './storage.ts';

export const VIEW_TYPE = 'just-simple-post-quantum-cipher-note';
const AUTO_LOCK_MS = 30_000;
const SAVE_DELAY_MS = 700;
const encoder = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export function addPassphraseWarning(form: HTMLElement): void {
  const warning = form.createDiv({ cls: 'jsvault-passphrase-warning', attr: { role: 'note' } });
  const icon = warning.createSpan({ attr: { 'aria-hidden': 'true' } });
  setIcon(icon, 'alert-triangle');
  const text = warning.createDiv();
  text.createEl('strong', { text: 'Keep your passphrase safe' });
  text.createEl('p', {
    text: 'If you lose or forget this passphrase, you cannot open the encrypted file. Neither Obsidian nor this plugin saves it or can recover it.',
  });
}

export function createPassphraseControls(form: HTMLFormElement) {
  const fields = form.createDiv({ cls: 'jsvault-passphrase-fields' });
  const status = form.createEl('p', { cls: 'jsvault-status', attr: { role: 'status' } });
  return {
    fields,
    status,
    showWorking(message: string) {
      fields.hidden = true;
      status.classList.add('is-working');
      status.setText(message);
    },
    restoreFields() {
      fields.hidden = false;
      status.classList.remove('is-working');
    },
  };
}

interface Session {
  path: string;
  key: Awaited<ReturnType<typeof openNote>>['key'];
  editor: EditorView;
  previous: Bytes;
  pending: Promise<boolean> | null;
  dirty: boolean;
  locking: boolean;
  saveFailed: boolean;
  recoveryPath?: string;
  lastActivity: number;
  progress: HTMLProgressElement;
  status: HTMLParagraphElement;
}

export class VaultView extends FileView {
  private session: Session | null = null;
  private note: TFile | null = null;
  private epoch = 0;
  private unlocking = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private lockTimer?: ReturnType<typeof setTimeout>;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly store: NoteStore,
    private readonly checkPlugins: () => Promise<string>,
    private readonly clipboardAllowed: () => boolean,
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
      this.registerDomEvent(doc.defaultView, 'focus', () => this.checkIdle());
      this.registerDomEvent(doc.defaultView, 'pagehide', () => void this.lock({ closing: true }));
    }
    this.registerDomEvent(doc, 'visibilitychange', () => this.checkIdle());
    return Promise.resolve();
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.note = file.extension === FILE_EXTENSION ? file : null;
    await this.lock({ closing: true });
    if (this.file === file && file.extension !== FILE_EXTENSION) {
      this.contentEl.createEl('p', { text: `This editor opens encrypted .${FILE_EXTENSION} notes.` });
    }
  }

  async onUnloadFile(): Promise<void> {
    this.note = null;
    await this.lock({ closing: true });
  }

  async onClose(): Promise<void> {
    this.note = null;
    await this.lock({ closing: true });
  }

  async lock({ closing = false } = {}): Promise<void> {
    const session = this.session;
    if (session?.locking && !closing) return;
    this.epoch++;
    this.unlocking = false;
    clearTimeout(this.saveTimer);
    clearTimeout(this.lockTimer);
    let recoveryPath: string | undefined;
    if (session) {
      session.locking = true;
      session.status.setText('Saving and locking…');
      const saved = await this.save();
      if (this.session !== session) return;
      if (!saved) {
        session.locking = false;
        if (!closing) return;
        new Notice('The encrypted note closed with unsaved changes.', 12_000);
      }
      if (saved && session.path === this.note?.path) recoveryPath = session.recoveryPath;
      session.editor.destroy();
      session.key.destroy();
      this.session = null;
    }
    this.showLocked(recoveryPath);
  }

  private showLocked(recoveryPath?: string): void {
    for (const input of this.contentEl.querySelectorAll('input')) input.value = '';
    this.contentEl.empty();
    const note = this.note;
    if (!note) return;
    this.contentEl.addClass('jsvault-view');
    const form = this.contentEl.createEl('form', { cls: ['jsvault-form', 'jsvault-unlock'] });
    const header = form.createDiv({ cls: 'jsvault-unlock-header' });
    const icon = header.createSpan({ cls: 'jsvault-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(icon, 'lock-keyhole');
    header.createEl('h2', { text: 'Encrypted note' });
    header.createEl('p', { cls: 'jsvault-hint', text: note.name });
    if (recoveryPath) {
      form.createEl('p', {
        cls: 'jsvault-warning',
        text: `Your changes were saved to ${recoveryPath}. Open that encrypted copy with the same passphrase.`,
      });
    }
    addPassphraseWarning(form);
    const controls = createPassphraseControls(form);
    const pass = controls.fields.createEl('label', { text: 'Passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    const actions = controls.fields.createDiv({ cls: 'jsvault-actions' });
    const button = actions.createEl('button', { type: 'submit', cls: 'mod-cta', text: 'Unlock and edit' });
    const warning = form.createEl('p', { cls: 'jsvault-warning' });
    void this.checkPlugins().then(message => warning.setText(message));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.unlocking || !pass.value) return;
      const password = encoder.encode(pass.value);
      pass.value = '';
      this.unlocking = button.disabled = true;
      controls.showWorking('Decrypting…');
      const epoch = this.epoch;
      void this.unlock(note, password, epoch)
        .catch(error => {
          if (epoch === this.epoch) {
            controls.status.setText(error instanceof VaultCryptoError ? error.message : 'Could not open the encrypted note.');
          }
        }).finally(() => {
          if (epoch !== this.epoch) return;
          this.unlocking = button.disabled = false;
          if (!form.isConnected) return;
          controls.restoreFields();
          if (form.ownerDocument.hasFocus()) pass.focus({ preventScroll: true });
        });
    });
  }

  private async unlock(note: TFile, password: Bytes, epoch: number): Promise<void> {
    const isCurrent = () => epoch === this.epoch && this.contentEl.ownerDocument.hasFocus();
    try {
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
        this.showEditor(opened.text, { path, previous: bytes, key: opened.key });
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

  private showEditor(text: string, data: Pick<Session, 'path' | 'previous' | 'key'>): void {
    this.contentEl.empty();
    const toolbar = this.contentEl.createDiv({ cls: 'jsvault-actions' });
    const button = toolbar.createEl('button', {
      text: 'Save & lock', attr: { title: 'Save pending changes and lock this note' },
    });
    button.addEventListener('click', () => void this.lock());
    toolbar.createEl('button', {
      text: 'Save changes', attr: { title: 'Save the encrypted file and keep this note open' },
    }).addEventListener('click', () => {
      if (this.session?.locking) return;
      this.recordActivity();
      void this.save();
    });
    const status = this.contentEl.createEl('p', { cls: 'jsvault-status', attr: { role: 'status' } });
    const activity = () => { this.recordActivity(); return false; };
    const editorHost = this.contentEl.createDiv({ cls: 'jsvault-editor' });
    const footer = this.contentEl.createEl('label', { cls: 'jsvault-idle-footer' });
    footer.createSpan({ text: 'Time to auto-lock and save' });
    const progress = footer.createEl('progress', {
      cls: 'jsvault-idle-progress',
      attr: { title: 'Locks after 30 seconds of inactivity' },
    });
    progress.max = AUTO_LOCK_MS;
    const editor = new EditorView({
      parent: editorHost,
      state: EditorState.create({
        doc: text,
        extensions: [
          markdown({ addKeymap: false, completeHTMLTags: false }),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            'aria-label': 'Private note', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off',
          }),
          EditorView.domEventHandlers({
            copy: event => !this.clipboardAllowed() && this.preventExport(event),
            cut: event => !this.clipboardAllowed() && this.preventExport(event),
            dragstart: event => this.preventExport(event),
            keydown: activity,
            pointerdown: activity,
            compositionupdate: activity,
          }),
          history(),
          keymap.of([{
            key: 'Mod-s', run: () => {
              if (!this.session?.locking) void this.save();
              return true;
            },
          }, ...defaultKeymap, ...historyKeymap]),
          EditorState.changeFilter.of(transaction => {
            if (!transaction.docChanged) return true;
            if (this.session?.locking) return false;
            if (transaction.newDoc.length <= MAX_NOTE_BYTES / 3) return true;
            if (transaction.newDoc.length > MAX_NOTE_BYTES) return false;
            const next = encoder.encode(transaction.newDoc.toString());
            const fits = next.length <= MAX_NOTE_BYTES;
            next.fill(0);
            return fits;
          }),
          EditorView.updateListener.of(update => {
            if (!update.docChanged || !this.session) return;
            this.session.dirty = true;
            this.recordActivity();
            clearTimeout(this.saveTimer);
            if (!this.session.saveFailed) this.saveTimer = setTimeout(() => void this.save(), SAVE_DELAY_MS);
          }),
        ],
      }),
    });
    this.session = {
      ...data, editor, pending: null, dirty: false, locking: false, saveFailed: false,
      lastActivity: Date.now(), progress, status,
    };
    editor.focus();
    this.checkIdle();
  }

  private preventExport(event: Event): boolean {
    event.preventDefault();
    return true;
  }

  private recordActivity(): void {
    if (!this.session) return;
    this.session.lastActivity = Date.now();
    this.checkIdle();
  }

  private checkIdle(): void {
    clearTimeout(this.lockTimer);
    const session = this.session;
    if (!session || session.locking || session.saveFailed) return;
    const remaining = AUTO_LOCK_MS - (Date.now() - session.lastActivity);
    if (remaining <= 0) {
      void this.lock();
      return;
    }
    session.progress.value = remaining;
    this.lockTimer = setTimeout(() => this.checkIdle(), Math.min(remaining, 250));
  }

  private async save(): Promise<boolean> {
    const session = this.session;
    if (!session) return true;
    while (session.pending || session.dirty) {
      session.pending ??= this.saveSnapshot(session).finally(() => { session.pending = null; });
      if (!await session.pending) return false;
    }
    this.checkIdle();
    return true;
  }

  private async saveSnapshot(session: Session): Promise<boolean> {
    session.dirty = false;
    try {
      const ciphertext = await session.key.seal(encoder.encode(session.editor.state.doc.toString()));
      try {
        await this.store.save(session.recoveryPath ?? session.path, ciphertext, session.previous);
      } catch (error) {
        if (session.recoveryPath) throw error;
        const recoveryPath = `Recovery-${crypto.randomUUID()}.${FILE_EXTENSION}`;
        await this.store.save(recoveryPath, ciphertext);
        session.recoveryPath = recoveryPath;
        new Notice(`Changes were saved to the encrypted copy ${recoveryPath}.`, 12_000);
      }
      session.previous = ciphertext;
      session.saveFailed = false;
      session.status.classList.toggle('jsvault-warning', Boolean(session.recoveryPath));
      session.status.setText(session.recoveryPath
        ? `Your changes are being saved to the encrypted copy ${session.recoveryPath}.`
        : '');
      return true;
    } catch {
      session.dirty = true;
      session.saveFailed = true;
      session.progress.value = 0;
      session.status.addClass('jsvault-warning');
      session.status.setText('Changes are unsaved and auto-lock is paused. Keep this note open and retry with Save changes or Save & lock.');
      return false;
    }
  }
}
