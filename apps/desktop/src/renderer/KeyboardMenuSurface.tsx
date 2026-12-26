import type { KeyboardEventHandler, ReactNode, RefObject } from 'react';

interface KeyboardMenuSurfaceProps {
  className: string;
  label: string;
  keyboard: {
    menuRef: RefObject<HTMLDivElement | null>;
    onMenuKeyDown: KeyboardEventHandler<HTMLDivElement>;
  };
  children: ReactNode;
}

/** Keeps arrow-key focus within the current menu without dispatching an action. */
export function KeyboardMenuSurface({ className, label, keyboard, children }: KeyboardMenuSurfaceProps) {
  return <div className={className} role="menu" aria-label={label} ref={keyboard.menuRef} onKeyDown={keyboard.onMenuKeyDown}>
    {children}
  </div>;
}
