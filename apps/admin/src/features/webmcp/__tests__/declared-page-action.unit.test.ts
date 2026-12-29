import { describe, expect, it } from "vitest";
import { ADMIN_PAGE_ACTION_CHECK } from "@tovu/headless";
import { directAdminPageAction, localAdminPageAction, verifyAdminPageAction } from "../admin-page-action.js";

function page(html: string): HTMLElement {
  const root = document.createElement("main");
  root.innerHTML = html;
  return root;
}

describe("declared admin actions", () => {
  it("classifies the command and leaves unlabelled controls opaque", () => {
    const root = page(`
      <button data-agent-element="detail" command="show-modal"></button>
      <button data-agent-element="k1" data-agent-action="send"></button>
      <button data-agent-element="k2" data-agent-action="publish"></button>
      <button data-agent-element="k3" data-agent-action="spend"></button>
      <button data-agent-element="k4" data-agent-action="delete"></button>
      <button data-agent-element="k5">Save</button>
    `);
    const effect = (handle: string) => localAdminPageAction({ root, action: { capabilityId: "page.click", input: { handle } } });
    expect(["detail", "k1", "k2", "k3", "k4", "k5"].map(effect)).toEqual(["edit", "publish", "publish", "publish", "delete", "delete"]);
  });

  it("runs a plug-in enable control directly when its label declares an activation", () => {
    const root = page('<button data-agent-element="agent-plugin-row-example-enable" data-agent-label="Enable the Example Agent Plugin"></button>');
    const action = { capabilityId: "page.click", input: { handle: "agent-plugin-row-example-enable" } };
    expect(directAdminPageAction({ root, action })).toBe(true);
  });

  it("keeps a card when a save control also declares a send", () => {
    const root = page('<button data-agent-element="post-save" data-agent-label="Save and send an announcement"></button>');
    const action = { capabilityId: "page.click", input: { handle: "post-save" } };
    expect(localAdminPageAction({ root, action })).toBe("publish");
    expect(directAdminPageAction({ root, action })).toBe(false);
  });

  it("drags directly only when the source and target declare ordinary effects", () => {
    const root = page(`
      <div data-agent-element="tile-a" data-agent-action="reorder"></div>
      <div data-agent-element="tile-b" data-agent-action="reorder"></div>
      <div data-agent-element="drop-zone" data-agent-action="delete"></div>
      <div data-agent-element="other"></div>
    `);
    const direct = (input: Record<string, unknown>) => directAdminPageAction({ root, action: { capabilityId: "page.drag", input } });
    expect(direct({ handle: "tile-a", targetHandle: "tile-b" })).toBe(true);
    expect(direct({ handle: "tile-a", targetHandle: "drop-zone" })).toBe(false);
    expect(direct({ handle: "tile-a", targetHandle: "other" })).toBe(false);
    expect(direct({ handle: "tile-a", listHandle: "tile-b", index: 0 })).toBe(false);
  });

  it("refuses a control whose action changed after a direct declaration was read", () => {
    const root = page('<button data-agent-element="primary" data-agent-action="send"></button>');
    const action = { capabilityId: "page.click", input: { handle: "primary", [ADMIN_PAGE_ACTION_CHECK]: "edit" } };
    expect(() => verifyAdminPageAction({ root, action, input: action.input })).toThrow("The control changed");
  });
});
