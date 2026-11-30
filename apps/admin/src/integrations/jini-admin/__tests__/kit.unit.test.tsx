import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Button, Dialog, KitProvider, Menu } from '@jini-ai/ui-kit/react';
import { tovuAgentAttrs, tovuKit } from '../kit';
import { createDomPageDriver } from '@jini-ai/agentic/dom';

describe('Tovu kit classes', () => {
  it('keeps menu portals in the active page root while chat send remains outside', async () => {
    const root = document.createElement('main');
    root.setAttribute('data-agent-page', 'fixture-page');
    document.body.append(root);
    const select = vi.fn();
    const send = document.createElement('button');
    const sent = vi.fn();
    send.setAttribute('data-agent-element', 'fixture-chat-send');
    send.addEventListener('click', sent);
    document.body.append(send);
    try {
      render(createElement(KitProvider, { kit: tovuKit, agent: tovuAgentAttrs, overlayContainer: root, children:
        createElement(Menu, { agentHandle: 'fixture-menu', label: 'Fixture actions', items: [
          { id: 'choose', label: 'Choose fixture', onPress: select },
        ] }) }), { container: root });
      const driver = createDomPageDriver({ root, pages: {} });
      await act(async () => { await driver.click({ handle: 'fixture-menu' }); });
      const option = screen.getByRole('menuitem', { name: 'Choose fixture' });
      expect(root).toContainElement(option);
      const handle = option.getAttribute('data-agent-element')!;
      expect((await driver.findElements({}, { query: handle }))[0]).toMatchObject({ handle, page: 'fixture-page' });
      await act(async () => { await driver.click({ handle }); });
      expect(select).toHaveBeenCalledOnce();
      await expect(driver.click({ handle: 'fixture-chat-send' })).rejects.toThrow(/no element/);
      expect(sent).not.toHaveBeenCalled();
    } finally { root.remove(); send.remove(); }
  });

  // The bridge no longer maps variants onto Tovu `btn-*` classes: Jini emits prefixed
  // `jini-btn-*` classes and jini-media.css styles them (owner decision 2026-10-03).
  it.each([
    [undefined, 'primary'], ['primary', 'primary'], ['secondary', 'secondary'],
    ['danger', 'danger'], ['warning', 'warning'], ['ghost', 'ghost'],
  ] as const)('emits the native jini class for variant %s and keeps the caller class', (variant, expected) => {
    render(createElement(KitProvider, { kit: tovuKit, children:
      createElement(Button, { variant, className: 'caller-class', children: 'Action' }) }));
    const button = screen.getByRole('button', { name: 'Action' });
    expect(button).toHaveClass('jini-btn', `jini-btn-${expected}`, 'caller-class');
    expect(button).toHaveAttribute('data-jini-variant', expected);
    expect(button.className).not.toMatch(/(^|\s)btn-/);
  });

  it('gives a danger menu action, such as media Trash, the jini danger class', () => {
    render(createElement(KitProvider, { kit: tovuKit, children:
      createElement(Menu, { label: 'Asset actions', items: [
        { id: 'edit', label: 'Edit metadata', onPress() {} },
        { id: 'trash', label: 'Trash', attrs: { 'data-jini-variant': 'danger' }, onPress() {} },
      ] }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Asset actions' }));
    expect(screen.getByRole('menuitem', { name: 'Trash' })).toHaveClass('jini-row-menu-item', 'jini-btn-danger');
    expect(screen.getByRole('menuitem', { name: 'Edit metadata' })).not.toHaveClass('jini-btn-danger');
  });

  it('loads the host presentation for jini classes from the admin entry point', () => {
    const entry = readFileSync(path.resolve('src/main.tsx'), 'utf8');
    expect(entry).toMatch(/^import "\.\/integrations\/jini-admin\/jini-media\.css";$/m);
  });

  it('keeps closed dialogs hidden through the host CSS and open dialogs visible', () => {
    const style = document.createElement('style');
    // Real host styles reproduce the cascade that made the closed lightbox visible.
    const hostCss = readFileSync(path.resolve('src/styles.css'), 'utf8');
    // jsdom cannot parse some unrelated modern rules in the full stylesheet.
    // Use the actual container rule responsible for the browser regression.
    style.textContent = hostCss.match(/\.settings-dialog, \.jini-settings-dialog \{[^}]*\}/)![0] +
      readFileSync(path.resolve('src/integrations/jini-admin/jini-media.css'), 'utf8');
    document.head.append(style);
    try {
      const view = (open: boolean) => createElement(KitProvider, { kit: tovuKit, children:
        createElement(Dialog, { open, title: 'Media preview', onClose() {}, className: 'caller-class' }) });
      const { rerender } = render(view(false));
      const dialog = document.querySelector('dialog')!;
      expect(dialog).toHaveClass('jini-dialog', 'caller-class');
      expect(dialog).not.toHaveClass('settings-dialog');
      expect(getComputedStyle(dialog).display).toBe('none');
      rerender(view(true));
      expect(dialog).toHaveAttribute('open');
      expect(getComputedStyle(dialog).display).not.toBe('none');
      rerender(view(false));
      expect(getComputedStyle(dialog).display).toBe('none');
      const native = document.createElement('div'); native.className = 'settings-dialog';
      document.body.append(native);
      expect(getComputedStyle(native).display).toBe('flex');
      native.remove();
    } finally { style.remove(); }
  });
});

it.each([
  ["select", "field"],
  ["button", "button"],
] as const)("publishes a %s control to the page driver as %s", async (role, expectedRole) => {
  const attrs = tovuAgentAttrs({ handle: "schedule-control" }, { role, label: "Schedule interval" });
  const { container } = render(role === "select"
    ? <select aria-label="Schedule interval" {...attrs}><option>Weekly</option></select>
    : <button type="button" {...attrs}>Schedule interval</button>);
  const driver = createDomPageDriver({ root: container, pages: {} });

  expect(await driver.findElements({}, { query: "schedule-control" })).toEqual([
    expect.objectContaining({ handle: "schedule-control", role: expectedRole, label: "Schedule interval" }),
  ]);
});

it('keeps the handle when no agent metadata options are supplied', () => {
  const attrs = tovuAgentAttrs({ handle: 'plain-control' });
  const { container } = render(<button type="button" {...attrs}>Plain action</button>);
  expect(screen.getByRole('button', { name: 'Plain action' }).getAttribute('data-agent-element')).toBe('plain-control');
  expect(container.querySelector('[data-agent-element="plain-control"]')).toBe(screen.getByRole('button', { name: 'Plain action' }));
});
