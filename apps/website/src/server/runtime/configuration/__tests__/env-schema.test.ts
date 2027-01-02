import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EnvConfigError } from "@jini-ai/core/config/env-schema";
import { declaredTovuEnvNames, readTovuBootEnv } from "../env-schema.js";

describe("readTovuBootEnv", () => {
  it("a bad PORT stops boot before a listener or database is opened", () => {
    // The boot entries call this before any listener, store or child is opened, so a throw here
    // is what keeps a bad PORT from ever reaching one; it must never quietly fall back to 3000.
    for (const raw of ["abc", "0", "65536", "80.5", " "]) {
      assert.throws(() => readTovuBootEnv({ env: { PORT: raw }, scope: "website" }), (error: unknown) => {
        assert.ok(error instanceof EnvConfigError);
        assert.match(error.message, /^PORT: /);
        if (raw.trim() !== "") assert.ok(!error.message.includes(raw), "the error must name the variable, never echo its value");
        return true;
      });
    }

    assert.equal(readTovuBootEnv({ env: { PORT: "8080" }, scope: "website" }).PORT, 8080);
    assert.equal(readTovuBootEnv({ env: {}, scope: "website" }).PORT, undefined, "an unset PORT leaves the entry's own default in charge");
  });

  it("fixed-port validation preserves the daemon zero sentinel", () => {
    assert.equal(readTovuBootEnv({ env: { JINI_AGENT_DAEMON_PORT: "0" }, scope: "daemon" }).JINI_AGENT_DAEMON_PORT, 0);
    assert.equal(readTovuBootEnv({ env: { JINI_AGENT_DAEMON_PORT: "4319" }, scope: "daemon" }).JINI_AGENT_DAEMON_PORT, 4319);
    assert.equal(readTovuBootEnv({ env: {}, scope: "daemon" }).JINI_AGENT_DAEMON_PORT, undefined);
    assert.throws(() => readTovuBootEnv({ env: { JINI_AGENT_DAEMON_PORT: "70000" }, scope: "daemon" }), EnvConfigError);
    assert.throws(() => readTovuBootEnv({ env: { JINI_AGENT_DAEMON_PORT: "-1" }, scope: "daemon" }), EnvConfigError);
    // The website listener has no allocation sentinel: a supplied fixed port is 1..65535 only.
    assert.throws(() => readTovuBootEnv({ env: { PORT: "0" }, scope: "website" }), EnvConfigError);
  });
});

