/** Explicit cloud witness: expected to fail on the affected 10.3.1 pin; see platform/mail/README.md. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { domainToASCII } from "node:url";
import type { SmtpMailPayload } from "@jini-ai/core/contracts/mail";
import { createNodemailerSmtpTransport } from "../smtp.nodemailer.js";

const nodemailer = createRequire(import.meta.url)("nodemailer") as typeof import("nodemailer");
const from = "app@sender.example";

// The parser advisory concerns raw RFC 5322 address strings. Tovu's port takes object addresses,
// so exercise that vendor entry point directly instead of casting an invalid host-port payload.
for (const to of ["ceo@victim.example .allowed.example", "CEO <ceo@victim.example(x).allowed.example>"]) {
  test(`GHSA-3q53-mvfw-q9v8: JSON envelope retains the complete domain for ${to}`, async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const info = await transport.sendMail({ from, to, subject: "CFWS witness", text: "fixture" });
    assert.deepEqual(info.envelope.to, ["ceo@victim.example.allowed.example"]);
  });
}

for (const domain of ["stra\u1e9ee.de", "busine\u1e9e.com", "\u0391\u0398\u0397\u039d\u0391\u03a31.gr"]) {
  test(`GHSA-2g53-87p2-4qq8: Tovu JSON envelope agrees with UTS-46 for ${domain}`, async () => {
    const json = nodemailer.createTransport({ jsonTransport: true });
    const deliveries: Awaited<ReturnType<typeof json.sendMail>>[] = [];
    const transport = createNodemailerSmtpTransport({
      host: "smtp.fixture.invalid", port: 587, secure: false,
      auth: { user: "fixture-user", pass: "fixture-password" },
    }, { nodemailer: { createTransport: () => ({ sendMail: async (mail: SmtpMailPayload) => {
      const info = await json.sendMail(mail);
      deliveries.push(info);
      return info;
    } }) } });
    const expectedDomain = domainToASCII(domain);
    assert.ok(expectedDomain.length > 0);
    const result = await transport.sendMail({ mail: {
      from: { address: from }, to: { address: `user@${domain}` }, subject: "IDN witness", text: "fixture",
    } });
    assert.equal(deliveries.length, 1);
    assert.equal(result.messageId, deliveries[0].messageId);
    assert.deepEqual(deliveries[0].envelope.to, [`user@${expectedDomain}`]);
  });
}

test("ASCII recipient control retains the exact JSON envelope", async () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const info = await transport.sendMail({ from, to: "user@allowed.example", subject: "ASCII control", text: "fixture" });
  assert.deepEqual(info.envelope, { from, to: ["user@allowed.example"] });
});
