import assert from "node:assert/strict";
import test from "node:test";

import { isHostedMcpSignInLinkPath as isPackagedHostedMcpSignInLinkPath } from "@tovu/contracts/hosted-sign-in-links";
import { isHostedMcpSignInLinkPath, isHostedSignInLinkPath } from "../hosted-sign-in-links.js";

/**
 * @file Pins the two path recognizers the desktop shell uses to decide which same-origin links it
 * hands to the OS browser. The regular expressions must not loosen: each near-miss below differs from
 * a valid path by exactly one character, so widening a quantifier or an anchor turns a case red.
 */

const TOKEN = "A".repeat(43);

test("a plugin sign-in link with a 43-character token is recognized", () => {
  assert.equal(isHostedSignInLinkPath({ pathname: `/api/admin/v1/workspaces/w1/agent-plugins/connections/sign-in/${TOKEN}` }), true);
});

test("a plugin sign-in token one character longer or shorter is refused", () => {
  const base = "/api/admin/v1/workspaces/w1/agent-plugins/connections/sign-in/";
  assert.equal(isHostedSignInLinkPath({ pathname: `${base}${TOKEN}A` }), false);
  assert.equal(isHostedSignInLinkPath({ pathname: `${base}${TOKEN.slice(1)}` }), false);
});

test("a plugin sign-in path with a trailing segment or a nested workspace id is refused", () => {
  const base = "/api/admin/v1/workspaces/w1/agent-plugins/connections/sign-in/";
  assert.equal(isHostedSignInLinkPath({ pathname: `${base}${TOKEN}/` }), false);
  assert.equal(isHostedSignInLinkPath({ pathname: `/api/admin/v1/workspaces/w1/x/agent-plugins/connections/sign-in/${TOKEN}` }), false);
  assert.equal(isHostedSignInLinkPath({ pathname: `/x${base}${TOKEN}` }), false);
});

test("cookie-unsafe workspace ids are refused on every hosted sign-in path", () => {
  for (const workspaceId of ["team;Path=", "team space", "team%3Badmin", "team,admin"]) {
    assert.equal(isHostedSignInLinkPath({ pathname: `/api/admin/v1/workspaces/${workspaceId}/agent-plugins/connections/sign-in/${TOKEN}` }), false, workspaceId);
    assert.equal(isHostedMcpSignInLinkPath({ pathname: `/api/admin/v1/workspaces/${workspaceId}/mcp-servers/s1/oauth/sign-in` }), false, workspaceId);
  }
});

test("an MCP sign-in path is recognized only with exactly one server segment and the oauth/sign-in tail", () => {
  assert.equal(isHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/w1/mcp-servers/s1/oauth/sign-in" }), true);
  assert.equal(isHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/w1/mcp-servers/s1/oauth/sign-in/" }), false);
  assert.equal(isHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/w1/mcp-servers/s1/s2/oauth/sign-in" }), false);
  assert.equal(isHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/w1/mcp-servers//oauth/sign-in" }), false);
  assert.equal(isHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/w1/mcp-servers/s1/oauth/sign-ins" }), false);
  assert.equal(isHostedMcpSignInLinkPath({ pathname: "/x/api/admin/v1/workspaces/w1/mcp-servers/s1/oauth/sign-in" }), false);
});

// Consumers resolve this public export to dist; a source-only test does not exercise that artifact.
test("the packaged MCP recognizer accepts one-character and longer workspace and server ids", () => {
  assert.equal(isPackagedHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/w/mcp-servers/s/oauth/sign-in" }), true);
  assert.equal(isPackagedHostedMcpSignInLinkPath({ pathname: "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/sign-in" }), true);
});

test("the packaged MCP recognizer refuses empty or nested workspace and server ids", () => {
  for (const pathname of [
    "/api/admin/v1/workspaces//mcp-servers/calendar_7/oauth/sign-in",
    "/api/admin/v1/workspaces/team/42/mcp-servers/calendar_7/oauth/sign-in",
    "/api/admin/v1/workspaces/team-42/mcp-servers//oauth/sign-in",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar/7/oauth/sign-in",
  ]) {
    assert.equal(isPackagedHostedMcpSignInLinkPath({ pathname }), false, pathname);
  }
});

test("the packaged MCP recognizer requires the complete case-sensitive path without a prefix or suffix", () => {
  for (const pathname of [
    "",
    "/x/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/sign-in",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/sign-in/",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/sign-ins",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/sign-in?code=abc",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/sign-in",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/sign-in/extra",
    "/api/admin/v1/workspaces/team-42/mcp-servers/calendar_7/oauth/Sign-in",
  ]) {
    assert.equal(isPackagedHostedMcpSignInLinkPath({ pathname }), false, pathname);
  }
});