it("the boot inventory exposes distinct website, desktop and daemon listener variables", () => {
  const names = declaredTovuEnvNames();
  assert.deepEqual(Object.fromEntries(Object.entries(names).map(([scope, vars]) => [scope, [...vars].sort()])), {
    website: ["ADMIN_MCP_HTTP", "ANALYTICS_ROOT_KEY_SEED", "ComSpec", "GEMINI_API_KEY", "NODE_ENV", "PATH", "PGSSLMODE", "PORT", "Path", "TOVU_ADMIN_DEV_PROXY_URL", "TOVU_AI_TRACE_PATH", "TOVU_AI_TRACE_SCENARIO", "TOVU_BUILD_SHA", "TOVU_CHAT_DB", "TOVU_CONTENT_DB", "TOVU_DB", "TOVU_DESKTOP_CLI_PARENT_PID", "TOVU_DESKTOP_FAILURE_RECORDS", "TOVU_DEV_SUPERVISOR_PID", "TOVU_HOST", "TOVU_IMAGE_TAG", "TOVU_LOCAL_SITE_OWNER_PID", "TOVU_MEMORY_SITE_DIR", "TOVU_PACKAGED_DESKTOP", "TOVU_PLUGINS_DIR", "TOVU_PUBLIC_URL", "TOVU_PUBLISH_CONTENT_DEV_HOSTS", "TOVU_RUNNING_APP", "TOVU_SHARE_PUBLIC_ORIGIN", "TOVU_SITE_ASSISTANT_BASE_URL", "TOVU_SITE_DIR", "TOVU_SITE_KEY", "TOVU_START_AUTO_PORT", "TOVU_TEST_AGENT_OWNER_SIGNIN", "TOVU_UPDATE_CANDIDATE_ROOT", "TOVU_UPDATE_CREDENTIAL_LABEL", "TOVU_UPDATE_FEED_URL", "TOVU_UPDATE_HOST", "TOVU_UPDATE_ORIGIN", "TOVU_UPDATE_PLATFORM", "TOVU_UPDATE_TARGET", "TOVU_VERSION", "TOVU_VISITOR_TOOLS_POLICY"],
    desktop: ["TOVU_DESKTOP_CLI_MODE", "TOVU_DESKTOP_CLI_PARENT_PID", "TOVU_DESKTOP_EMBEDDED_CHAT", "TOVU_DESKTOP_FAILURE_RECORDS", "TOVU_DESKTOP_PORT", "TOVU_DESKTOP_SELFTEST", "TOVU_DESKTOP_SITE_DIR", "TOVU_DESKTOP_SITE_DIRS", "TOVU_DESKTOP_UI", "TOVU_DESKTOP_URL", "TOVU_DESKTOP_USER_DATA_DIR", "TOVU_TARGET_ARCH", "TOVU_TARGET_PLATFORM"],
    daemon: ["ELECTRON_RUN_AS_NODE", "JINI_AGENT_DAEMON_PORT", "JINI_ALLOWED_ORIGINS", "JINI_BIND_HOST", "JINI_WEB_PORT", "SystemRoot", "TOVU_AGENT_DAEMON_REGISTRY_PATH", "TOVU_AGENT_DAEMON_STANDALONE", "TOVU_SITE_LISTENER_ORIGIN", "TOVU_WARM_CLAUDE"],
  });
  const env = { PORT: "invalid for website", TOVU_DESKTOP_PORT: " 4302 ", JINI_AGENT_DAEMON_PORT: "0" };
  assert.equal(readTovuBootEnv({ env, scope: "desktop" }).TOVU_DESKTOP_PORT, 4302);
  assert.throws(() => readTovuBootEnv({ env: { ...env, TOVU_DESKTOP_PORT: "0" }, scope: "desktop" }),
    { name: "EnvConfigError", message: "TOVU_DESKTOP_PORT: must be a whole number from 1 to 65535 when set (the first desktop site's port)." });
});

it("documents runtime-owned switches without adding a boot-time default or rejection", () => {
  const env = {
    TOVU_DEV_SUPERVISOR_PID: "invalid", TOVU_ADMIN_DEV_PROXY_URL: "",
    TOVU_DESKTOP_CLI_PARENT_PID: "still checked by the lifetime monitor",
    TOVU_WARM_CLAUDE: "unchecked", TOVU_TARGET_ARCH: "custom",
  };
  const website = readTovuBootEnv({ env, scope: "website" });
  const desktop = readTovuBootEnv({ env, scope: "desktop" });
  const daemon = readTovuBootEnv({ env, scope: "daemon" });
  assert.equal(website.TOVU_DEV_SUPERVISOR_PID, env.TOVU_DEV_SUPERVISOR_PID);
  assert.equal(website.TOVU_ADMIN_DEV_PROXY_URL, "");
  assert.equal(website.TOVU_DESKTOP_CLI_PARENT_PID, env.TOVU_DESKTOP_CLI_PARENT_PID);
  assert.equal(desktop.TOVU_DESKTOP_CLI_PARENT_PID, env.TOVU_DESKTOP_CLI_PARENT_PID);
  assert.equal(desktop.TOVU_TARGET_ARCH, env.TOVU_TARGET_ARCH);
  assert.equal(daemon.TOVU_WARM_CLAUDE, env.TOVU_WARM_CLAUDE);
  assert.equal(website.TOVU_PUBLIC_URL, undefined);
});
