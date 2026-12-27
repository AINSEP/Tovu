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

type Details = ReturnType<typeof disclosures>;
type ExportController = Extract<Transfer, { id: "export" }>["controller"];
type ImportController = Extract<Transfer, { id: "import" }>["controller"];
const safe = (text: string) => redactAdminContext({ text });
const UNAVAILABLE = { status: "unavailable", message: "The transfer list is not ready. Check the Import or Export tab and try again." };
const INVALID_UPDATE = { status: "invalid", message: "Choose a visible warning or an offered expiry, filter or expired notice from site_transfer_context." };
const UPDATED = { status: "updated" };

function transferRow({ details, id, warnings, notices }: { details: Details; id: string; warnings: readonly CredentialWarning[]; notices: readonly string[] }) {
  return {
    id, expanded: details.get(id)?.some(node => node.open) ?? false,
    notices: notices.map(safe),
    files: warningsByFile({ warnings }).map(([path, kinds]) => ({ path: safe(path), kinds: kinds.map(safe) })),
  };
}

function importTransferState({ controller, details }: { controller: ImportController; details: Details }) {
  const { current, imports, listError } = controller;
  if (!current && (!imports || listError)) return UNAVAILABLE;
  const history = listError ? [] : imports ?? [];
  const items = current ? [current, ...history.filter(item => item.importId !== current.importId)] : history;
  return { status: "ok", id: "import", currentImportId: current?.importId ?? null,
    rows: items.map(item => transferRow({ details, id: item.importId, warnings: item.credentialWarnings ?? [], notices: item.warnings ?? [] })) };
}

function newestBackup({ shares }: { shares: ExportController["shares"] }) {
  return shares?.find(share => share.file.endsWith(".tovu.zip"));
}

function exportTransferState({ controller, details }: { controller: ExportController; details: Details }) {
  const { shares, listError, shareExpiry, credentialGate, zipOnly } = controller;
  if (!shares || listError) return UNAVAILABLE;
  const newest = newestBackup({ shares });
  const { choices, expiresInDays, showExpired, acknowledgedId } = shareExpiry;
  return { status: "ok", id: "export", choices: [0, ...choices], expiresInDays: expiresInDays ?? 0, showExpired, zipOnly,
    newestBackupId: newest?.shareId ?? null, expiresAt: newest?.expiresAt ?? null,
    expiryNotice: expiryNoticeStatus({ share: newest, acknowledgedId }),
    rows: visibleShares({ shares, showExpired }).map(share => {
      const gate = credentialGate(share);
      return { ...transferRow({ details, id: share.shareId, warnings: gate?.warnings ?? share.credentialWarnings ?? [], notices: siteShareNotices({ share }) }),
        needsAcknowledgement: gate !== null };
    }) };
}

function transferState({ transfer, root }: { transfer: Transfer; root: Root }) {
  const details = disclosures(root);
  return transfer.id === "import"
    ? importTransferState({ controller: transfer.controller, details })
    : exportTransferState({ controller: transfer.controller, details });
}

/** Open or close every disclosure of one visible transfer row. */
function toggleDisclosure({ root, input }: { root: Root; input: Record<string, unknown> }) {
  const { expanded, transferId } = input;
  if (typeof expanded !== "boolean" || typeof transferId !== "string" || Object.keys(input).length !== 4) return INVALID_UPDATE;
  const nodes = disclosures(root).get(transferId);
  if (!nodes) return INVALID_UPDATE;
  for (const node of nodes) node.open = expanded;
  return UPDATED;
}

const EXPORT_UPDATE_KEYS = ["id", "expectedRevision", "showExpired", "expiresInDays", "dismissExpiredId"];

function isExportUpdateShape({ input }: { input: Record<string, unknown> }): boolean {
  const keys = Object.keys(input);
  return keys.length > 2 && keys.every(key => EXPORT_UPDATE_KEYS.includes(key));
}

/** Only the newest backup's expired notice can be dismissed, and only while it shows. */
function isDismissable({ dismissExpiredId, controller }: { dismissExpiredId: unknown; controller: ExportController }): boolean {
  const newest = newestBackup({ shares: controller.shares });
  return dismissExpiredId === newest?.shareId &&
    expiryNoticeStatus({ share: newest, acknowledgedId: controller.shareExpiry.acknowledgedId }) === "expired";
}

/** The offered expiry for `expiresInDays` (0 is "never"), or `undefined` when it is not one. */
function offeredExpiry<D extends number>({ expiresInDays, choices }: { expiresInDays: unknown; choices: readonly D[] }): D | null | undefined {
  return expiresInDays === 0 ? null : choices.find(day => day === expiresInDays);
}

function updateExport({ controller, input }: { controller: ExportController; input: Record<string, unknown> }) {
  const { showExpired, expiresInDays, dismissExpiredId } = input;
  if (dismissExpiredId !== undefined && !isDismissable({ dismissExpiredId, controller })) return INVALID_UPDATE;
  if (showExpired !== undefined && typeof showExpired !== "boolean") return INVALID_UPDATE;
  const days = offeredExpiry({ expiresInDays, choices: controller.shareExpiry.choices });
  if (expiresInDays !== undefined && days === undefined) return INVALID_UPDATE;
  const actions = controller.shareExpiry.useShareExpiry();
  if (days !== undefined) actions.change({ expiresInDays: days });
  applyNoticeUpdate({ actions, showExpired, dismiss: dismissExpiredId !== undefined });
  return UPDATED;
}

function applyNoticeUpdate({ actions, showExpired, dismiss }: {
  actions: ReturnType<ExportController["shareExpiry"]["useShareExpiry"]>; showExpired: boolean | undefined; dismiss: boolean;
}): void {
  if (showExpired !== undefined) actions.setShowExpired({ showExpired });
  if (dismiss) actions.acknowledge();
}

function updateTransfer({ transfer, root, input }: { transfer: Transfer; root: Root; input: Record<string, unknown> }) {
  if (input.expanded !== undefined || input.transferId !== undefined) return toggleDisclosure({ root, input });
  if (transfer.id !== "export" || !isExportUpdateShape({ input })) return INVALID_UPDATE;
  return updateExport({ controller: transfer.controller, input });
}

/** Bind only the mounted tab's disclosures and expiry actions. No delivery or credential actions. */
export function useLiveTransfer(transfer: Transfer, _optional = {}): Root {
  const root = useRef<HTMLElement>(null);
  useAdminPanelCommands({ kind: "transfer", read: () => transferState({ transfer, root }),
    update: input => updateTransfer({ transfer, root, input }) });
  return root;
}
