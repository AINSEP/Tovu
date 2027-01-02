import { describe, expect, it } from "vitest";

import { t } from "../deployment-host-i18n";

/**
 * @file The strings this admin layers over `@jini-ai/admin/deployment/deployment-i18n`: the ones that
 * name Tovu, its server or `TOVU_ADMIN_PASSWORD`. Every locale must still translate them after the
 * package split, and the package's own entries must still reach the same bound `t`. Registrar
 * instructions use the same dictionary.
 */

const ADMIN_LOCALES = ["es", "id", "de", "zh-CN", "zh-TW", "pt-BR", "ru", "fa", "ar", "ja", "ko", "pl", "hu", "fr", "uk", "tr", "th", "it", "hi", "ur", "bn"];

const HOST_KEYS = [
  "Still the default — set TOVU_ADMIN_PASSWORD.",
  "Stored encrypted on the server. Once saved, Tovu never displays it again.",
  "The complete Tovu server — admin, assistant, checkout, everything works.",
  "Tovu writes every published post, the home page, products and theme pages into the folder you name.",
  "token. Pick which one Tovu publishes with.",
  "Save your {credential} so Tovu can publish on your behalf.",
  "This tab lists deploys started with the deploy tool.",
];

const REGISTRAR_KEYS = [
  "Review these planned changes in your hosting provider’s DNS Records section, then ask the assistant to start the custom-domain publish for your approval.",
  "Remove record",
  "Add record",
  "Custom domain setup",
  "At your registrar, open Nameservers for {domain} and replace the current nameservers with these values.",
  "Open DNS Records where your domain’s DNS is hosted. If your registrar hosts DNS, open that section in your registrar account.",
  "At your website host, serve this exact response",
  "In your hosting dashboard, attach {hostname} to {project} before changing DNS.",
  "Save the changes, wait for DNS to update, then run Preview again.",
  "Could not inspect the custom domain. Check your domain setup and read permissions, then run Preview again.",
  "Registrar recorded when the domain was added to your hosting provider: {registrar}",
  "Tovu doesn’t know your registrar.",
  "At your registrar, open Nameservers for {domain}.",
  "Remove these nameservers. They were recorded when the domain was added to your hosting provider and may be out of date:",
  "Enter these nameservers:",
  "Tovu doesn’t know the nameservers this domain used before.",
];

describe("deployment host dictionary", () => {
  it.each(ADMIN_LOCALES)("%s translates every Tovu-naming Deployment string", (locale) => {
    for (const key of HOST_KEYS) {
      const value = t({ locale, key });
      expect(value, `${locale}: ${key}`).not.toBe(key);
      expect(value.trim(), `${locale}: ${key}`).not.toBe("");
    }
  });

  it.each(ADMIN_LOCALES)("%s translates all registrar instructions and preserves their placeholders", (locale) => {
    for (const key of REGISTRAR_KEYS) {
      const value = t({ locale, key });
      const context = `${locale}: ${key}`;
      expect(value.trim(), context).not.toBe(key);
      expect(value.trim(), context).not.toBe("");
      expect(value.match(/\{[^{}]+\}/g)?.sort() ?? [], context).toEqual(key.match(/\{[^{}]+\}/g)?.sort() ?? []);
    }
  });

  it("keeps the package's own entries on the same translator", () => {
    expect(t({ locale: "es", key: "{host} connected" })).toBe("{host} conectado");
    expect(t({ locale: "es", key: "Still the default — set TOVU_ADMIN_PASSWORD." })).toBe("Sigue siendo la predeterminada — configura TOVU_ADMIN_PASSWORD.");
  });

  it("falls back to the English key for an unsupported locale", () => {
    expect(t({ locale: "xx", key: HOST_KEYS[0] })).toBe(HOST_KEYS[0]);
  });
});
