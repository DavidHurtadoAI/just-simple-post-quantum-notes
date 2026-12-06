interface CaptureWindow {
  id: number;
  isDestroyed(): boolean;
  isContentProtected(): boolean;
  setContentProtection(enabled: boolean): void;
}

interface Protection {
  window: CaptureWindow;
  users: number;
  enabledHere: boolean;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

const protections = new Map<number, Protection>();

export function protectNoteWindow(win: Window | null): (() => void) | undefined {
  if (!win || (process.platform !== 'win32' && process.platform !== 'darwin')) return;
  try {
    const target = win as Window & { electronWindow?: CaptureWindow };
    const nativeWindow = target.electronWindow;
    if (!nativeWindow || nativeWindow.isDestroyed()) return;

    const id = nativeWindow.id;
    let protection = protections.get(id);
    if (!protection) {
      const enabledHere = !nativeWindow.isContentProtected();
      if (enabledHere) nativeWindow.setContentProtection(true);
      protection = { window: nativeWindow, users: 0, enabledHere };
      protections.set(id, protection);
    }
    clearTimeout(protection.releaseTimer);
    protection.users++;

    let active = true;
    const acquired = protection;
    return () => {
      if (!active) return;
      active = false;
      acquired.users--;
      if (acquired.users > 0) return;
      // Give the lock screen time to replace the last frame of the editor.
      acquired.releaseTimer = setTimeout(() => {
        protections.delete(id);
        try {
          if (acquired.enabledHere && !acquired.window.isDestroyed()) acquired.window.setContentProtection(false);
        } catch {
          // A closing window may no longer be reachable through Electron.
        }
      }, 200);
    };
  } catch {
    // Capture protection is optional on runtimes without Electron window controls.
    return undefined;
  }
}
