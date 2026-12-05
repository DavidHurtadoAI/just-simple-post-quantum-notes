import { FileSystemAdapter, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile, setIcon, type App, type WorkspaceLeaf } from 'obsidian';
import { createNote } from './crypto.ts';
import { ConversionError, FILE_EXTENSION, NoteStore, encryptedPathFor } from './storage.ts';
import { addPassphraseWarning, createPassphraseControls, VaultView, VIEW_TYPE } from './view.ts';

const textEncoder = new TextEncoder();
const MIN_PASSPHRASE_LENGTH = 10;
const useAlone = 'Use a dedicated vault with Just Simple Post Quantum Notes as its only community plugin. Close other vaults before unlocking a note.';

export default class JustSimpleVault extends Plugin {
  private active = false;
  private preferences: Record<string, unknown> = {};
  private settingsWrite = Promise.resolve();

  async onload(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return;
    try {
      const saved: unknown = await this.loadData();
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) this.preferences = { ...saved };
    } catch {
      new Notice('Could not load note settings. Copying and cutting remain blocked.');
    }
    const store = new NoteStore(adapter.getBasePath());
    this.active = true;
    this.registerView(VIEW_TYPE, leaf => new VaultView(
      leaf, store, () => this.checkPlugins(), () => this.clipboardAllowed,
    ));
    this.registerExtensions([FILE_EXTENSION], VIEW_TYPE);
    this.addCommand({
      id: 'create-note',
      name: 'Create encrypted note',
      callback: () => new CreateNoteModal(this.app, store, () => this.active).open(),
    });
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (!(file instanceof TFile) || file.extension !== 'md') return;
      menu.addItem(item => item.setTitle('Encrypt note…').setIcon('lock-keyhole').onClick(() => {
        new CreateNoteModal(this.app, store, () => this.active, file).open();
      }));
    }));
    this.addCommand({
      id: 'lock-notes',
      name: 'Lock encrypted notes',
      callback: () => this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach(({ view }) => {
        if (view instanceof VaultView) void view.lock();
      }),
    });
    this.addSettingTab(new VaultSettings(this.app, this));
  }

  onunload(): void {
    this.active = false;
    this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach((leaf: WorkspaceLeaf) => {
      if (leaf.view instanceof VaultView) void leaf.view.lock();
    });
  }

  get clipboardAllowed(): boolean {
    return this.preferences.allowClipboard === true;
  }

  setClipboardAllowed(allowed: boolean): Promise<void> {
    this.settingsWrite = this.settingsWrite.catch(() => {}).then(async () => {
      const next = { ...this.preferences, allowClipboard: allowed };
      await this.saveData(next);
      this.preferences = next;
    });
    return this.settingsWrite;
  }

  private async checkPlugins(): Promise<string> {
    try {
      const path = `${this.app.vault.configDir}/community-plugins.json`;
      const list: unknown = JSON.parse(await this.app.vault.adapter.read(path));
      if (Array.isArray(list) && list.some((id: unknown) => id !== this.manifest.id)) {
        return 'Other community plugins are enabled in this vault.';
      }
    } catch {
      return 'Could not check which community plugins are enabled in this vault.';
    }
    return '';
  }
}

class VaultSettings extends PluginSettingTab {
  constructor(app: App, private readonly plugin: JustSimpleVault) {
    super(app, plugin);
  }

  display(): void {
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: 'Safe use' });
    this.containerEl.createEl('p', { text: useAlone });
    this.containerEl.createEl('p', {
      text: 'An open note locks after 30 seconds of inactivity. Typing keeps it unlocked. Use a random passphrase for each file and keep a copy separately. If you lose it, you lose access to that note.',
    });
    new Setting(this.containerEl)
      .setName('Allow copying and cutting while the file is unlocked and you are editing')
      .setDesc('This is less secure. Text can remain in the clipboard or its history after the note locks, and other apps may read or sync it.')
      .addToggle(toggle => toggle.setValue(this.plugin.clipboardAllowed).onChange(async allowed => {
        toggle.setDisabled(true);
        try {
          await this.plugin.setClipboardAllowed(allowed);
        } catch {
          toggle.setValue(this.plugin.clipboardAllowed);
          new Notice('Could not save the clipboard setting.');
        } finally {
          toggle.setDisabled(false);
        }
      }));
    this.containerEl.createEl('h3', { text: 'Note encryption' });
    this.containerEl.createEl('p', {
      text: 'Each save uses ML-KEM-1024 (NIST FIPS 203) to encapsulate a fresh secret and AES-256-GCM to encrypt and authenticate the note. Argon2id derives the unlock key from the passphrase for that file.',
    });
    this.containerEl.createEl('p', {
      text: 'The plugin writes only encrypted note data. While a note is unlocked, its text is in editor memory. This version is pending independent security review.',
    });
  }
}

class CreateNoteModal extends Modal {
  private creating = false;
  private closed = false;

  constructor(
    app: App,
    private readonly store: NoteStore,
    private readonly isActive: () => boolean,
    private readonly source?: TFile,
  ) {
    super(app);
  }

