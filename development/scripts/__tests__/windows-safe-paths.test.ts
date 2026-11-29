// The desktop release checks out the repo on a Windows runner, and git refuses a path Windows
// cannot hold. A gate-output file named `check:architecture.txt` broke the 0.1.33 win-x64 build.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const WINDOWS_RESERVED = /[<>:"|?*\\]|[. ]$|(^|\/)(con|prn|aux|nul|com\d|lpt\d)(\.[^/]*)?(\/|$)/i;

test("every tracked path can be checked out on Windows", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter(Boolean);
  assert.deepEqual(tracked.filter((file) => WINDOWS_RESERVED.test(file)), [], "rename these: Windows cannot create them");
});
