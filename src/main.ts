import { FileSystemAdapter, Modal, Notice, Plugin, PluginSettingTab, Setting, setIcon, type App, type SettingDefinitionItem, type TFile, type WorkspaceLeaf } from 'obsidian';
import { changePassphrase, checkEnvelope, createNote, VaultCryptoError } from './crypto.ts';
import { estimatePassphraseStrength } from './passphrase-strength.ts';
import { FILE_EXTENSION, NoteStore } from './storage.ts';
import { addPassphraseWarning, createPassphraseControls, VaultView, VIEW_TYPE, type LockSettings } from './view.ts';

const textEncoder = new TextEncoder();
const MIN_PASSPHRASE_LENGTH = 20;
const DEFAULT_INACTIVITY_SECONDS = 30;
const useAlone = 'For the most private setup, consider keeping especially sensitive notes in a separate vault with just this community plugin. You can also close other vaults before unlocking those notes.';
const passphrases = 'Use a random passphrase for each file and keep a copy separately. If you lose it, you lose access to that note.';
const oldCopies = 'Copies made before the change, such as backups or sync history, still open with the current passphrase.';
const legacyChange = 'This note uses the legacy format (v1). Changing its passphrase also saves it in the current format, which needs version 0.5.0 or later, and leaves no v1 backup.';
const inactivityLock = {
  name: 'Lock after inactivity (seconds)',
  desc: `Enter 0 to turn off the timer. The default is ${DEFAULT_INACTIVITY_SECONDS} seconds.`,
};
const focusLock = {
  name: 'Lock when the note loses focus',
  desc: 'Lock when you switch notes or tabs, leave the Obsidian window, or hide it. With this and the timer off, use "Save & lock" or the "Lock encrypted notes" command. Closing a note always locks it.',
};
const clipboard = {
  name: 'Allow copying and cutting while the file is unlocked and you are editing',
  desc: 'This is less secure. Text can remain in the clipboard or its history after the note locks, and other apps may read or sync it.',
};
const noteEncryption = 'New notes use Argon2id and AES-256-GCM. ML-KEM is used to open legacy notes. You can migrate them with the same passphrase. Anyone with a copy of the file can test passphrase guesses offline.';
const notePrivacy = 'The plugin saves the note body as encrypted data. While a note is unlocked, its text is in editor memory.';

function isInactivitySeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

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
      new Notice('Could not load note settings. Using the default settings.');
    }
    const store = new NoteStore(adapter.getBasePath());
    this.active = true;
    this.registerView(VIEW_TYPE, leaf => new VaultView(
      leaf, store, () => this.checkPlugins(), () => this.clipboardAllowed, () => this.lockSettings,
      note => void this.openPassphraseChange(store, note),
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

  private viewsOf(note: TFile): VaultView[] {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE)
      .map(({ view }) => view)
      .filter((view): view is VaultView => view instanceof VaultView && view.file === note);
  }

  private async openPassphraseChange(store: NoteStore, note: TFile): Promise<void> {
    const saved = await Promise.all(this.viewsOf(note).map(view => view.lockSaved()));
    if (!this.active) return;
    if (saved.includes(false)) {
      new Notice('This note has changes that are not in its file. Save or recover them before changing the passphrase.', 12_000);
      return;
    }
    new ChangePassphraseModal(this.app, store, note, () => this.active, () => {
      for (const view of this.viewsOf(note)) void view.lock();
    }).open();
  }

  get clipboardAllowed(): boolean {
    return this.preferences.allowClipboard === true;
  }

  get lockSettings(): LockSettings {
    const { inactivitySeconds, lockOnFocusLoss } = this.preferences;
    return {
      inactivitySeconds: isInactivitySeconds(inactivitySeconds) ? inactivitySeconds : DEFAULT_INACTIVITY_SECONDS,
      lockOnFocusLoss: lockOnFocusLoss !== false,
    };
  }

  updatePreferences(changes: Partial<LockSettings & { allowClipboard: boolean }>): Promise<void> {
    this.settingsWrite = this.settingsWrite.catch(() => {}).then(async () => {
      const next = { ...this.preferences, ...changes };
      await this.saveData(next);
      this.preferences = next;
      if (changes.inactivitySeconds !== undefined || changes.lockOnFocusLoss !== undefined) {
        this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach(({ view }) => {
          if (view instanceof VaultView) view.refreshLockSettings();
        });
      }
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
          { name: 'Passphrases', desc: passphrases },
          { ...clipboard, render: setting => this.renderClipboardToggle(setting) },
        ],
      },
      {
        type: 'group', heading: 'Locking', items: [
          { ...inactivityLock, render: setting => this.renderInactivitySeconds(setting) },
          { ...focusLock, render: setting => this.renderFocusLockToggle(setting) },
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
    this.containerEl.createEl('p', { text: passphrases });
    this.renderClipboardToggle(new Setting(this.containerEl).setName(clipboard.name).setDesc(clipboard.desc));
    new Setting(this.containerEl).setName('Locking').setHeading();
    this.renderInactivitySeconds(new Setting(this.containerEl).setName(inactivityLock.name).setDesc(inactivityLock.desc));
    this.renderFocusLockToggle(new Setting(this.containerEl).setName(focusLock.name).setDesc(focusLock.desc));
    new Setting(this.containerEl).setName('Note encryption').setHeading();
    this.containerEl.createEl('p', { text: noteEncryption });
    this.containerEl.createEl('p', { text: notePrivacy });
  }

  private renderClipboardToggle(setting: Setting): void {
    setting.addToggle(toggle => toggle.setValue(this.plugin.clipboardAllowed).onChange(async allowed => {
      toggle.setDisabled(true);
      try {
        await this.plugin.updatePreferences({ allowClipboard: allowed });
      } catch {
        toggle.setValue(this.plugin.clipboardAllowed);
        new Notice('Could not save the clipboard setting.');
      } finally {
        toggle.setDisabled(false);
      }
    }));
  }

  private renderInactivitySeconds(setting: Setting): void {
    setting.addText(text => {
      const input = text.inputEl;
      input.setAttrs({ type: 'number', min: '0', step: '1', 'aria-label': inactivityLock.name });
      text.setValue(String(this.plugin.lockSettings.inactivitySeconds));
      input.addEventListener('change', async () => {
        const inactivitySeconds = input.valueAsNumber;
        if (!isInactivitySeconds(inactivitySeconds)) {
          text.setValue(String(this.plugin.lockSettings.inactivitySeconds));
          new Notice('Enter a whole number of seconds, or 0 to turn off the timer.');
          return;
        }
        text.setDisabled(true);
        try {
          await this.plugin.updatePreferences({ inactivitySeconds });
          text.setValue(String(inactivitySeconds));
        } catch {
          text.setValue(String(this.plugin.lockSettings.inactivitySeconds));
          new Notice('Could not save the inactivity timeout.');
        } finally {
          text.setDisabled(false);
        }
      });
    });
  }

  private renderFocusLockToggle(setting: Setting): void {
    setting.addToggle(toggle => toggle.setValue(this.plugin.lockSettings.lockOnFocusLoss).onChange(async lockOnFocusLoss => {
      toggle.setDisabled(true);
      try {
        await this.plugin.updatePreferences({ lockOnFocusLoss });
      } catch {
        toggle.setValue(this.plugin.lockSettings.lockOnFocusLoss);
        new Notice('Could not save the focus lock setting.');
      } finally {
        toggle.setDisabled(false);
      }
    }));
  }
}

function addTitleIcon(title: HTMLElement): void {
  title.addClass('jsvault-title');
  const icon = title.createSpan({ cls: 'jsvault-icon', attr: { 'aria-hidden': 'true' } });
  setIcon(icon, 'lock-keyhole');
  title.prepend(icon);
}

// Shared by the creation and passphrase change dialogs.
function createNewPassphraseFields(fields: HTMLElement, label: string) {
  const first = fields.createEl('label', { text: label }).createEl('input', {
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
  const formWindow = fields.win;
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
  const second = fields.createEl('label', { text: `Confirm ${label.toLowerCase()}` }).createEl('input', {
    cls: 'jsvault-passphrase',
    attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
  });
  fields.createEl('p', {
    cls: 'jsvault-hint',
    text: `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A longer, less predictable passphrase is harder to guess. Choose six or more words at random from a large word list. Anyone who gets a copy of the file can try guesses offline.`,
  });
  return {
    first,
    error: () => first.value !== second.value || Array.from(first.value).length < MIN_PASSPHRASE_LENGTH
      ? `The passphrases must match and be at least ${MIN_PASSPHRASE_LENGTH} characters long.`
      : '',
    take() {
      const password = textEncoder.encode(first.value);
      first.value = second.value = '';
      updateStrength();
      return password;
    },
  };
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
    addTitleIcon(this.titleEl);
    const form = this.contentEl.createEl('form', { cls: 'jsvault-form' });
    addPassphraseWarning(form);
    const controls = createPassphraseControls(form);
    const { fields, status } = controls;
    const name = fields.createEl('label', { text: 'File name' }).createEl('input', {
      attr: { type: 'text', required: '', maxlength: '80', spellcheck: 'false' },
    });
    const passphrase = createNewPassphraseFields(fields, 'Passphrase');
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
      const problem = passphrase.error();
      if (problem) {
        status.setText(problem);
        return;
      }
      const password = passphrase.take();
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
        if (form.ownerDocument.hasFocus()) passphrase.first.focus({ preventScroll: true });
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

class ChangePassphraseModal extends Modal {
  private changing = false;
  private closed = false;

  constructor(
    app: App,
    private readonly store: NoteStore,
    private readonly note: TFile,
    private readonly isActive: () => boolean,
    private readonly onChanged: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle('Change passphrase');
    addTitleIcon(this.titleEl);
    const form = this.contentEl.createEl('form', { cls: 'jsvault-form' });
    form.createEl('p', { cls: 'jsvault-hint', text: this.note.name });
    addPassphraseWarning(form);
    const controls = createPassphraseControls(form);
    const { fields, status } = controls;
    const current = fields.createEl('label', { text: 'Current passphrase' }).createEl('input', {
      cls: 'jsvault-passphrase',
      attr: { type: 'password', required: '', autocomplete: 'off', maxlength: '256' },
    });
    const passphrase = createNewPassphraseFields(fields, 'New passphrase');
    fields.createEl('p', { cls: 'jsvault-warning', text: oldCopies });
    const legacyHint = fields.createEl('p', { cls: 'jsvault-hint', text: legacyChange, attr: { hidden: '' } });
    void this.store.read(this.note.path).then(bytes => {
      legacyHint.hidden = checkEnvelope(bytes) !== 1;
    }).catch(() => undefined);
    const actions = fields.createDiv({ cls: 'jsvault-actions' });
    actions.createEl('button', { type: 'submit', cls: 'mod-cta', text: 'Change passphrase' });
    actions.createEl('button', { type: 'button', text: 'Cancel' }).addEventListener('click', () => this.close());
    // The dialog can be taller than a small window.
    const showError = (message: string) => {
      status.setText(message);
      status.scrollIntoView({ block: 'nearest' });
    };
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.changing) return;
      const problem = passphrase.error()
        || (passphrase.first.value === current.value ? 'Choose a passphrase that differs from the current one.' : '');
      if (problem) {
        showError(problem);
        return;
      }
      const password = textEncoder.encode(current.value);
      current.value = '';
      const newPassword = passphrase.take();
      this.changing = true;
      controls.showWorking('Changing passphrase… Keep this window open.');
      void this.change(password, newPassword).then(() => {
        new Notice(`Passphrase changed for ${this.note.name}. Use the new one from now on.`, 12_000);
        this.onChanged();
        this.close();
      }).catch((error: unknown) => {
        if (this.closed) {
          new Notice(`The passphrase for ${this.note.name} was not changed. Keep using the current one.`, 12_000);
          return;
        }
        controls.restoreFields();
        if (form.ownerDocument.hasFocus()) current.focus({ preventScroll: true });
        showError(error instanceof VaultCryptoError
          ? error.message
          : 'Could not change the passphrase. The note still opens with the current one.');
      }).finally(() => {
        this.changing = false;
      });
    });
  }

  private async change(password: Uint8Array<ArrayBuffer>, newPassword: Uint8Array<ArrayBuffer>): Promise<void> {
    const { path } = this.note;
    const isCurrent = () => !this.closed && this.isActive() && this.note.path === path;
    try {
      const previous = await this.store.read(path);
      const ciphertext = await changePassphrase(previous, password, newPassword, isCurrent);
      await this.store.replace(path, previous, ciphertext, isCurrent);
    } finally {
      password.fill(0);
      newPassword.fill(0);
    }
  }

  onClose(): void {
    this.closed = true;
    for (const input of this.contentEl.querySelectorAll('input')) input.value = '';
    this.contentEl.empty();
  }
}
