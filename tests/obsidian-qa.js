// Execute inside Obsidian's dev renderer with only fictitious content.
void (async () => {
  const state = globalThis.__postQuantumCipherQA = { step: 'checking vault' };
  const markdownMenuOnly = globalThis.__postQuantumMarkdownMenuOnly === true;
  const wait = async (label, condition, timeout = 8000) => {
    state.step = label;
    const stop = Date.now() + timeout;
    do {
      const result = await condition();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < stop);
    throw new Error(label);
  };
  const expect = (condition, label) => { if (!condition) throw new Error(label); };
  try {
    expect(
      app.vault.getName() === '@Nexus-dev'
      && /[\\/]@Obsidian-dev[\\/]@Nexus-dev$/i.test(app.vault.adapter.getBasePath()),
      'Non-canonical test vault',
    );
    const id = 'just-simple-post-quantum-cipher';
    const viewType = id + '-note';
    const phrase = 'QA-fixture-pass-0123';
    expect(app.viewRegistry.getTypeByExtension('md_') === viewType, 'The plugin did not register the .md_ extension');
    expect(app.viewRegistry.getTypeByExtension('mdx') !== viewType, 'The plugin still registers .mdx');
    const warnsAboutPassphrase = form => {
      const notice = form.querySelector('.jsvault-passphrase-warning');
      return notice?.textContent.includes('you cannot open the encrypted file') &&
        notice.textContent.includes('Neither Obsidian nor this plugin saves it or can recover it');
    };
    if (!markdownMenuOnly) {
      const title = 'Just Simple Post Quantum Notes QA ' + Date.now();
      const marker = 'JSPQ-QA-fictitious-0eade91b';
      const disk = () => app.vault.adapter.readBinary(state.path);
      expect(app.commands.executeCommandById(id + ':create-note'), 'Command unavailable');
      const form = await wait('creation modal', () => [...document.querySelectorAll('.modal form.jsvault-form')].at(-1));
      expect(warnsAboutPassphrase(form), 'Missing passphrase loss warning at creation');
      expect(form.textContent.includes('six or more words at random') && form.textContent.includes('try guesses offline'),
        'Missing passphrase strength guidance');
      const [name, first, second] = form.querySelectorAll('input');
      expect(first.getBoundingClientRect().height >= 50 && parseFloat(getComputedStyle(first).fontSize) >= 24,
        'Creation passphrase field is not large');
      name.value = title;
      first.value = second.value = phrase.slice(0, -1);
      form.requestSubmit(form.querySelector('button[type="submit"]'));
      expect(form.querySelector('[role="status"]').textContent.includes('at least 20 characters'), 'Nineteen characters were accepted');
      first.value = second.value = phrase;
      form.requestSubmit(form.querySelector('button[type="submit"]'));
      const file = await wait('encrypted .md_ file exists', () => app.vault.getFileByPath(title + '.md_'), 40000);
      state.path = 'Pruebas/' + file.name;
      await app.fileManager.renameFile(file, state.path);
      const leaf = await wait('encrypted file opened in custom view', () => app.workspace
        .getLeavesOfType(viewType).find(leaf => leaf.view.file?.path === state.path));
      app.workspace.setActiveLeaf(leaf, { focus: true });
      const view = leaf.view;
      const here = selector => view.contentEl.querySelector(selector);
      const unlock = async (password = phrase) => {
        const lockedForm = await wait('locked form', () => here('form'));
        expect(warnsAboutPassphrase(lockedForm), 'Missing passphrase loss warning at unlock');
        const input = lockedForm.querySelector('input');
        expect(input.getBoundingClientRect().height >= 50 && parseFloat(getComputedStyle(input).fontSize) >= 24,
          'Unlock passphrase field is not large');
        input.value = password;
        lockedForm.requestSubmit(lockedForm.querySelector('button[type="submit"]'));
      };

      await unlock('wrong passphrase');
      await wait('reject incorrect passphrase', () => here('.jsvault-status')?.textContent.includes('Incorrect passphrase'), 30000);
      await unlock();
      await wait('edit unlocked, DOM and CodeMirror available', () => here('.cm-editor') && view.session, 30000);
      const editor = here('.cm-content');
      expect(editor.isContentEditable, 'Unlocked editor is not editable');
      const progress = here('.jsvault-idle-progress');
      const secondsLeft = () => progress?.value / 1000;
      const bounds = progress?.getBoundingClientRect();
      const editorBounds = here('.jsvault-editor').getBoundingClientRect();
      expect(bounds?.width > 0 && Math.abs(bounds.width - editorBounds.width) < 2 && bounds.top >= editorBounds.bottom,
        'The inactivity bar does not span the bottom of the editor');
      expect(progress.max === 30_000 && secondsLeft() >= 28, 'The inactivity bar did not start near 30 seconds');
      editor.focus();
      document.execCommand('insertText', false, marker);
      await wait('typing works in the editable DOM', () => view.session.editor.state.doc.toString().includes(marker));
      const content = await wait('encrypted autosave', async () => {
        const data = await disk();
        return data.byteLength > 1744 && data;
      });
      expect(Buffer.from(content).subarray(0, 7).toString() === 'JSPQCIP', 'File magic missing');
      expect(!Buffer.from(content).includes(marker), 'Plaintext persisted');
      const cache = app.metadataCache.getFileCache(file);
      expect(!cache?.headings?.length && !JSON.stringify(cache ?? {}).includes(marker), 'Cleartext indexed by Obsidian');
      state.step = 'checking that typing resets the 30-second inactivity timer';
      await new Promise(resolve => setTimeout(resolve, 16_000));
      expect(here('.cm-editor'), 'The editor locked before 30 seconds');
      expect(secondsLeft() > 0 && secondsLeft() < 18, 'The visible countdown did not decrease');
      const earlierActivity = view.session.lastActivity;
      editor.focus();
      document.execCommand('insertText', false, ' more typing');
      await wait('typing extended the deadline', () => view.session.lastActivity > earlierActivity);
      expect(secondsLeft() >= 28, 'Typing did not reset the visible countdown');
      await new Promise(resolve => setTimeout(resolve, 15_000));
      expect(here('.cm-editor'), 'The editor locked at the original deadline despite typing');
      await wait('automatic lock after inactivity', () => !here('.cm-editor') && here('form'), 18000);
      expect(!view.contentEl.textContent.includes(marker), 'Locked view retained visible plaintext');
      expect(!here('.jsvault-idle-progress'), 'The inactivity bar remained visible after locking');

      await unlock();
      await wait('saved content can reopen', () => {
        const text = here('.cm-content')?.textContent;
        return text?.includes(marker) && text.includes('more typing');
      }, 40000);

      const store = view.store;
      const click = label => {
        const button = [...view.contentEl.querySelectorAll('button')].find(item => item.textContent === label);
        expect(button, `Missing ${label} button`);
        button.click();
      };
      const append = text => {
        const editor = view.session.editor;
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: text } });
      };
      const beforeFailure = Buffer.from(await disk());
      let releaseWrite;
      const blockedWrite = new Promise(resolve => { releaseWrite = resolve; });
      let attempts = 0;
      try {
        view.store = {
          read: path => store.read(path),
          async save() {
            attempts++;
            await blockedWrite;
            throw new Error('Simulated test write failure');
          },
        };
        append('\nJSPQ-test-retry');
        click('Save & lock');
        await wait('save and lock awaits the write', () => attempts === 1 && view.session?.locking);
        expect(here('.cm-editor') && !here('form'), 'The editor locked before the write finished');
        releaseWrite();
        await wait('lock remains open after both writes fail', () => view.session?.saveFailed && !view.session.locking);
        expect(attempts === 2, 'The failed save did not attempt exactly one recovery copy');
        expect(view.session.dirty && here('.cm-content').textContent.includes('JSPQ-test-retry'), 'Unsaved changes were lost');
        expect(here('[role="status"]').textContent.includes('auto-lock is paused'), 'Missing persistent write warning');
        expect(Buffer.from(await disk()).equals(beforeFailure), 'Failed writes modified the original');

        view.store = store;
        click('Save & lock');
        await wait('locking succeeds on retry', () => !view.session && here('form'));
        await unlock();
        await wait('retried changes are readable', () => here('.cm-content')?.textContent.includes('JSPQ-test-retry'), 40000);

        const recoveredWrites = [];
        view.store = {
          read: path => store.read(path),
          async save(path, ...args) {
            if (path === state.path) throw new Error('Simulated test replacement failure');
            await store.save(path, ...args);
            recoveredWrites.push(path);
          },
        };
        const beforeRecovery = Buffer.from(await disk());
        append('\nJSPQ-test-recovery');
        click('Save changes');
        const recoveryPath = await wait('encrypted recovery copy is available', () => view.session?.recoveryPath);
        append('\nJSPQ-test-recovery-followup');
        click('Save & lock');
        await wait('lock confirms the recovery copy', () => !view.session && here('form'));
        expect(recoveredWrites.length === 2 && recoveredWrites.every(path => path === recoveryPath),
          'Additional saves did not reuse the encrypted recovery copy');
        expect(here('.jsvault-warning').textContent.includes(recoveryPath), 'The locked view lost the recovery path');
        expect(Buffer.from(await disk()).equals(beforeRecovery), 'Recovery changed the original');
        const recovery = await wait('recovery file is indexed', () => app.vault.getFileByPath(recoveryPath));
        const recoveredBytes = Buffer.from(await app.vault.adapter.readBinary(recovery.path));
        expect(recoveredBytes.subarray(0, 7).toString() === 'JSPQCIP' && !recoveredBytes.includes('JSPQ-test-recovery'),
          'Recovery file contains readable changes');
        state.recoveryPath = 'Pruebas/' + recovery.name;
        await app.fileManager.renameFile(recovery, state.recoveryPath);
      } finally {
        releaseWrite();
        view.store = store;
        await view.lock();
      }

      await unlock();
      await wait('editor open for window blur test', () => view.session, 40000);
      append('\nJSPQ-test-window-blur');
      window.dispatchEvent(new Event('blur'));
      expect(!here('.cm-editor'), 'Window blur left the editor visible');
      await wait('window blur locks the note', () => !view.session && here('form'));
      window.dispatchEvent(new Event('focus'));
      expect(here('form') && !here('.cm-editor'), 'Window focus reopened the note');
      await unlock();
      await wait('window blur saved the pending edits', () => here('.cm-content')?.textContent.includes('JSPQ-test-window-blur'), 40000);

      let otherLeaf;
      try {
        view.store = {
          read: path => store.read(path),
          async save() { throw new Error('Simulated test write failure'); },
        };
        append('\nJSPQ-test-tab-switch-draft');
        otherLeaf = app.workspace.getLeaf('tab');
        app.workspace.setActiveLeaf(otherLeaf, { focus: true });
        await Promise.resolve();
        expect(!here('.cm-editor'), 'Changing tabs left the editor visible');
        await wait('tab switch locks even when both writes fail', () => !view.session && here('form'));
        expect(view.draft?.sealed instanceof Uint8Array && view.draft.text === undefined, 'The paused draft was not encrypted');
        expect(!view.contentEl.textContent.includes('JSPQ-test-tab-switch-draft'), 'The locked view shows the draft text');
        expect(here('.jsvault-warning').textContent.includes('unsaved changes in memory'), 'Missing locked draft warning');
        otherLeaf.detach();
        otherLeaf = undefined;
        app.workspace.setActiveLeaf(leaf, { focus: true });
        expect(!here('.cm-editor'), 'Returning to the tab reopened the note');
        await unlock('wrong draft passphrase');
        await wait('the draft rejects an incorrect passphrase', () => here('.jsvault-status')?.textContent.includes('Incorrect passphrase'), 40000);
        expect(!here('.cm-editor') && view.draft?.sealed, 'An incorrect passphrase revealed or discarded the draft');
        view.store = store;
        await unlock();
        await wait('the correct passphrase restores all draft edits', () => here('.cm-content')?.textContent.includes('JSPQ-test-tab-switch-draft'), 40000);
        expect(view.session.dirty && view.session.saveFailed && !view.draft, 'The restored draft falsely shows as saved');
      } finally {
        view.store = store;
        otherLeaf?.detach();
      }

      const doc = view.contentEl.ownerDocument;
      const hidden = Object.getOwnPropertyDescriptor(doc, 'hidden');
      expect(view.session && here('.cm-editor'), 'The visibility test must start with an unlocked note');
      try {
        Object.defineProperty(doc, 'hidden', { configurable: true, value: true });
        doc.dispatchEvent(new Event('visibilitychange'));
        expect(!here('.cm-editor'), 'Hiding the document left the editor visible');
        await wait('hiding the document locks the note', () => !view.session && here('form'));
      } finally {
        if (hidden) Object.defineProperty(doc, 'hidden', hidden);
        else delete doc.hidden;
        doc.dispatchEvent(new Event('visibilitychange'));
      }
      expect(here('form') && !here('.cm-editor'), 'Returning visibility reopened the note');
    }

    const sourcePath = 'Pruebas/Markdown context menu QA ' + Date.now() + '.md';
    const sourceText = '# Markdown context menu test\n\n' + crypto.randomUUID();
    const source = await app.vault.create(sourcePath, sourceText);
    state.markdownPath = sourcePath;
    const sourceLeaf = app.workspace.getLeaf('tab');
    await sourceLeaf.openFile(source);
    app.workspace.setActiveLeaf(sourceLeaf, { focus: true });
    app.commands.executeCommandById('file-explorer:reveal-active-file');
    const sourceItem = await wait('original file visible in the explorer', () =>
      document.querySelector(`.nav-file-title[data-path="${sourcePath}"]`));
    const position = sourceItem.getBoundingClientRect();
    sourceItem.dispatchEvent(new MouseEvent('contextmenu', {
      button: 2, bubbles: true, cancelable: true, clientX: position.left + 5, clientY: position.top + 5,
    }));
    const menu = await wait('Markdown context menu opens', () => document.querySelector('.menu:has(.menu-item)'));
    expect(![...menu.querySelectorAll('.menu-item')].some(item => item.textContent.trim() === 'Encrypt note…'),
      'Markdown conversion is still available');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await app.vault.read(source) === sourceText, 'Ordinary Markdown content changed');
    expect(!await app.vault.adapter.exists(sourcePath.slice(0, -3) + '.md_'), 'Unexpected encrypted copy of Markdown');
    state.step = 'passed';
    const editorChecks = [
      '.md_ registered and .mdx unsupported', 'nineteen characters rejected', 'twenty characters accepted', 'large passphrase inputs',
      'wrong passphrase rejected', 'native typing edits the note', 'encrypted autosave', 'no Markdown cache',
      'typing resets visible 30-second countdown', 'idle lock and reopen',
      'lock waits for disk', 'failed writes keep unsaved edits open', 'retry saves all edits', 'encrypted recovery copy is reused',
      'window blur hides and locks the note and saves pending edits', 'tab switch locks with an encrypted unsaved draft',
      'the draft requires the original passphrase', 'hidden document locks the note',
    ];
    state.checks = [
      ...(markdownMenuOnly ? [] : editorChecks),
      'no conversion action on Markdown notes', 'ordinary Markdown remains intact',
    ];
  } catch (error) {
    state.error = String(error);
    throw error;
  }
})().catch(() => undefined);
