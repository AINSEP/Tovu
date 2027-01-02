import { describe, expect, it } from "vitest";
import { t } from "../sites-i18n";
import { SITE_TRANSFER_DICT } from "../site-transfer-i18n";

// Author Checklist / F4.1: literal language expectations; no expected values derived from t.
describe("Sites assembled dictionary", () => {
  it("labels ascending site-name sorting in the operator's language", () => {
    expect(t({ locale: "de", key: "A-Z" })).toBe("Name (A–Z)");
    expect(t({ locale: "ja", key: "A-Z" })).toBe("名前順 (A–Z)");
    expect(t({ locale: "ar", key: "A-Z" })).toBe("الاسم (A–Z)");
    expect(t({ locale: "en", key: "A-Z" })).toBe("A-Z");
  });

  it("retains base copy and merges detail and token copy into the same locale", () => {
    // Mutation: omit a locale overlay; the relevant lookup falls back to English.
    expect(t({ locale: "de", key: "Make default" })).toBe("Als Standard festlegen");
    expect(t({ locale: "de", key: "Folder name" })).toBe("Ordnername");
    expect(t({ locale: "de", key: "Create site" })).toBe("Website erstellen");
    expect(t({ locale: "de", key: "Create a token" })).toBe("Token erstellen");
    expect(t({ locale: "fr", key: "Create a token" })).toBe("Créer un jeton");
  });

  it("inherits shared copy and keeps unknown locale/key text readable", () => {
    // Mutation: return an empty string on a dictionary miss instead of delegating fallback.
    expect(t({ locale: "de", key: "Cancel" })).toBe("Abbrechen");
    expect(t({ locale: "en", key: "Folder name" })).toBe("Folder name");
    expect(t({ locale: "xx", key: "New site" })).toBe("New site");
    expect(t({ locale: "de", key: "plugin supplied phrase" })).toBe("plugin supplied phrase");
  });

  it("localizes the inline Supabase hint without sending readers to a removed section", () => {
    expect(t({ locale: "en", key: "Hosted · not for site content yet." })).toBe("Hosted · not for site content yet.");
    expect(t({ locale: "de", key: "Hosted · not for site content yet." })).toBe("Gehostet · noch nicht für Website-Inhalte.");
    expect(t({ locale: "fr", key: "Hosted · not for site content yet." })).toBe("Hébergé · pas encore pour le contenu du site.");
    expect(t({ locale: "zh-CN", key: "Hosted · not for site content yet." })).toBe("托管 · 暂不用于网站内容。");
  });
});

it("localizes process actions and destructive confirmation, with a readable unknown-locale fallback", () => {
  expect(t({ locale: "de", key: "Move this site to Trash? You can restore it later." })).toBe("Diese Website in den Papierkorb verschieben? Sie können sie später wiederherstellen.");
  expect(t({ locale: "fr", key: "Switch now? Unsaved changes will be lost." })).toBe("Basculer maintenant ? Les modifications non enregistrées seront perdues.");
  expect(t({ locale: "ja", key: "Make default" })).toBe("既定に設定");
  expect(t({ locale: "zh-CN", key: "Delete permanently" })).toBe("永久删除");
  expect(t({ locale: "xx", key: "Starting…" })).toBe("Starting…");
});

it("localizes the card polish copy: pill, meta, overflow menu and confirm dialog chrome", () => {
  // Mutation: drop the SITE_CARD_DICT merge loop; every lookup below falls back to English.
  expect(t({ locale: "de", key: "Running on :{port}" })).toBe("Läuft auf :{port}");
  expect(t({ locale: "fr", key: "More actions for {name}" })).toBe("Plus d'actions pour {name}");
  expect(t({ locale: "ja", key: "Delete…" })).toBe("削除…");
  expect(t({ locale: "zh-TW", key: "Move site to Trash?" })).toBe("將網站移至垃圾桶？");
  expect(t({ locale: "ar", key: "In Trash" })).toBe("في سلة المهملات");
  expect(t({ locale: "xx", key: "Open {name} in a new tab" })).toBe("Open {name} in a new tab");
});

it("localizes settings, safety defaults and external-running status using the Sites owner", () => {
  expect(t({ locale: "de", key: "Sites settings" })).toBe("Website-Einstellungen");
  expect(t({ locale: "fr", key: "Database location" })).toBe("Emplacement des bases");
  expect(t({ locale: "ja", key: "Running in {app} (port {port})" })).toBe("{app} で実行中（ポート {port}）");
  expect(t({ locale: "zh-CN", key: "{provider} syncs this folder. New databases use app-data for safety." })).toBe("{provider} 同步此文件夹。新数据库使用应用数据以保证安全。");
});

it("localizes the Export Site and Import Site tabs in every Sites locale", () => {
  // Mutation: drop the SITE_TRANSFER_DICT merge loop; every lookup below falls back to English.
  expect(t({ locale: "de", key: "Export Site" })).toBe("Website exportieren");
  expect(t({ locale: "fr", key: "Import as a new site" })).toBe("Importer comme nouveau site");
  expect(t({ locale: "ja", key: "Choose a password for {name}" })).toBe("{name} のパスワードを設定");
  expect(t({ locale: "ar", key: "Copy link" })).toBe("نسخ الرابط");
  expect(t({ locale: "zh-TW", key: "Past imports" })).toBe("過去的匯入");
  // Words the screen already owned keep their existing translation.
  expect(t({ locale: "de", key: "New site" })).toBe("Neue Website");
});

