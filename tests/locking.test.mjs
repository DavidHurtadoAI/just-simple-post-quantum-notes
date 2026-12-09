import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Obsidian ships its runtime separately from the npm type declarations.
const obsidian = `export class FileView {
  registerDomEvent(target, event, handler) { target.addEventListener(event, handler); }
}
export class Notice {}
export const Platform = {};
export function setIcon() {}`;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'obsidian') {
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(obsidian) };
    }
    return nextResolve(specifier, context);
  },
});
const { VaultView } = await import('../src/view.ts');
hooks.deregister();

test('focus loss and the configured inactivity timeout can be enabled independently', t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const win = Object.assign(new EventTarget(), {
    clearTimeout: t.mock.fn(),
    setTimeout: t.mock.fn(() => 1),
  });
  const doc = Object.assign(new EventTarget(), {
    defaultView: win,
    hidden: false,
    hasFocus: () => true,
  });
  const preferences = { inactivitySeconds: 60, lockOnFocusLoss: false };
  const view = new VaultView({}, {}, () => '', () => false, () => preferences);
  view.app = { workspace: { getActiveViewOfType: () => view } };
  view.contentEl = { ownerDocument: doc };
  view.session = { lastActivity: 0, idleFooter: {}, progress: {} };
  view.lock = t.mock.fn();
  globalThis.window = win;
  t.after(() => { delete globalThis.window; });

  view.watchWindow();
  view.refreshLockSettings();
  assert.equal(view.session.progress.max, 60_000);
  win.dispatchEvent(new Event('blur'));
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(view.lock.mock.callCount(), 0);

  now = 59_999;
  const runTimer = () => win.setTimeout.mock.calls.at(-1).arguments[0]();
  runTimer();
  assert.equal(view.session.progress.value, 1);
  assert.equal(view.lock.mock.callCount(), 0);
  now = 60_000;
  runTimer();
  assert.deepEqual(view.lock.mock.calls[0].arguments, ['privacy']);

  const scheduled = win.setTimeout.mock.callCount();
  preferences.inactivitySeconds = 0;
  view.refreshLockSettings();
  assert.equal(view.session.idleFooter.hidden, true);
  assert.deepEqual(win.clearTimeout.mock.calls.at(-1).arguments, [1]);
  assert.equal(win.setTimeout.mock.callCount(), scheduled);
  runTimer();
  assert.equal(view.lock.mock.callCount(), 1);
  win.dispatchEvent(new Event('blur'));
  assert.equal(view.lock.mock.callCount(), 1);

  doc.hidden = false;
  preferences.lockOnFocusLoss = true;
  view.refreshLockSettings();
  win.dispatchEvent(new Event('blur'));
  assert.deepEqual(view.lock.mock.calls[1].arguments, ['privacy']);

  preferences.lockOnFocusLoss = false;
  win.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(view.lock.mock.calls[2].arguments, ['closing']);
});

test('opening a legacy note is read-only unless the user chooses to migrate', async t => {
  const legacy = new Uint8Array(Buffer.from(
    await readFile(new URL('./fixtures/0.4.4.md_.base64', import.meta.url), 'utf8'), 'base64',
  ));
  const passphrase = () => new TextEncoder().encode('PQN legacy fixture passphrase 0.4.4');
  const note = { path: 'Pruebas/Legacy QA.md_' };
  const store = {
    read: async () => legacy,
    migrate: t.mock.fn(async () => 'Pruebas/V1-backup-QA.md_'),
  };
  const view = new VaultView({}, store, () => '', () => false, () => ({}));
  view.app = { workspace: { getActiveViewOfType: () => view } };
  view.contentEl = { ownerDocument: { hidden: false, hasFocus: () => true } };
  view.watchLeaf = () => {};
  view.showEditor = t.mock.fn();

  await view.unlock(note, passphrase(), 0, false);
  const [legacyText, readOnlyNote] = view.showEditor.mock.calls[0].arguments;
  assert.equal(readOnlyNote.key, null);
  assert.equal(readOnlyNote.previous, legacy);
  assert.equal(store.migrate.mock.callCount(), 0);

  await view.unlock(note, passphrase(), 0, true);
  const [path, original, encrypted] = store.migrate.mock.calls[0].arguments;
  const [newText, migrated] = view.showEditor.mock.calls[1].arguments;
  assert.equal(path, note.path);
  assert.equal(original, legacy);
  assert.equal(encrypted[7], 2);
  assert.equal(migrated.previous, encrypted);
  assert.equal(newText, legacyText);
  migrated.key.destroy();
});
