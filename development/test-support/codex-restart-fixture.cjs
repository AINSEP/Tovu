const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("codex-cli 0.151.0"); process.exit(0); }
if (args.includes("--help")) { console.log("Usage: codex exec --json --sandbox"); process.exit(0); }
if (args[0] === "login") { console.log("Logged in"); process.exit(0); }
const override = args.find(arg => arg.startsWith("sqlite_home="));
const config = override ?? fs.readFileSync(path.join(process.env.CODEX_HOME, "config.toml"), "utf8");
const [, store] = /^sqlite_home\s*=\s*(.+)$/m.exec(config);
const id = "a7ca7b26-a6b2-48a3-abeb-736dfdcc9b66";
const transcript = path.join(JSON.parse(store), "fixture-transcript");
function openThread(previous) {
  if (previous) {
    assert.equal(previous, id);
    assert.equal(fs.readFileSync(transcript, "utf8"), "first turn");
  } else {
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, "first turn", { flag: "wx" });
  }
}
if (args.includes("app-server")) {
  let resumed = false;
  const send = value => console.log(JSON.stringify(value));
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("line", line => {
    const { id: requestId, method, params } = JSON.parse(line);
    if (requestId === undefined) return;
    const reply = result => send({ id: requestId, result });
    if (method === "initialize") return reply({ userAgent: "codex/0.151.0" });
    if (method === "config/read") return reply({ config: {} });
    if (method === "plugin/list") return reply({ marketplaces: [] });
    if (method === "thread/start" || method === "thread/resume") {
      resumed = method === "thread/resume";
      openThread(resumed ? params.threadId : undefined);
      return reply({ thread: { id }, approvalPolicy: "untrusted", sandbox: { type: "readOnly" } });
    }
    assert.equal(method, "turn/start");
    const turn = { id: "turn-1", status: "completed" };
    reply({ turn });
    send({ method: "turn/started", params: { threadId: id, turn } });
    send({ method: "item/completed", params: { threadId: id, turnId: turn.id, item: { id: "answer", type: "agentMessage", text: resumed ? "Resumed answer" : "First answer" } } });
    send({ method: "turn/completed", params: { threadId: id, turn } });
  });
  return;
}
assert.equal(args[0], "exec");
const resume = args.includes("resume");
const previous = resume ? args.find(arg => /^[a-f0-9-]{36}$/.test(arg)) : undefined;
if (resume) assert.ok(previous);
openThread(previous);
for (const frame of [
  { type: "thread.started", thread_id: id },
  { type: "item.completed", item: { id: "answer", type: "agent_message", text: resume ? "Resumed answer" : "First answer" } },
  { type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } },
]) console.log(JSON.stringify(frame));