// The serving card's Stop (2026-11-09): every translated locale must own all four new strings.
it.each(["ar","bn","de","es","fa","fr","hi","hu","id","it","ja","ko","pl","pt-BR","ru","th","tr","uk","ur","zh-CN","zh-TW"])("localizes the serving card's Stop in %s", locale => {
  for (const key of ["Stop this site?",
    "Stop {name} and move this address to {target}? {target} restarts here, and anything running on either site stops.",
    "No other site is running, so there is nothing to switch to. Start another site first.",
    "A chat is running on this site. Stopping it will interrupt that chat."]) {
    expect(t({ locale, key })).not.toBe(key);
    if (key.includes("{target}")) expect(t({ locale, key })).toMatch(/\{name\}[\s\S]*\{target\}|\{target\}[\s\S]*\{name\}/);
  }
});

it("carries every Export/Import key in all 21 locales", async () => {
  const { SITE_TRANSFER_DICT } = await import("../site-transfer-i18n");
  const locales = Object.keys(SITE_TRANSFER_DICT);
  expect(locales).toHaveLength(21);
  const keys = Object.keys(SITE_TRANSFER_DICT.de!).sort();
  for (const locale of locales) expect(Object.keys(SITE_TRANSFER_DICT[locale]!).sort()).toEqual(keys);
});

it("shows the update review in every language and keeps English as the source", () => {
  expect(t({ locale: "es", key: "Update my copy" })).toBe("Actualizar mi copia");
  expect(t({ locale: "de", key: "Update my copy" })).toBe("Meine Kopie aktualisieren");
  expect(t({ locale: "en", key: "Update my copy" })).toBe("Update my copy");
});

// English uses the key itself; every translated locale must own the new branded label.
it.each(Object.keys(SITE_TRANSFER_DICT))("renames the Tovu export action in locale %s", locale => {
  const dictionary = SITE_TRANSFER_DICT[locale]!;
  expect(dictionary).toHaveProperty("Export Tovu site");
  expect(dictionary).not.toHaveProperty("Export this site");
  const label = dictionary["Export Tovu site"]!;
  expect(label).toMatch(/Tovu/);
  expect(label).not.toBe("Export Tovu site");
  // Check the assembled dictionary too, so forgetting its merge cannot fall back to English.
  expect(t({ locale, key: "Export Tovu site" })).toMatch(/Tovu/);
  expect(t({ locale, key: "Export Tovu site" })).not.toBe("Export Tovu site");
});


it.each(Object.keys(SITE_TRANSFER_DICT))("localizes every picker label in %s", locale => {
  for (const key of ["Choose sites to export", "Sites to export", "Select all", "Loading sites…", "Couldn't load sites to export.", "No sites available to export."]) {
    expect(SITE_TRANSFER_DICT[locale]).toHaveProperty(key);
    expect(t({ locale, key })).not.toBe(key);
  }
});

// The Import tab's 2026-11-10 copy: a live website makes a new site, and files come first.
it.each(Object.keys(SITE_TRANSFER_DICT))("localizes the new-site live import copy in %s", locale => {
  for (const key of ["Choose file…", "From a .tovu.zip or share link", "Imports into this new site.",
    "The new site opens with the request written. Press Send there to start.",
    "This host can't make new sites, so it can't import a live website here.",
    "{name} was made but didn't start. Start it from All sites, then import there.",
    "Couldn't make the new site.",
    "Makes a new site, and the assistant copies a public website's pages into it. You read its request first, then press Send."]) {
    expect(SITE_TRANSFER_DICT[locale]).toHaveProperty(key);
    expect(t({ locale, key })).not.toBe(key);
    if (key.includes("{name}")) expect(t({ locale, key })).toContain("{name}");
  }
  for (const gone of ["Imports into this site. To keep this site as it is, make a new site first.", "From a Tovu share link or zip",
    "The assistant copies a public website's pages into this site. You read its request first, then press Send."]) {
    expect(SITE_TRANSFER_DICT[locale]).not.toHaveProperty(gone);
  }
});


it.each(Object.keys(SITE_TRANSFER_DICT))("localizes import paging in %s", locale => {
  for (const key of ["Show more imports", "This list of imports changed. Reload it to see the newest imports."]) {
    expect(SITE_TRANSFER_DICT[locale]).toHaveProperty(key);
    expect(t({ locale, key })).not.toBe(key);
  }
});

it("preserves the site-name placeholder in the import password prompt in every locale", () => {
  const key = "Choose a password for {name}";
  expect(Object.keys(SITE_TRANSFER_DICT)).toContain("ja");
  for (const [locale, dictionary] of Object.entries(SITE_TRANSFER_DICT)) {
    const value = dictionary[key];
    expect(value, locale).not.toBe(key);
    expect(value?.match(/\{[^{}]+\}/g), locale).toEqual(["{name}"]);
  }
});

it.each(Object.keys(SITE_TRANSFER_DICT))("preserves the live static export label in %s", locale => {
  expect(SITE_TRANSFER_DICT[locale]).toHaveProperty("Static site");
  expect(t({ locale, key: "Static site" })).not.toBe("Static site");
});

it("merges the existing Static site translations into Sites", () => {
  expect(t({ locale: "de", key: "Static site" })).toBe("Statische Website");
  expect(t({ locale: "ja", key: "Static site" })).toBe("静的サイト");
  expect(t({ locale: "fr", key: "Static site" })).toBe("Site statique");
});
