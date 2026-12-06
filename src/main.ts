import { FileSystemAdapter, Modal, Notice, Plugin, PluginSettingTab, Setting, setIcon, type App, type SettingDefinitionItem, type WorkspaceLeaf } from 'obsidian';
import { createNote } from './crypto.ts';
import { estimatePassphraseStrength } from './passphrase-strength.ts';
import { FILE_EXTENSION, NoteStore } from './storage.ts';
import { addPassphraseWarning, createPassphraseControls, VaultView, VIEW_TYPE } from './view.ts';

const textEncoder = new TextEncoder();
const MIN_PASSPHRASE_LENGTH = 20;
const useAlone = 'For the most private setup, consider keeping especially sensitive notes in a separate vault with just this community plugin. You can also close other vaults before unlocking those notes.';
const locking = 'Notes lock when you leave the tab, when the window loses focus or is hidden, or after 30 seconds of inactivity. Use a random passphrase for each file and keep a copy separately. If you lose it, you lose access to that note.';
const clipboard = {
  name: 'Allow copying and cutting while the file is unlocked and you are editing',
  desc: 'This is less secure. Text can remain in the clipboard or its history after the note locks, and other apps may read or sync it.',
};
const noteEncryption = 'AES-256-GCM encrypts the note body. The file format uses ML-KEM-1024 (NIST FIPS 203), and Argon2id derives the unlock key from the passphrase. Anyone with a copy of the file can test passphrase guesses offline.';
const notePrivacy = 'The plugin saves the note body as encrypted data. While a note is unlocked, its text is in editor memory. Use fictitious data while independent security review is pending.';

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
      if (leaf.view instanceof VaultView) void leaf.view.lock('closing');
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

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: 'group', heading: 'Safe use', items: [
          { name: 'Dedicated vault', desc: useAlone },
          { name: 'Locking and passphrases', desc: locking },
          { ...clipboard, render: setting => this.renderClipboardToggle(setting) },
        ],
      },
      {
        type: 'group', heading: 'Note encryption', items: [
          { name: 'Encryption and passphrases', desc: noteEncryption },
          { name: 'While a note is unlocked', desc: notePrivacy },
        ],
      },
    ];
  }

  display(): void {
    this.containerEl.empty();
    new Setting(this.containerEl).setName('Safe use').setHeading();
    this.containerEl.createEl('p', { text: useAlone });
    this.containerEl.createEl('p', { text: locking });
    this.renderClipboardToggle(new Setting(this.containerEl).setName(clipboard.name).setDesc(clipboard.desc));
    new Setting(this.containerEl).setName('Note encryption').setHeading();
    this.containerEl.createEl('p', { text: noteEncryption });
    this.containerEl.createEl('p', { text: notePrivacy });
  }

  private renderClipboardToggle(setting: Setting): void {
    setting.addToggle(toggle => toggle.setValue(this.plugin.clipboardAllowed).onChange(async allowed => {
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
  }
}

class CreateNoteModal extends Modal {
  private creating = false;
  private closed = false;

  constructor(
    app: App,
    private readonly store: NoteStore,
    private readonly isActive: () => boolean,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle('Create encrypted note');
    this.titleEl.addClass('jsvault-title');
    const icon = this.titleEl.createSpan({ cls: 'jsvault-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(icon, 'lock-keyhole');
    this.titleEl.prepend(icon);
    const form = this.contentEl.createEl('form', { cls: 'jsvault-form' });
    addPassphraseWarning(form);
    const controls = createPassphraseControls(form);
    const { fields, status } = controls;
    const name = fields.createEl('label', { text: 'File name' }).createEl('input', {
      attr: { type: 'text', required: '', maxlength: '80', spellcheck: 'false' },
    });
    const first = fields.createEl('label', { text: 'Passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    const meter = fields.createDiv({ cls: 'jsvault-strength', attr: { 'data-strength': '0' } });
    const meterHeader = meter.createDiv({ cls: 'jsvault-strength-header' });
    const grade = meterHeader.createEl('strong', { text: 'Estimated strength', attr: { 'aria-live': 'polite' } });
    const lengthHint = meterHeader.createSpan({ cls: 'jsvault-strength-length', text: `0 / ${MIN_PASSPHRASE_LENGTH} characters` });
    const bars = meter.createDiv({ cls: 'jsvault-strength-bars', attr: { 'aria-hidden': 'true' } });
    for (let index = 0; index < 3; index++) bars.createSpan();
    const tip = meter.createEl('p', { cls: 'jsvault-hint', text: 'Enter a passphrase to see an estimate.' });
    const formWindow = form.win;
    let strengthTimer: number | undefined;
    const updateStrength = () => {
      formWindow.clearTimeout(strengthTimer);
      const length = Array.from(first.value).length;
      lengthHint.setText(length < MIN_PASSPHRASE_LENGTH
        ? `${length} / ${MIN_PASSPHRASE_LENGTH} characters`
        : `${length} characters`);
      if (!length) {
        meter.dataset.strength = '0';
        grade.setText('Estimated strength');
        tip.setText('Enter a passphrase to see an estimate.');
        return;
      }
      strengthTimer = formWindow.setTimeout(() => {
        if (!meter.isConnected) return;
        const result = estimatePassphraseStrength(first.value);
        meter.dataset.strength = String(result.bars);
        const heading = `Estimated strength: ${result.label}`;
        if (grade.textContent !== heading) grade.setText(heading);
        tip.setText(result.tip);
      }, 120);
    };
    first.addEventListener('input', updateStrength);
    const second = fields.createEl('label', { text: 'Confirm passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    fields.createEl('p', {
      cls: 'jsvault-hint',
      text: `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A longer, less predictable passphrase is harder to guess. Choose six or more words at random from a large word list. Anyone who gets a copy of the file can try guesses offline.`,
    });
    const actions = fields.createDiv({ cls: 'jsvault-actions' });
    const button = actions.createEl('button', { type: 'submit', cls: 'mod-cta', text: 'Create' });
    actions.createEl('button', { type: 'button', text: 'Cancel' }).addEventListener('click', () => this.close());
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.creating) return;
      const title = name.value.trim();
      if (!title || /[<>:"/\\|?*\p{Cc}]/u.test(title) || title.endsWith('.') ||
        /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(title) || title.startsWith('.')) {
        status.setText('Choose a valid file name.');
        return;
      }
      if (first.value !== second.value || Array.from(first.value).length < MIN_PASSPHRASE_LENGTH) {
        status.setText(`The passphrases must match and be at least ${MIN_PASSPHRASE_LENGTH} characters long.`);
        return;
      }
      const password = textEncoder.encode(first.value);
      first.value = second.value = '';
      updateStrength();
      this.creating = button.disabled = true;
      controls.showWorking('Creating encrypted note…');
      void this.create(`${title}.${FILE_EXTENSION}`, password).catch((error: unknown) => {
        if (this.closed) return;
        if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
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
      await new Promise<void>(resolve => window.setTimeout(resolve, 50));
    }
  }

  onClose(): void {
    this.closed = true;
    for (const input of this.contentEl.querySelectorAll('input')) input.value = '';
    this.contentEl.empty();
  }
}
