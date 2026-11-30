import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { SmtpMailPayload } from "@jini-ai/core/contracts/mail";
import { createNodemailerSmtpTransport } from "../smtp.nodemailer.js";

const config = {
  host: "smtp.fixture.invalid", port: 587, secure: false,
  auth: { user: "fixture-user", pass: "fixture-password" }, timeoutMs: 3210,
};
const mail: SmtpMailPayload = {
  from: { name: "Fixture Site", address: "from@example.test" },
  to: { name: "Fixture Recipient", address: "to@example.test" },
  replyTo: { address: "reply@example.test" },
  subject: "Tovu SMTP witness", text: "Plain fixture", html: "<p>HTML fixture</p>",
  headers: { "X-Tovu-Fixture": "retained" },
  attachments: [{ filename: "fixture.txt", content: "Zml4dHVyZQ==", encoding: "base64", contentType: "text/plain" }],
};

test("Tovu SMTP uses an injected vendor and forwards configuration and the complete payload", async () => {
  const configurations: unknown[] = [];
  const payloads: SmtpMailPayload[] = [];
  const nodemailer = { createTransport: (configuration: unknown) => {
    configurations.push(configuration);
    return { sendMail: async (payload: SmtpMailPayload) => {
      payloads.push(payload);
      return { messageId: "injected-message-id" };
    } };
  } };
  const transport = createNodemailerSmtpTransport(config, { nodemailer });
  assert.deepEqual(configurations, [{
    host: config.host, port: config.port, secure: config.secure,
    auth: config.auth, connectionTimeout: config.timeoutMs,
  }]);
  assert.deepEqual(payloads, [], "constructing the adapter must not send a message");
  assert.deepEqual(await transport.sendMail({ mail }), { messageId: "injected-message-id" });
  assert.deepEqual(payloads, [mail]);
});

test("Tovu SMTP preserves a vendor rejection without wrapping its identity", async () => {
  const failure = Object.assign(new Error("fixture SMTP rejected the recipient"), { code: "EENVELOPE" });
  let constructed = 0;
  const nodemailer = { createTransport: () => {
    constructed++;
    return { sendMail: async () => { throw failure; } };
  } };
  const transport = createNodemailerSmtpTransport(config, { nodemailer });
  assert.equal(constructed, 1);
  await assert.rejects(transport.sendMail({ mail }), error => error === failure);
});

test("Tovu SMTP can use the real installed JSON transport without a network connection", async () => {
  const vendor = createRequire(import.meta.url)("nodemailer") as typeof import("nodemailer");
  const json = vendor.createTransport({ jsonTransport: true });
  const deliveries: Awaited<ReturnType<typeof json.sendMail>>[] = [];
  let constructed = 0;
  const transport = createNodemailerSmtpTransport(config, { nodemailer: { createTransport: () => {
    constructed++;
    return { sendMail: async (payload: SmtpMailPayload) => {
      const info = await json.sendMail(payload);
      deliveries.push(info);
      return info;
    } };
  } } });
  assert.equal(constructed, 1);
  const result = await transport.sendMail({ mail });
  assert.equal(deliveries.length, 1);
  const [info] = deliveries;
  assert.equal(result.messageId, info.messageId);
  assert.ok(result.messageId.length > 0);
  assert.deepEqual(info.envelope, { from: "from@example.test", to: ["to@example.test"] });
  const message = JSON.parse(info.message);
  assert.equal(message.subject, mail.subject);
  assert.equal(message.text, mail.text);
  assert.equal(message.html, mail.html);
  assert.equal(message.replyTo.length, 1);
  assert.equal(message.replyTo[0].address, mail.replyTo?.address);
  assert.deepEqual(message.headers, mail.headers);
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0].filename, "fixture.txt");
  assert.equal(message.attachments[0].encoding, "base64");
  assert.equal(message.attachments[0].content, "Zml4dHVyZQ==");
});
