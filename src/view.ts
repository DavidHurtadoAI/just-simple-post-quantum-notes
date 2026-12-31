import { FileView, Notice, setIcon, type TFile, type Vault, type WorkspaceLeaf } from 'obsidian';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { checkEnvelope, MAX_NOTE_BYTES, openNote, prepareMigration, VaultCryptoError } from './crypto.ts';
import { markdownPreview } from './markdown-preview.ts';
import { FILE_EXTENSION, NoteStore } from './storage.ts';
import { protectNoteWindow } from './window-protection.ts';

export const VIEW_TYPE = 'just-simple-post-quantum-cipher-note';
const SAVE_DELAY_MS = 700;
const encoder = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;
type LockMode = 'normal' | 'privacy' | 'closing';

export interface LockSettings {
  inactivitySeconds: number;
  lockOnFocusLoss: boolean;
}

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
  locking: LockMode | null;
  saveFailed: boolean;
  recoveryPath?: string;
  sealedDraft?: Bytes;
  lastActivity: number;
  idleFooter: HTMLLabelElement;
  progress: HTMLProgressElement;
  status: HTMLParagraphElement;
  releaseCaptureProtection?: () => void;
}

interface Draft {
  path: string;
  previous: Bytes;
  recoveryPath?: string;
  sealed?: Bytes;
  text?: string;
}

