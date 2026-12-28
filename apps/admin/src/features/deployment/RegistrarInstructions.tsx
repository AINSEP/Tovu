import { isNonArrayRecord } from "@jini-ai/core/records";
import { t } from "./deployment-host-i18n";

type RegistrarRecord = { type: string; name: string; value: string; where: string; action?: string };

function recordOf(value: unknown): Record<string, unknown> | undefined {
  const candidate = { value };
  return isNonArrayRecord(candidate) ? candidate.value : undefined;
}

function recordRow(input: unknown): input is RegistrarRecord {
  const value = recordOf(input);
  return value !== undefined && typeof value.type === "string" && typeof value.name === "string" &&
    typeof value.value === "string" && typeof value.where === "string";
}

function delegation(input: unknown) {
  const value = recordOf(input);
  if (typeof value?.domain !== "string" || !Array.isArray(value.nameservers)) return;
  const nameservers = value.nameservers.filter((name): name is string => typeof name === "string");
  if (nameservers.length) return { domain: value.domain, nameservers };
}

function attachment(input: unknown) {
  const value = recordOf(input);
  if (typeof value?.hostname !== "string" || typeof value.projectName !== "string") return;
  return { hostname: value.hostname, projectName: value.projectName };
}

function domainInstructions(preview: unknown) {
  const inspection = recordOf(recordOf(preview)?.providerInspection);
  const domains = recordOf(inspection?.domains);
  if (!domains) return;
  const instructions = recordOf(domains.registrarInstructions) ?? {};
  return {
    delegation: delegation(instructions.delegation),
    attachFirst: attachment(instructions.attachFirst),
    records: Array.isArray(instructions.records) ? instructions.records.filter(recordRow) : [],
    managedRecords: Array.isArray(instructions.managedRecords) ? instructions.managedRecords.filter(recordRow) : [],
    inspectionIncomplete: domains.inventoryStatus === "unknown" && typeof domains.message === "string" && domains.message.length > 0,
  };
}

function RecordList({ records, locale }: { records: RegistrarRecord[]; locale: string }) {
  return records.length ? (
    <>
      <p>{t({ locale, key: "Open DNS Records where your domain’s DNS is hosted. If your registrar hosts DNS, open that section in your registrar account." })}</p>
      <ul>{records.map(({ type, name, value, where }, index) => (
        <li key={`${type}:${name}:${index}`}>
          {where === "website-host" ? t({ locale, key: "At your website host, serve this exact response" }) + " " : null}
          <code>{type} {name} → {value}</code>
        </li>
      ))}</ul>
    </>
  ) : null;
}

function ManagedRecords({ records, locale }: { records: RegistrarRecord[]; locale: string }) {
  return records.length ? <>
    <p>{t({ locale, key: "Review these planned changes in your hosting provider’s DNS Records section, then ask the assistant to start the custom-domain publish for your approval." })}</p>
    <ul>{records.map(({ action, type, name, value }) => (
      <li key={`${action}:${type}:${name}:${value}`}>
        {t({ locale, key: action === "remove" ? "Remove record" : "Add record" })} <code>{type} {name} → {value}</code>
      </li>
    ))}</ul>
  </> : null;
}

function noChanges({ change, records, managedRecords }: { change: unknown; records: RegistrarRecord[]; managedRecords: RegistrarRecord[] }) {
  return !change && records.length === 0 && managedRecords.length === 0;
}

export function RegistrarInstructions({ preview, locale }: { preview: unknown; locale: string }) {
  const instructions = domainInstructions(preview);
  if (!instructions) return null;
  const { delegation: change, attachFirst, records, managedRecords, inspectionIncomplete } = instructions;
  if (noChanges({ change, records, managedRecords })) {
    return inspectionIncomplete ? (
      <p className="notice warning" role="status">
        {t({ locale, key: "Could not inspect the custom domain. Check your domain setup and read permissions, then run Preview again." })}
      </p>
    ) : null;
  }
  return (
    <section className="notice warning" aria-label={t({ locale, key: "Custom domain setup" })} role="status">
      {change && <>
        <p>{t({ locale, key: "At your registrar, open Nameservers for {domain} and replace the current nameservers with these values." }).replace("{domain}", () => change.domain)}</p>
        <ul>{change.nameservers.map(name => <li key={name}><code>{name}</code></li>)}</ul>
      </>}
      {attachFirst && <p>{t({ locale, key: "In your hosting dashboard, attach {hostname} to {project} before changing DNS." })
        .replace("{hostname}", () => attachFirst.hostname).replace("{project}", () => attachFirst.projectName)}</p>}
      <RecordList records={records} locale={locale} />
      <ManagedRecords records={managedRecords} locale={locale} />
      {change || records.length > 0 ? <p>{t({ locale, key: "Save the changes, wait for DNS to update, then run Preview again." })}</p> : null}
    </section>
  );
}
