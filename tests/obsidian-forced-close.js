// Load only in @Nexus-dev. Uses an existing encrypted, disposable QA fixture.
(() => {
  const id = 'just-simple-post-quantum-cipher';
  const fs = require('node:fs/promises');
  const paths = require('node:path');
  const passphrase = 'Fictitious passphrase for the forced-close test 0439';
  const wait = async (condition, timeout = 40_000) => {
    const deadline = Date.now() + timeout;
    do {
      const state = condition();
      if (state) return state;
      await new Promise(resolve => setTimeout(resolve, 80));
    } while (Date.now() < deadline);
    throw new Error('The test note did not reach the expected state.');
  };
  const checkEnvironment = () => {
    if (app.vault.getName() !== '@Nexus-dev' ||
        !/[\\/]@Obsidian-dev[\\/]@Nexus-dev$/i.test(app.vault.adapter.getBasePath()) ||
        process.type !== 'renderer' || paths.basename(process.execPath).toLowerCase() !== 'obsidian.exe') {
      throw new Error('The test requires the renderer for the canonical @Nexus-dev vault.');
    }
  };
  let view;
  let file;
  let initial;
  globalThis.__jspqForcedClose = {
    async prepare(path) {
      checkEnvironment();
      if (!/^Pruebas\/JSPQ-forced-close-QA-[a-f0-9]{12}\.md_$/.test(path)) {
        throw new Error('Select a fixture created for this test.');
      }
      file = await wait(() => app.vault.getFileByPath(path));
      const leaf = app.workspace.getLeavesOfType(id + '-note').find(leaf => leaf.view.file === file)
        ?? app.workspace.getLeaf('tab');
      await leaf.openFile(file);
      app.workspace.setActiveLeaf(leaf, { focus: true });
      view = leaf.view;
      const form = await wait(() => view.contentEl.querySelector('form.jsvault-form'));
      form.querySelector('input').value = passphrase;
      form.requestSubmit(form.querySelector('button[type="submit"]'));
      await wait(() => view.session && view.contentEl.querySelector('.cm-content'));
      initial = Buffer.from(await app.vault.adapter.readBinary(file.path));
      return { pid: process.pid, path: file.path, baselineBytes: initial.length, focus: document.hasFocus() };
    },
    async arm(mode) {
      checkEnvironment();
      if (!view?.session || !document.hasFocus() || !['pending', 'during-replace'].includes(mode)) {
        throw new Error('The test window must be editing its fixture.');
      }
      const marker = 'JSPQ-QA-' + crypto.randomUUID();
      const session = view.session;
      const notePath = paths.resolve(app.vault.adapter.getFullPath(file.path));
      let markReady;
      const ready = new Promise(resolve => { markReady = resolve; });
      if (mode === 'during-replace') {
        // Pause only the atomic replacement of this fixture, after the real write and fsync.
        const rename = fs.rename;
        fs.rename = async function (from, to) {
          if (paths.resolve(to) !== notePath || !/^\.md_-[0-9a-f-]{36}\.tmp$/.test(paths.basename(from))) return rename(from, to);
          fs.rename = rename;
          const temp = await fs.readFile(from);
          const onDisk = await fs.readFile(to);
          markReady({
            previousIntact: onDisk.equals(initial),
            temporary: paths.basename(from),
            temporaryBytes: temp.length,
            temporaryEncrypted: temp.subarray(0, 7).toString() === 'JSPQCIP' && !temp.includes(marker),
          });
          return new Promise(() => {});
        };
        setTimeout(() => { fs.rename = rename; markReady({ interceptionMissed: true }); }, 6000);
      }
      session.editor.dispatch({ changes: { from: session.editor.state.doc.length, insert: '\n' + marker } });
      const visible = view.contentEl.querySelector('.cm-content').textContent.includes(marker);
      if (!visible || !session.dirty) throw new Error('The test marker must be visible and unsaved.');
      let observed = { pending: session.dirty };
      if (mode === 'during-replace') {
        const lock = [...view.contentEl.querySelectorAll('button')].find(button => button.textContent === 'Save & lock');
        if (!lock) throw new Error('The Save & lock button is missing.');
        lock.click();
        observed = await ready;
        if (!observed.temporaryEncrypted || !observed.previousIntact) throw new Error('Could not pause the replacement of the encrypted file.');
        observed.lockAwaitingWrite = session.locking && view.session === session && !!view.contentEl.querySelector('.cm-content');
        if (!observed.lockAwaitingWrite) throw new Error('Save & lock closed the editor before the write finished.');
      }
      // Only this vault's renderer exits. Windows maps SIGKILL to immediate termination.
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 150);
      return { ...observed, mode, visible, pid: process.pid, marker, path: file.path };
    },
    async inspect(markers, fixtures) {
      checkEnvironment();
      const id = app.appId;
      if (typeof id !== 'string' || !/^[0-9a-f]{16}$/i.test(id)) throw new Error('Unexpected vault identifier.');
      if (!markers.every(marker => /^JSPQ-QA-[0-9a-f-]{36}$/.test(marker))) throw new Error('Invalid test marker.');
      const names = new Set((await indexedDB.databases()).map(db => db.name));
      const checks = [passphrase, ...markers];
      const patterns = checks.flatMap(value => [Buffer.from(value, 'utf8'), Buffer.from(value, 'utf16le')]);
      const fixtureNames = fixtures.map(path => paths.basename(path));
      function contains(value, needles, binary = [], seen = new WeakSet()) {
        if (typeof value === 'string') return needles.some(needle => value.includes(needle));
        if (!value || typeof value !== 'object' || seen.has(value)) return false;
        if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
          const bytes = value instanceof ArrayBuffer ? Buffer.from(value)
            : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          return binary.some(pattern => bytes.includes(pattern));
        }
        seen.add(value);
        return Object.entries(value).some(([key, child]) =>
          contains(key, needles) || contains(child, needles, binary, seen));
      }
      async function inspectDatabase(suffix) {
        const name = `${id}-${suffix}`;
        const result = { suffix, available: names.has(name), records: 0, plaintext: 0, fixtureReferences: 0 };
        if (!result.available) return result;
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          for (const store of db.objectStoreNames) {
            await new Promise((resolve, reject) => {
              const cursor = db.transaction(store, 'readonly').objectStore(store).openCursor();
              cursor.onerror = () => reject(cursor.error);
              cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return resolve();
                result.records++;
                if (contains(row.value, checks, patterns) || contains(row.key, checks, patterns)) result.plaintext++;
                if (contains(row.value, fixtureNames) || contains(row.key, fixtureNames)) result.fixtureReferences++;
                row.continue();
              };
            });
          }
        } finally {
          db.close();
        }
        return result;
      }
      return Promise.all(['cache', 'backup'].map(inspectDatabase));
    },
  };
})();