export class VaultView extends FileView {
  private session: Session | null = null;
  private draft: Draft | null = null;
  private note: TFile | null = null;
  private readonly watchedDocuments = new WeakSet<Document>();
  private leafObserver?: MutationObserver;
  private epoch = 0;
  private unlocking = false;
  private saveTimer?: number;
  private lockTimer?: number;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly store: NoteStore,
    private readonly checkPlugins: () => Promise<string>,
    private readonly clipboardAllowed: () => boolean,
    private readonly lockSettings: () => LockSettings,
    private readonly changePassphrase: (note: TFile) => void,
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
    this.watchWindow();
    this.watchLeaf();
    this.register(() => this.leafObserver?.disconnect());
    this.register(this.contentEl.onWindowMigrated(() => {
      this.lockForPrivacy();
      this.watchWindow();
      this.watchLeaf();
    }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
      if (this.app.workspace.getActiveViewOfType(VaultView) === this) {
        this.watchWindow();
        this.watchLeaf();
      } else {
        this.onFocusLost();
      }
    }));
    return Promise.resolve();
  }

  private watchLeaf(): void {
    this.leafObserver?.disconnect();
    const leaf = this.containerEl.parentElement;
    if (!leaf) return;
    // Obsidian updates the leaf before publishing its debounced active-leaf event.
    this.leafObserver ??= new MutationObserver(() => {
      if (this.app.workspace.getActiveViewOfType(VaultView) !== this) this.onFocusLost();
    });
    this.leafObserver.observe(leaf, { attributes: true, attributeFilter: ['class'] });
  }

  private watchWindow(): void {
    const doc = this.contentEl.ownerDocument;
    const win = doc.defaultView;
    if (!win || this.watchedDocuments.has(doc)) return;
    this.watchedDocuments.add(doc);
    const stillInWindow = () => this.contentEl.ownerDocument === doc;
    this.registerDomEvent(win, 'blur', () => {
      if (stillInWindow()) this.onFocusLost();
    });
    this.registerDomEvent(win, 'focus', () => {
      if (stillInWindow()) this.checkIdle();
    });
    this.registerDomEvent(doc, 'visibilitychange', () => {
      if (!stillInWindow()) return;
      if (doc.hidden) this.onFocusLost();
      else this.checkIdle();
    });
    this.registerDomEvent(win, 'pagehide', () => {
      if (stillInWindow()) void this.lock('closing');
    });
  }

  private onFocusLost(): void {
    if (!this.session || this.lockSettings().lockOnFocusLoss) this.lockForPrivacy();
  }

  private lockForPrivacy(): void {
    if (this.session || this.unlocking || this.contentEl.querySelector<HTMLInputElement>('input[type="password"]')?.value) {
      void this.lock('privacy');
    }
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.note = file.extension === FILE_EXTENSION ? file : null;
    await this.lock('closing');
    if (this.file === file && file.extension !== FILE_EXTENSION) {
      this.contentEl.createEl('p', { text: `This editor opens encrypted .${FILE_EXTENSION} notes.` });
    }
  }

  async onUnloadFile(): Promise<void> {
    this.note = null;
    await this.lock('closing');
  }

  async onRename(file: TFile): Promise<void> {
    if (file === this.note) {
      if (this.session) this.session.path = file.path;
      if (this.draft) this.draft.path = file.path;
      this.contentEl.querySelector('.jsvault-unlock-header .jsvault-hint')?.setText(file.name);
    }
    await super.onRename(file);
  }

  async onClose(): Promise<void> {
    this.note = null;
    await this.lock('closing');
  }

  async lock(mode: LockMode = 'normal'): Promise<void> {
    const session = this.session;
    if (mode === 'closing' && this.draft) {
      this.draft = null;
      new Notice('The encrypted note closed with unsaved changes.', 12_000);
    }
    if (session) {
      const priorMode = session.locking;
      if (mode === 'closing' || (mode === 'privacy' && priorMode !== 'closing') || !priorMode) {
        session.locking = mode;
      }
      if (mode !== 'normal' && (!priorMode || priorMode === 'normal')) {
        this.contentEl.empty();
        this.contentEl.createEl('p', { cls: 'jsvault-status', text: 'Saving and locking…', attr: { role: 'status' } });
      }
      if (priorMode && mode !== 'closing') return;
    }
    this.epoch++;
    this.unlocking = false;
    window.clearTimeout(this.saveTimer);
    window.clearTimeout(this.lockTimer);
    let recoveryPath: string | undefined;
    if (session) {
      session.status.setText('Saving and locking…');
      const saved = await this.save();
      if (this.session !== session) return;
      if (!saved) {
        if (session.locking === 'normal') {
          session.locking = null;
          this.checkIdle();
          return;
        }
        if (session.locking === 'privacy') {
          this.draft = {
            path: session.path, previous: session.previous, recoveryPath: session.recoveryPath,
            sealed: session.sealedDraft, text: session.sealedDraft ? undefined : session.editor.state.doc.toString(),
          };
        } else {
          new Notice('The encrypted note closed with unsaved changes.', 12_000);
        }
      }
      if (saved && session.path === this.note?.path) recoveryPath = session.recoveryPath;
      session.editor.destroy();
      session.key?.destroy();
      this.session = null;
      session.releaseCaptureProtection?.();
    }
    this.showLocked(recoveryPath);
  }

  // Reports whether the file on disk holds every edit made in this view.
  async lockSaved(): Promise<boolean> {
    const session = this.session;
    await this.lock();
    return !this.session && !this.draft && !session?.recoveryPath;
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
    if (this.draft?.path === note.path) {
      form.createEl('p', {
        cls: 'jsvault-warning',
        text: 'This note has unsaved changes in memory. Unlock it and retry saving before closing the note.',
      });
    }
    addPassphraseWarning(form);
    const controls = createPassphraseControls(form);
    const pass = controls.fields.createEl('label', { text: 'Passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    const legacyHint = controls.fields.createEl('p', {
      cls: 'jsvault-hint',
      text: 'This note uses the legacy format (v1). To edit it, migrate it with the same passphrase. Migration keeps a v1 backup beside the note.',
      attr: { hidden: '' },
    });
    const actions = controls.fields.createDiv({ cls: 'jsvault-actions' });
    const button = actions.createEl('button', { type: 'submit', cls: 'mod-cta', text: 'Unlock and edit' });
    const migrate = actions.createEl('button', { type: 'submit', text: 'Unlock and migrate', attr: { hidden: '' } });
    actions.createEl('button', { type: 'button', text: 'Change passphrase' })
      .addEventListener('click', () => this.changePassphrase(note));
    if (this.draft?.path !== note.path) {
      void this.store.read(note.path).then(bytes => {
        if (!form.isConnected || checkEnvelope(bytes) !== 1) return;
        legacyHint.hidden = migrate.hidden = false;
        button.setText('Unlock read-only');
      }).catch(() => undefined);
    }
    const warning = form.createEl('p', { cls: 'jsvault-warning' });
    void this.checkPlugins().then(message => warning.setText(message));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.unlocking || !pass.value) return;
      const upgrade = event.submitter === migrate;
      const password = encoder.encode(pass.value);
      pass.value = '';
      this.unlocking = button.disabled = migrate.disabled = true;
      controls.showWorking(upgrade ? 'Decrypting and migrating…' : 'Decrypting…');
      const epoch = this.epoch;
      void this.unlock(note, password, epoch, upgrade)
        .catch(error => {
          if (epoch === this.epoch) {
            controls.status.setText(error instanceof VaultCryptoError ? error.message : 'Could not open the encrypted note.');
          }
        }).finally(() => {
          if (epoch !== this.epoch) return;
          this.unlocking = button.disabled = migrate.disabled = false;
          if (!form.isConnected) return;
          controls.restoreFields();
          if (form.ownerDocument.hasFocus()) pass.focus({ preventScroll: true });
        });
    });
  }

  private async unlock(note: TFile, password: Bytes, epoch: number, upgrade: boolean): Promise<void> {
    const path = note.path;
    const isCurrent = () => {
      const doc = this.contentEl.ownerDocument;
      return epoch === this.epoch && note.path === path && !doc.hidden && doc.hasFocus()
        && this.app.workspace.getActiveViewOfType(VaultView) === this;
    };
    try {
      if (epoch !== this.epoch) return;
      if (!isCurrent()) throw new VaultCryptoError('Focus this note before unlocking it.');
      this.watchLeaf();
      const draft = this.draft?.path === path ? this.draft : null;
      const bytes = draft ? (draft.sealed ?? draft.previous) : await this.store.read(path);
      if (!isCurrent()) return;
      const migrated = upgrade && !draft && checkEnvelope(bytes) === 1
        ? await this.migrateNote(path, bytes, password, isCurrent)
        : null;
      const opened = migrated ?? await openNote(bytes, password, isCurrent);
      if (!isCurrent()) {
        opened.key?.destroy();
        return;
      }
      try {
        this.showEditor(draft?.text ?? opened.text, {
          path, previous: migrated?.ciphertext ?? draft?.previous ?? bytes, key: opened.key, recoveryPath: draft?.recoveryPath,
        }, Boolean(draft));
        this.draft = null;
      } catch (error) {
        opened.key?.destroy();
        await this.lock();
        new Notice('Could not open the encrypted note editor.');
        throw error;
      }
    } finally {
      password.fill(0);
    }
  }

  private async migrateNote(path: string, previous: Bytes, password: Bytes, isCurrent: () => boolean) {
    const prepared = await prepareMigration(previous, password, isCurrent);
    try {
      const backup = await this.store.migrate(path, previous, prepared.ciphertext, isCurrent);
      new Notice(`Note migrated. Your encrypted v1 backup is at "${backup}".`, 12_000);
      return prepared;
    } catch {
      prepared.key.destroy();
      throw new VaultCryptoError('Could not finish migration. Reopen the note and try again.');
    }
  }

  private usesLivePreview(): boolean {
    const vault = this.app.vault as Vault & { getConfig?: (key: 'livePreview') => unknown };
    try {
      return vault.getConfig?.('livePreview') !== false;
    } catch {
      return true;
    }
  }

  private showEditor(text: string, data: Pick<Session, 'path' | 'previous' | 'key' | 'recoveryPath'>, restoredDraft: boolean): void {
    this.watchWindow();
    this.watchLeaf();
    this.contentEl.empty();
    const readOnly = !data.key;
    const toolbar = this.contentEl.createDiv({ cls: 'jsvault-actions' });
    const button = toolbar.createEl('button', {
      text: readOnly ? 'Lock' : 'Save & lock',
      attr: { title: readOnly ? 'Lock this note' : 'Save pending changes and lock this note' },
    });
    button.addEventListener('click', () => void this.lock());
    if (!readOnly) {
      toolbar.createEl('button', {
        text: 'Save changes', attr: { title: 'Save the encrypted file and keep this note open' },
      }).addEventListener('click', () => {
        if (this.session?.locking) return;
        this.recordActivity();
        void this.save();
      });
      toolbar.createEl('button', {
        text: 'Change passphrase', attr: { title: 'Save and lock this note, then choose a new passphrase' },
      }).addEventListener('click', () => {
        if (this.note && !this.session?.locking) this.changePassphrase(this.note);
      });
    }
    const status = this.contentEl.createEl('p', { cls: 'jsvault-status', attr: { role: 'status' } });
    if (readOnly) status.setText('Legacy format (v1). To edit, lock the note and choose "Unlock and migrate".');
    const activity = () => { this.recordActivity(); return false; };
    const editorHost = this.contentEl.createDiv({ cls: 'jsvault-editor' });
    const idleFooter = this.contentEl.createEl('label', { cls: 'jsvault-idle-footer' });
    idleFooter.createSpan({ text: readOnly ? 'Time to auto-lock' : 'Time to auto-lock and save' });
    const progress = idleFooter.createEl('progress', { cls: 'jsvault-idle-progress' });
    const state = EditorState.create({
      doc: text,
      extensions: [
        markdown({ base: markdownLanguage, addKeymap: false, completeHTMLTags: false }),
        this.usesLivePreview() ? markdownPreview : syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        EditorView.lineWrapping,
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({
          'aria-label': 'Private note', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off',
          ...(readOnly ? { tabindex: '0', 'aria-readonly': 'true' } : {}),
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
          if (readOnly || this.session?.locking) return false;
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
          this.session.sealedDraft = undefined;
          this.recordActivity();
          window.clearTimeout(this.saveTimer);
          if (!this.session.saveFailed) this.saveTimer = window.setTimeout(() => void this.save(), SAVE_DELAY_MS);
        }),
      ],
    });
    const releaseCaptureProtection = protectNoteWindow(this.contentEl.ownerDocument.defaultView);
    let editor: EditorView;
    try {
      editor = new EditorView({ parent: editorHost, state });
    } catch (error) {
      editorHost.empty();
      releaseCaptureProtection?.();
      throw error;
    }
    this.session = {
      ...data, editor, pending: null, dirty: restoredDraft, locking: null, saveFailed: restoredDraft,
      lastActivity: Date.now(), idleFooter, progress, status, releaseCaptureProtection,
    };
    if (restoredDraft) this.showSaveFailure(this.session);
    editor.focus();
    this.refreshLockSettings();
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

  refreshLockSettings(): void {
    const session = this.session;
    if (!session) return;
    const { inactivitySeconds, lockOnFocusLoss } = this.lockSettings();
    const doc = this.contentEl.ownerDocument;
    if (lockOnFocusLoss && (doc.hidden || !doc.hasFocus() || this.app.workspace.getActiveViewOfType(VaultView) !== this)) {
      this.lockForPrivacy();
      return;
    }
    session.idleFooter.hidden = inactivitySeconds === 0;
    if (inactivitySeconds > 0) {
      session.progress.max = inactivitySeconds * 1000;
      session.progress.title = `Locks after ${inactivitySeconds} seconds of inactivity`;
    }
    this.checkIdle();
  }

  private checkIdle(): void {
    window.clearTimeout(this.lockTimer);
    const session = this.session;
    if (!session || session.locking) return;
    const timeout = this.lockSettings().inactivitySeconds * 1000;
    if (timeout === 0) return;
    const remaining = timeout - (Date.now() - session.lastActivity);
    if (remaining <= 0) {
      void this.lock('privacy');
      return;
    }
    session.progress.value = remaining;
    this.lockTimer = window.setTimeout(() => this.checkIdle(), Math.min(remaining, 250));
  }

  private async save(): Promise<boolean> {
    const session = this.session;
    if (!session?.key) return true;
    const { key } = session;
    while (session.pending || session.dirty) {
      session.pending ??= this.saveSnapshot(session, key).finally(() => { session.pending = null; });
      if (!await session.pending) return false;
    }
    this.checkIdle();
    return true;
  }

  private async saveSnapshot(session: Session, key: NonNullable<Session['key']>): Promise<boolean> {
    session.dirty = false;
    const doc = session.editor.state.doc;
    let ciphertext: Awaited<ReturnType<typeof key.seal>> | undefined;
    try {
      ciphertext = await key.seal(encoder.encode(doc.toString()));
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
      session.sealedDraft = undefined;
      session.status.classList.toggle('jsvault-warning', Boolean(session.recoveryPath));
      session.status.setText(session.recoveryPath
        ? `Your changes are being saved to the encrypted copy ${session.recoveryPath}.`
        : '');
      return true;
    } catch {
      session.dirty = true;
      session.saveFailed = true;
      if (ciphertext && session.editor.state.doc === doc) session.sealedDraft = ciphertext;
      this.showSaveFailure(session);
      return false;
    }
  }

  private showSaveFailure(session: Session): void {
    session.status.addClass('jsvault-warning');
    session.status.setText('Changes are unsaved. Retry with Save changes or Save & lock before closing the note.');
  }
}
