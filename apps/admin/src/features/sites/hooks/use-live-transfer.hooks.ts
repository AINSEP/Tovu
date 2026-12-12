import { useAdminPanelCommands } from "@/lib/admin-detail-panel.hooks";
import { useRef, type RefObject } from "react";
import type { CredentialWarning } from "@jini-ai/devops/backup/site/credential-warnings";
import { redactAdminContext } from "@/lib/admin-context-redaction";
import { warningsByFile } from "../CredentialWarnings";
import { expiryNoticeStatus, visibleShares } from "../site-transfer-rules";
import { siteShareNotices } from "./site-transfer-dependencies.hooks";
import type { SiteExportController, SiteImportController } from "./use-site-transfer.hooks";

type Transfer = { id: "export"; controller: SiteExportController } | { id: "import"; controller: SiteImportController };
type Root = RefObject<HTMLElement | null>;

function disclosures(root: Root) {
  const byId = new Map<string, HTMLDetailsElement[]>();
  for (const node of root.current?.querySelectorAll<HTMLDetailsElement>("details[data-transfer-id]") ?? []) {
    const id = node.dataset.transferId;
    if (!id) continue;
    const group = byId.get(id) ?? [];
    group.push(node);
    byId.set(id, group);
  }
  return byId;
}

function transferState({ transfer, root }: { transfer: Transfer; root: Root }) {
  const details = disclosures(root);
  const safe = (text: string) => redactAdminContext({ text });
  const row = (id: string, warnings: readonly CredentialWarning[], notices: readonly string[]) => ({
    id, expanded: details.get(id)?.some(node => node.open) ?? false,
    notices: notices.map(safe),
    files: warningsByFile({ warnings }).map(([path, kinds]) => ({ path: safe(path), kinds: kinds.map(safe) })),
  });
  const unavailable = { status: "unavailable", message: "The transfer list is not ready. Check the Import or Export tab and try again." };
  if (transfer.id === "import") {
    const { current, imports, listError } = transfer.controller;
    if (!current && (!imports || listError)) return unavailable;
    const history = listError ? [] : imports ?? [];
    const items = current ? [current, ...history.filter(item => item.importId !== current.importId)] : history;
    return { status: "ok", id: transfer.id, currentImportId: current?.importId ?? null,
      rows: items.map(item => row(item.importId, item.credentialWarnings ?? [], item.warnings ?? [])) };
  }
  const { shares, listError, shareExpiry, credentialGate, zipOnly } = transfer.controller;
  if (!shares || listError) return unavailable;
  const newest = shares.find(share => share.file.endsWith(".tovu.zip"));
  const { choices, expiresInDays, showExpired, acknowledgedId } = shareExpiry;
  return { status: "ok", id: transfer.id, choices: [0, ...choices], expiresInDays: expiresInDays ?? 0, showExpired, zipOnly,
    newestBackupId: newest?.shareId ?? null, expiresAt: newest?.expiresAt ?? null,
    expiryNotice: expiryNoticeStatus({ share: newest, acknowledgedId }),
    rows: visibleShares({ shares, showExpired }).map(share => {
      const gate = credentialGate(share);
      return { ...row(share.shareId, gate?.warnings ?? share.credentialWarnings ?? [], siteShareNotices({ share })),
        needsAcknowledgement: gate !== null };
    }) };
}

function updateTransfer({ transfer, root, input }: { transfer: Transfer; root: Root; input: Record<string, unknown> }) {
  const { expanded, transferId, showExpired, expiresInDays, dismissExpiredId } = input;
  const invalid = { status: "invalid", message: "Choose a visible warning or an offered expiry, filter or expired notice from site_transfer_context." };
  const updated = { status: "updated" };
  if (expanded !== undefined || transferId !== undefined) {
    if (typeof expanded !== "boolean" || typeof transferId !== "string" || Object.keys(input).length !== 4) return invalid;
    const nodes = disclosures(root).get(transferId);
    if (!nodes) return invalid;
    for (const node of nodes) node.open = expanded;
    return updated;
  }
  if (transfer.id !== "export" || Object.keys(input).length <= 2 ||
    Object.keys(input).some(key => !["id", "expectedRevision", "showExpired", "expiresInDays", "dismissExpiredId"].includes(key))) return invalid;
  const { shares, shareExpiry } = transfer.controller;
  const newest = shares?.find(share => share.file.endsWith(".tovu.zip"));
  if (dismissExpiredId !== undefined && (dismissExpiredId !== newest?.shareId ||
    expiryNoticeStatus({ share: newest, acknowledgedId: shareExpiry.acknowledgedId }) !== "expired")) return invalid;
  if (showExpired !== undefined && typeof showExpired !== "boolean") return invalid;
  const days = expiresInDays === 0 ? null : shareExpiry.choices.find(day => day === expiresInDays);
  if (expiresInDays !== undefined && days === undefined) return invalid;
  const actions = shareExpiry.useShareExpiry();
  if (days !== undefined) actions.change({ expiresInDays: days });
  if (showExpired !== undefined) actions.setShowExpired({ showExpired });
  if (dismissExpiredId !== undefined) actions.acknowledge();
  return updated;
}

/** Bind only the mounted tab's disclosures and expiry actions. No delivery or credential actions. */
export function useLiveTransfer(transfer: Transfer, _optional = {}): Root {
  const root = useRef<HTMLElement>(null);
  useAdminPanelCommands({ kind: "transfer", read: () => transferState({ transfer, root }),
    update: input => updateTransfer({ transfer, root, input }) });
  return root;
}
