// Execute inside Obsidian's dev renderer with only fictitious content.
void (async () => {
  const state = globalThis.__postQuantumCipherQA = { step: 'checking vault' };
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
    const title = 'Just Simple Post Quantum Notes QA ' + Date.now();
    const marker = 'JSPQ-QA-fictitious-0eade91b';
    const phrase = 'Fictitious Obsidian UI test passphrase';
    const disk = () => app.vault.adapter.readBinary(state.path);
    expect(app.commands.executeCommandById(id + ':create-note'), 'Command unavailable');
    const form = await wait('creation modal', () => [...document.querySelectorAll('.modal form.jsvault-form')].at(-1));
    const [name, first, second] = form.querySelectorAll('input');
    name.value = title;
    first.value = second.value = phrase;
    form.requestSubmit(form.querySelector('button'));
    const file = await wait('encrypted file exists', () => app.vault.getFileByPath(title + '.jspq'), 30000);
    state.path = 'Pruebas/' + file.name;
    await app.fileManager.renameFile(file, state.path);
    const leaf = await wait('encrypted file opened in custom view', () => app.workspace
      .getLeavesOfType(viewType).find(leaf => leaf.view.file?.path === state.path));
    app.workspace.setActiveLeaf(leaf, { focus: true });
    const view = leaf.view;
    const here = selector => view.contentEl.querySelector(selector);
    const unlock = async (mode, password = phrase) => {
      const lockedForm = await wait('locked form', () => here('form'));
      lockedForm.querySelector('input').value = password;
      lockedForm.requestSubmit([...lockedForm.querySelectorAll('button')].find(button => button.textContent === mode));
    };

    await unlock('Edit', 'wrong passphrase');
    await wait('reject incorrect passphrase', () => here('.jsvault-status')?.textContent.includes('Incorrect passphrase'), 30000);
    await unlock('Edit');
    await wait('edit unlocked, DOM and CodeMirror available', () => here('.cm-editor') && view.session, 30000);
    const plain = '# Encryption test\n\n' + marker;
    view.session.editor.dispatch({ changes: { from: 0, insert: plain } });
    const content = await wait('encrypted autosave', async () => {
      const data = await disk();
      return data.byteLength > 1744 && data;
    });
    expect(Buffer.from(content).subarray(0, 7).toString() === 'JSPQCIP', 'File magic missing');
    expect(!Buffer.from(content).includes(marker), 'Plaintext persisted');
    const cache = app.metadataCache.getFileCache(file);
    expect(!cache?.headings?.length && !JSON.stringify(cache ?? {}).includes(marker), 'Cleartext indexed by Obsidian');
    window.dispatchEvent(new Event('blur'));
    expect(!here('.cm-editor') && here('form'), 'Window blur did not hide the editor');

    await unlock('View for 10 seconds');
    await wait('saved content decrypted in read-only view', () => here('.cm-content')?.textContent.includes(marker), 30000);
    expect(view.session.editor.state.readOnly, 'Read mode is writable');
    await wait('automatic lock after preview', () => !here('.cm-editor') && here('form'), 13000);
    expect(!view.contentEl.textContent.includes(marker), 'Locked view retained visible plaintext');
    state.step = 'passed';
    state.checks = ['create', 'wrong password', 'edit', 'encrypted autosave', 'no Markdown cache',
      'blur locks', 'read-only reopen', 'preview expires'];
  } catch (error) {
    state.error = String(error);
    throw error;
  }
})().catch(() => undefined);
