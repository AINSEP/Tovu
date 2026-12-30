import { useEffect, useState, type ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { EditFieldsDialog } from "@jini-ai/admin/screens/collections/EditFieldsDialog";
import { createFakeEditFieldsDialogPort } from "@jini-ai/admin/screens/collections/hooks/edit-fields-dialog-dependencies.hooks";
import { useEditFieldsDialog } from "@jini-ai/admin/screens/collections/hooks/use-edit-fields-dialog.hooks";
import { createMemorySeoApi } from "@jini-ai/admin/seo/adapters/memory";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { MediaPickerDialog } from "@/components/MediaPickerDialog/media-picker-host";
import { collectionsHostKit } from "@/features/collections/collections-host-ports";
import { adminKit } from "@/integrations/jini-kits";
import { AdminModulesProvider } from "@/integrations/jini-admin/AdminModulesProvider";
import { ModulePanel } from "@/integrations/jini-admin/ModulePanel";
import { createHostAdminScope } from "@/integrations/jini-admin/modules.hooks";
import { mediaApi } from "@/integrations/jini-admin/media-ports";
import { act, screen, within } from "./render-with-jini-kits";
import type { EngineListFixture } from "./list-control-names";
import { RowControlModule } from "./row-control-module-fixtures";

const ids = ["north", "south"];
const stamp = "2026-02-03T10:00:00.000Z";
const t = (key: string) => key;

function CollectionFieldsFixture() {
  return <EditFieldsDialog contentType={{
    key: "recipe", workspaceId: "fixture", label: "Recipe", status: "active", version: 1,
    fields: ids.map(id => ({ name: `ingredient_${id}`, kind: "text", required: true, queryable: false })),
  }} onSaved={vi.fn()} onCancel={vi.fn()} t={({ key }) => key}
    useEditFieldsDialogHook={props => useEditFieldsDialog({ props, kit: collectionsHostKit, port: createFakeEditFieldsDialogPort() })} />;
}

async function openFormAttributes() {
  const field = await screen.findByRole("textbox", { name: "Field 1 id" });
  const row = field.closest("tr");
  if (!row) throw new Error("The form field must render in a table row");
  await userEvent.click(within(row).getByRole("button", { name: /^Settings for field/ }));
  await screen.findByRole("dialog");
}

function ChatListFixture() {
  const ConversationList = adminKit.chat.ConversationList;
  return <ConversationList conversations={ids.map(id => ({ id, title: "Draft", updatedAt: 1 }))}
    activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onTogglePin={vi.fn()} selectable />;
}

async function openConversations() {
  await userEvent.click(await screen.findByTestId("conversation-trigger"));
  await screen.findByTestId("conversation-list");
}

const media = ids.map(id => ({
  id, workspaceId: "fixture", slug: id, title: "Gallery image", alt: "", caption: "", credit: "", sha256: id,
  status: "active", contentType: "image/png", createdAt: stamp, updatedAt: stamp, version: 1,
  width: null, height: null, cssClass: null, htmlAttributes: null, publicUrl: `/media/${id}`,
} satisfies AdminMedia));

function LegacyMediaPickerFixture() {
  return <MediaPickerDialog onSelect={vi.fn()} onCancel={vi.fn()} useAdminLocaleHook={() => "en"} useDialog={() => ({
    items: media, error: null, select: vi.fn(), mediaOriginalUrl: ({ id }) => `/media/${id}`, locale: "en", t,
  })} />;
}

function DetailScope({ children, permissions, ports }: {
  children: ReactNode; permissions: string[]; ports?: Parameters<typeof createHostAdminScope>[1];
}) {
  const useAdminLocaleHook = () => "en";
  const [runtime] = useState(() => createHostAdminScope({ permissions, useAdminLocaleHook }, ports));
  useEffect(() => () => { runtime.admin.dispose(); runtime.overlays.dispose(); }, [runtime]);
  return <AdminModulesProvider permissions={permissions} useAdminLocaleHook={useAdminLocaleHook} useAdminModulesHook={() => runtime}>
    {children}
  </AdminModulesProvider>;
}

function mediaPickerView() {
  vi.spyOn(mediaApi, "list").mockResolvedValue(media);
  return <DetailScope permissions={["media.read"]}><MediaPickerDialog onSelect={vi.fn()} onCancel={vi.fn()} useAdminLocaleHook={() => "en"} /></DetailScope>;
}

function SitemapFixture() {
  const [seoApi] = useState(() => createMemorySeoApi({
    sitemapText: `<urlset>${ids.map(id => `<url><loc>https://example.test/${id}</loc></url>`).join("")}</urlset>`,
  }));
  return <DetailScope permissions={["admin.seo.manage"]} ports={{ seoPorts: { seoApi } }}>
    <ModulePanel moduleId="seo" pageId="settings" route={{ view: null, params: {}, query: new URLSearchParams("tab=sitemap") }} />
  </DetailScope>;
}

async function openSitemap() {
  await userEvent.click(await screen.findByRole("button", { name: "View sitemap" }));
  await act(async () => { await vi.dynamicImportSettled(); });
  await screen.findByRole("link", { name: "https://example.test/north" });
}

export const detailListFixtures: EngineListFixture[] = [
  { name: "Content type fields", source: "@jini-ai/admin/dist/screens/collections/ContentTypeFieldsSection.js:25",
    scope: "dialog", rowSelector: ".jini-collections-field-row", ready: () => screen.findByRole("dialog"), view: () => <CollectionFieldsFixture /> },
  { name: "Form field HTML attributes", source: "@jini-ai/admin/dist/forms/react/components/FieldAttributesStyling.js:17",
    scope: "dialog", rowSelector: ".field-attrs-rows fieldset", ready: openFormAttributes,
    view: () => <RowControlModule moduleId="forms" pageId="editor" params={{ formId: "north" }} /> },
  { name: "Assistant conversations", source: "@jini-ai/chat/dist/react/components/ConversationList.js:52,57,78,91",
    rowSelector: ".jini-conv-item", ready: openConversations, view: () => <ChatListFixture /> },
  { name: "Editor media picker", source: "@jini-ai/admin/dist/media/react/components/MediaCard.js:42",
    scope: "dialog", rowSelector: '[data-jini-part="media.grid"] .jini-media-card', ready: () => screen.findAllByRole("heading", { name: "Gallery image" }),
    view: mediaPickerView },
  { name: "Standalone media picker", source: "@jini-ai/cms/dist/react/media/MediaPickerDialog/MediaPickerDialog.js:15",
    scope: "dialog", rowSelector: ".media-picker-item", ready: () => screen.findByRole("dialog"), view: () => <LegacyMediaPickerFixture /> },
  { name: "Sitemap URLs", source: "@jini-ai/admin/dist/seo/react/components/SitemapModal.js:40",
    scope: "dialog", rowSelector: "tbody tr", ready: openSitemap, view: () => <SitemapFixture /> },
];
