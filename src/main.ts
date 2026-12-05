import { FileSystemAdapter, Modal, Notice, Plugin, PluginSettingTab, type App, type WorkspaceLeaf } from 'obsidian';
import { createNote } from './crypto.ts';
import { FILE_EXTENSION, NoteStore } from './storage.ts';
import { VaultView, VIEW_TYPE } from './view.ts';

const textEncoder = new TextEncoder();
const useAlone = 'Use a dedicated vault with Just Simple Post Quantum Notes as its only community plugin. Close other vaults before unlocking a note.';

export default class JustSimpleVault extends Plugin {
  private active = false;

  onload(): void {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return;
    const store = new NoteStore(adapter.getBasePath());
    this.active = true;
    this.registerView(VIEW_TYPE, leaf => new VaultView(leaf, store, () => this.checkPlugins()));
    this.registerExtensions([FILE_EXTENSION], VIEW_TYPE);
    this.addCommand({
      id: 'create-note',
      name: 'Create encrypted note',
      callback: () => new CreateNoteModal(this.app, store, () => this.active).open(),
    });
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
  display(): void {
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: 'Safe use' });
    this.containerEl.createEl('p', { text: useAlone });
    this.containerEl.createEl('p', {
      text: 'The note locks when it loses focus or after 30 seconds of inactivity while editing. Use a random passphrase for each file and keep a copy separately. If you lose it, you lose access to that note.',
    });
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

  constructor(app: App, private readonly store: NoteStore, private readonly isActive: () => boolean) {
    super(app);
  }

  onOpen(): void {
    this.setTitle('Create encrypted note');
    const form = this.contentEl.createEl('form', { cls: 'jsvault-form' });
    const name = form.createEl('label', { text: 'File name' }).createEl('input', {
      attr: { type: 'text', required: '', maxlength: '80', spellcheck: 'false' },
    });
    const first = form.createEl('label', { text: 'Passphrase' }).createEl('input', {
      attr: { type: 'password', required: '', autocomplete: 'new-password', maxlength: '256' },
    });
    const second = form.createEl('label', { text: 'Confirm passphrase' }).createEl('input', {
      attr: { type: 'password', required: '', autocomplete: 'new-password', maxlength: '256' },
    });
    form.createEl('p', { text: 'The file name is visible. Use a passphrase made of randomly chosen words. You will need this passphrase each time you open the file.' });
    const button = form.createEl('button', { type: 'submit', cls: 'mod-cta', text: 'Create' });
    const status = form.createEl('p', { attr: { role: 'status' } });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.creating) return;
      const title = name.value.trim();
      if (!title || /[<>:"/\\|?*\p{Cc}]/u.test(title) || title.endsWith('.') ||
        /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(title) || title.startsWith('.')) {
        status.setText('Choose a valid file name.');
        return;
      }
      if (first.value !== second.value || first.value.length < 20) {
        status.setText('The passphrases must match and be at least 20 characters long.');
        return;
      }
      const password = textEncoder.encode(first.value);
      first.value = second.value = '';
      this.creating = button.disabled = true;
      status.setText('Creating encrypted note…');
      void this.create(title, password).catch(() => {
        if (!this.closed) status.setText('Could not create the note. Check the file name and vault location.');
      }).finally(() => {
        this.creating = button.disabled = false;
      });
    });
  }

  private async create(title: string, password: Uint8Array<ArrayBuffer>): Promise<void> {
    const data = await createNote(password);
    if (this.closed || !this.isActive()) return;
    const path = `${title}.${FILE_EXTENSION}`;
    await this.store.save(path, data);
    if (!this.isActive()) return;
    this.close();
    new Notice(`Created encrypted note ${path}.`);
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
