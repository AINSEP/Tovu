import type { BrowserWindow, WebContents } from "electron";

type AlertWindow = Pick<BrowserWindow, "isDestroyed" | "isFocused" | "isMinimized" | "restore" | "show" | "focus">;
type AlertSender = Pick<WebContents, "isDestroyed" | "focus">;
interface Alert {
  once(event: "click" | "close" | "failed", listener: () => void): unknown;
  show(): void;
}

// Keep the native object alive until the OS reports a click or dismissal.
const pending = new Set<Alert>();

function focusChat(window: AlertWindow, sender: AlertSender): boolean {
  if (window.isDestroyed() || sender.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  sender.focus();
  return true;
}

export async function notifyRun({ window, sender, supported, create }: {
  window: AlertWindow | null;
  sender: AlertSender;
  supported: boolean;
  create: () => Alert;
}): Promise<boolean> {
  if (!supported || !window || window.isDestroyed() || window.isFocused()) return false;
  const notification = create();
  return new Promise<boolean>((resolve, reject) => {
    const finish = (clicked: boolean) => {
      if (pending.delete(notification)) resolve(clicked && focusChat(window, sender));
    };
    notification.once("click", () => finish(true));
    notification.once("close", () => finish(false));
    notification.once("failed", () => finish(false));
    pending.add(notification);
    try {
      notification.show();
    } catch (error) {
      pending.delete(notification);
      reject(error);
    }
  });
}
