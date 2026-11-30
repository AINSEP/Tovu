import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import test from "node:test";
import { createNodemailerSmtpTransport } from "../smtp.nodemailer.js";

interface SmtpFixture {
  recipients: string[];
  messages: string[];
  authentications: string[];
}
interface Session { receivingData: boolean; body: string[] }

// A deliberately small loopback peer exercises the shipped vendor loader and SMTP wire path.
// It advertises PLAIN only, has no external delivery, and captures fixture credentials only.
function command({ line, socket, session, fixture }: {
  line: string; socket: Socket; session: Session; fixture: SmtpFixture;
}, _optional = {}): void {
  switch (line.split(" ")[0].toUpperCase()) {
    case "EHLO": socket.write("250-fixture.example\r\n250 AUTH PLAIN\r\n"); return;
    case "AUTH":
      fixture.authentications.push(line);
      socket.write("235 2.7.0 fixture authenticated\r\n"); return;
    case "MAIL": socket.write("250 2.1.0 sender accepted\r\n"); return;
    case "RCPT":
      fixture.recipients.push(line);
      socket.write("250 2.1.5 recipient accepted\r\n"); return;
    case "DATA":
      session.receivingData = true;
      socket.write("354 end with a dot\r\n"); return;
    case "QUIT": socket.end("221 fixture closing\r\n"); return;
    default: socket.write("500 fixture does not support that command\r\n");
  }
}

function dataLine({ line, socket, session, fixture }: {
  line: string; socket: Socket; session: Session; fixture: SmtpFixture;
}, _optional = {}): void {
  if (line !== ".") { session.body.push(line.replace(/^\.\./, ".")); return; }
  fixture.messages.push(session.body.join("\r\n"));
  session.receivingData = false;
  session.body = [];
  socket.write("250 2.0.0 fixture queued\r\n");
}

function connect({ socket, fixture }: { socket: Socket; fixture: SmtpFixture }, _optional = {}): void {
  const session: Session = { receivingData: false, body: [] };
  let buffer = "";
  socket.setEncoding("utf8");
  socket.setTimeout(3000, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  socket.on("data", chunk => {
    buffer += chunk;
    let boundary = buffer.indexOf("\r\n");
    while (boundary >= 0) {
      const line = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const receive = session.receivingData ? dataLine : command;
      receive({ line, socket, session, fixture });
      boundary = buffer.indexOf("\r\n");
    }
  });
  socket.write("220 fixture.example ESMTP\r\n");
}

test("the shipped Tovu SMTP adapter authenticates and delivers to a loopback peer", { timeout: 10000 }, async t => {
  const fixture: SmtpFixture = { recipients: [], messages: [], authentications: [] };
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    connect({ socket, fixture });
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const transport = createNodemailerSmtpTransport({
    host: "127.0.0.1", port: address.port, secure: false,
    auth: { user: "fixture-user", pass: "fixture-password" }, timeoutMs: 3000,
  });
  const result = await transport.sendMail({ mail: {
    from: { address: "app@sender.example" }, to: { address: "user@allowed.example" },
    subject: "Tovu local SMTP witness", text: "Fixture body", headers: { "X-Tovu-Fixture": "retained" },
  } });
  assert.ok(result.messageId.length > 0);
  const credentials = Buffer.from("\0fixture-user\0fixture-password").toString("base64");
  assert.deepEqual(fixture.authentications, [`AUTH PLAIN ${credentials}`]);
  assert.deepEqual(fixture.recipients, ["RCPT TO:<user@allowed.example>"]);
  assert.equal(fixture.messages.length, 1);
  assert.match(fixture.messages[0], /^Subject: Tovu local SMTP witness$/m);
  assert.match(fixture.messages[0], /^X-Tovu-Fixture: retained$/mi);
  assert.match(fixture.messages[0], /Fixture body/);
  assert.ok(fixture.messages[0].includes(`Message-ID: ${result.messageId}`));
});
