import { Platform } from 'obsidian';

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
  releaseTimer?: number;
}

const protections = new Map<number, Protection>();

function isCaptureWindow(value: unknown): value is CaptureWindow {
  return typeof value === 'object' && value !== null
    && 'id' in value && typeof value.id === 'number'
    && 'isDestroyed' in value && typeof value.isDestroyed === 'function'
    && 'isContentProtected' in value && typeof value.isContentProtected === 'function'
    && 'setContentProtection' in value && typeof value.setContentProtection === 'function';
}

export function protectNoteWindow(win: Window | null): (() => void) | undefined {
  if (!win || !Platform.isDesktopApp || (!Platform.isWin && !Platform.isMacOS)) return;
  try {
    const nativeWindow: unknown = Reflect.get(win, 'electronWindow');
    if (!isCaptureWindow(nativeWindow) || nativeWindow.isDestroyed()) return;

    const id = nativeWindow.id;
    let protection = protections.get(id);
    if (!protection) {
      const enabledHere = !nativeWindow.isContentProtected();
      if (enabledHere) nativeWindow.setContentProtection(true);
      protection = { window: nativeWindow, users: 0, enabledHere };
      protections.set(id, protection);
    }
    window.clearTimeout(protection.releaseTimer);
    protection.users++;

    let active = true;
    const acquired = protection;
    return () => {
      if (!active) return;
      active = false;
      acquired.users--;
      if (acquired.users > 0) return;
      // Give the lock screen time to replace the last frame of the editor.
      acquired.releaseTimer = window.setTimeout(() => {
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