  onOpen(): void {
    const sourcePath = this.source?.path;
    this.setTitle(sourcePath ? 'Encrypt Markdown note' : 'Create encrypted note');
    this.titleEl.addClass('jsvault-title');
    const icon = this.titleEl.createSpan({ cls: 'jsvault-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(icon, 'lock-keyhole');
    this.titleEl.prepend(icon);
    const form = this.contentEl.createEl('form', { cls: 'jsvault-form' });
    if (sourcePath) {
      const notice = form.createDiv({ cls: 'jsvault-conversion' });
      notice.createEl('strong', { text: sourcePath });
      notice.createEl('p', {
        text: 'After you confirm, this replaces the original Markdown file with an encrypted .mdx file. Older backups and File Recovery snapshots may still contain readable Markdown.',
      });
    }
    addPassphraseWarning(form);
    const controls = createPassphraseControls(form);
    const { fields, status } = controls;
    const name = sourcePath ? undefined : fields.createEl('label', { text: 'File name' }).createEl('input', {
      attr: { type: 'text', required: '', maxlength: '80', spellcheck: 'false' },
    });
    const first = fields.createEl('label', { text: 'Passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    const second = fields.createEl('label', { text: 'Confirm passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    fields.createEl('p', { cls: 'jsvault-hint', text: `Use at least ${MIN_PASSPHRASE_LENGTH} characters. Randomly chosen words are easier to remember and harder to guess.` });
    const actions = fields.createDiv({ cls: 'jsvault-actions' });
    const button = actions.createEl('button', { type: 'submit', cls: 'mod-cta', text: sourcePath ? 'Encrypt and replace' : 'Create' });
    actions.createEl('button', { type: 'button', text: 'Cancel' }).addEventListener('click', () => this.close());
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.creating) return;
      const title = name?.value.trim();
      if (!sourcePath && (!title || /[<>:"/\\|?*\p{Cc}]/u.test(title) || title.endsWith('.') ||
        /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(title) || title.startsWith('.'))) {
        status.setText('Choose a valid file name.');
        return;
      }
      if (first.value !== second.value || Array.from(first.value).length < MIN_PASSPHRASE_LENGTH) {
        status.setText(`The passphrases must match and be at least ${MIN_PASSPHRASE_LENGTH} characters long.`);
        return;
      }
      const password = textEncoder.encode(first.value);
      first.value = second.value = '';
      this.creating = button.disabled = true;
      controls.showWorking(sourcePath ? 'Encrypting Markdown note…' : 'Creating encrypted note…');
      const operation = sourcePath ? this.convert(sourcePath, password) : this.create(`${title}.${FILE_EXTENSION}`, password);
      void operation.catch((error: unknown) => {
        if (this.closed) return;
        if (error instanceof ConversionError) status.setText(error.message);
        else if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
          status.setText('A file with this name already exists. It has been left in place.');
        } else status.setText('Could not create the encrypted note. Check the file name and vault location.');
      }).finally(() => {
        this.creating = button.disabled = false;
        if (this.closed) return;
        controls.restoreFields();
        if (form.ownerDocument.hasFocus()) first.focus({ preventScroll: true });
      });
    });
  }

  private async create(path: string, password: Uint8Array<ArrayBuffer>): Promise<void> {
    const data = await createNote(password);
    if (this.closed || !this.isActive()) return;
    await this.store.save(path, data);
    await this.finish(path, `Created encrypted note ${path}.`);
  }

  private async convert(path: string, password: Uint8Array<ArrayBuffer>): Promise<void> {
    const editors = () => this.app.workspace.getLeavesOfType('markdown').filter(leaf =>
      leaf.view instanceof MarkdownView && leaf.view.file?.path === path);
    try {
      const destination = encryptedPathFor(path);
      if (this.app.vault.getAbstractFileByPath(destination)) {
        throw new ConversionError('An encrypted file with this name already exists. The original note has been left in place.');
      }
      if (!this.source || this.app.vault.getFileByPath(path) !== this.source) {
        throw new ConversionError('The original note was moved or removed. Open the context menu on the current file and try again.');
      }
      for (const leaf of editors()) {
        if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== path) continue;
        await leaf.view.save();
        await leaf.setViewState({ type: 'empty' });
      }
      const canReplace = () => !this.closed && this.isActive() &&
        this.app.vault.getFileByPath(path) === this.source && editors().length === 0;
      const result = await this.store.convertMarkdown(path, password, canReplace);
      if (!result) {
        throw new ConversionError('Conversion was canceled. The original note has been left in place.');
      }
      const message = result.originalKept
        ? `Created ${result.path}. The original Markdown file was kept because it changed or could not be removed.`
        : `Replaced the Markdown note with ${result.path}.`;
      await this.finish(result.path, message);
    } finally {
      password.fill(0);
    }
  }

  private async finish(path: string, message: string): Promise<void> {
    if (!this.isActive()) return;
    this.close();
    new Notice(message);
    // The filesystem watcher can publish the TFile after the atomic write resolves.
    for (let attempt = 0; attempt < 20 && this.isActive(); attempt++) {
      const file = this.app.vault.getFileByPath(path);
      if (file) {
        await this.app.workspace.getLeaf('tab').openFile(file);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  onClose(): void {
    this.closed = true;
    for (const input of this.contentEl.querySelectorAll('input')) input.value = '';
    this.contentEl.empty();
  }
}
