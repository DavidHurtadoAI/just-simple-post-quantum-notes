// Execute inside Obsidian's dev renderer with only fictitious content.
void (async () => {
  const state = globalThis.__postQuantumCipherQA = { step: 'checking vault' };
  const conversionOnly = globalThis.__postQuantumConversionOnly === true;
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
    const phrase = 'QA-ds7!F$2';
    const warnsAboutPassphrase = form => {
      const notice = form.querySelector('.jsvault-passphrase-warning');
      return notice?.textContent.includes('you cannot open the encrypted file') &&
        notice.textContent.includes('Neither Obsidian nor this plugin saves it or can recover it');
    };
    if (!conversionOnly) {
      const title = 'Just Simple Post Quantum Notes QA ' + Date.now();
      const marker = 'JSPQ-QA-fictitious-0eade91b';
      const disk = () => app.vault.adapter.readBinary(state.path);
      expect(app.commands.executeCommandById(id + ':create-note'), 'Command unavailable');
      const form = await wait('creation modal', () => [...document.querySelectorAll('.modal form.jsvault-form')].at(-1));
      expect(warnsAboutPassphrase(form), 'Missing passphrase loss warning at creation');
      const [name, first, second] = form.querySelectorAll('input');
      expect(first.getBoundingClientRect().height >= 50 && parseFloat(getComputedStyle(first).fontSize) >= 24,
        'Creation passphrase field is not large');
      name.value = title;
      first.value = second.value = '123456789';
      form.requestSubmit(form.querySelector('button[type="submit"]'));
      expect(form.querySelector('[role="status"]').textContent.includes('at least 10 characters'), 'Nine characters were accepted');
      first.value = second.value = phrase;
      form.requestSubmit(form.querySelector('button[type="submit"]'));
      const file = await wait('encrypted .mdx file exists', () => app.vault.getFileByPath(title + '.mdx'), 30000);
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
      window.dispatchEvent(new Event('blur'));
      expect(here('.cm-editor'), 'Window blur locked the editor immediately');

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
      }, 30000);
      await view.lock();
    }

    const conversionMarker = 'JSPQ-QA-conversion-' + crypto.randomUUID();
    const sourcePath = 'Pruebas/Markdown conversion QA ' + Date.now() + '.md';
    const source = await app.vault.create(sourcePath, '# Markdown conversion test\n\n' + conversionMarker);
    const sourceLeaf = app.workspace.getLeaf('tab');
    await sourceLeaf.openFile(source);
    app.workspace.setActiveLeaf(sourceLeaf, { focus: true });
    sourceLeaf.view.editor.setValue('# Markdown conversion test\n\n' + conversionMarker + ' with an open edit');
    app.commands.executeCommandById('file-explorer:reveal-active-file');
    const sourceItem = await wait('original file visible in the explorer', () =>
      document.querySelector(`.nav-file-title[data-path="${sourcePath}"]`));
    const position = sourceItem.getBoundingClientRect();
    sourceItem.dispatchEvent(new MouseEvent('contextmenu', {
      button: 2, bubbles: true, cancelable: true, clientX: position.left + 5, clientY: position.top + 5,
    }));
    const action = await wait('Encrypt note appears in the context menu', () =>
      [...document.querySelectorAll('.menu-item')].find(item => item.textContent.trim() === 'Encrypt note…'));
    action.click();
    const convert = await wait('conversion confirmation', () =>
      [...document.querySelectorAll('.modal form.jsvault-form')].at(-1));
    expect(convert.textContent.includes('replaces the original Markdown file'), 'Missing replacement warning');
    expect(warnsAboutPassphrase(convert), 'Missing passphrase loss warning before conversion');
    expect(await app.vault.adapter.exists(sourcePath), 'Original removed before confirmation');
    for (const input of convert.querySelectorAll('input[type="password"]')) input.value = phrase;
    convert.requestSubmit(convert.querySelector('button[type="submit"]'));
    const destination = sourcePath.slice(0, -3) + '.mdx';
    state.convertedPath = destination;
    const converted = await wait('Markdown replaced by encrypted .mdx', async () =>
      await app.vault.adapter.exists(destination) && !(await app.vault.adapter.exists(sourcePath)), 30000);
    expect(converted, 'Conversion did not replace the original');
    const convertedBytes = Buffer.from(await app.vault.adapter.readBinary(destination));
    expect(convertedBytes.subarray(0, 7).toString() === 'JSPQCIP' && !convertedBytes.includes(conversionMarker),
      'Converted content was not stored as ciphertext');
    const convertedLeaf = await wait('converted note opened in custom view', () => app.workspace
      .getLeavesOfType(viewType).find(leaf => leaf.view.file?.path === destination));
    app.workspace.setActiveLeaf(convertedLeaf, { focus: true });
    const convertedView = convertedLeaf.view;
    const convertedForm = convertedView.contentEl.querySelector('form');
    convertedForm.querySelector('input').value = phrase;
    convertedForm.requestSubmit(convertedForm.querySelector('button[type="submit"]'));
    await wait('converted last edit decrypts and remains editable', () => {
      const editorContent = convertedView.contentEl.querySelector('.cm-content');
      return editorContent?.isContentEditable && editorContent.textContent.includes(conversionMarker + ' with an open edit');
    }, 30000);
    await convertedView.lock();
    state.step = 'passed';
    const editorChecks = [
      'nine characters rejected', 'ten characters accepted', 'large passphrase inputs',
      'wrong passphrase rejected', 'native typing edits the note', 'encrypted autosave', 'no Markdown cache',
      'blur keeps the editor open', 'typing resets visible 30-second countdown', 'idle lock and reopen',
    ];
    state.checks = [
      ...(conversionOnly ? [] : editorChecks),
      'context-menu conversion', 'warns before replacement', 'last open edit encrypted and editable',
    ];
  } catch (error) {
    state.error = String(error);
    throw error;
  }
})().catch(() => undefined);
