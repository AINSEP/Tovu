import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/admin-http/request";
import { themeActivationFailure } from "../theme-activation-failure";

/**
 * @file The line the Themes screen shows after a refused or failed activation: the server's own
 * message is kept verbatim, and the incident reference is appended exactly once.
 */

const identity = (key: string) => key;

describe("themeActivationFailure", () => {
  it("keeps the server's own message for a named theme error", () => {
    const message = "This structure copy still needs styling. Ask the assistant to finish its design before activating it.";
    const error = new ApiError({ message, status: 400 }, { body: { error: message } });
    expect(themeActivationFailure({ error, fallbackKey: "failed to switch theme", t: identity })).toBe(message);
  });

  it("recovers the server's explanation from the response body when the transport message is generic", () => {
    const message = "This structure copy still needs styling. Ask the assistant to finish its design before activating it.";
    const error = new ApiError(
      { message: "The API could not finish PATCH /workspaces/ws/presentation (HTTP 400).", status: 400 },
      { body: { error: message } },
    );
    expect(themeActivationFailure({ error, fallbackKey: "failed to switch theme", t: identity })).toBe(message);
  });

  it("appends the incident reference a failure boundary attached", () => {
    const error = new ApiError(
      { message: "Choose a valid theme and check its presentation settings.", status: 500 },
      { body: { error: "Choose a valid theme and check its presentation settings.", code: "INTERNAL_ERROR", errorId: "ERR-5B17-2016-A193-F8BC" } },
    );
    expect(themeActivationFailure({ error, fallbackKey: "failed to switch theme", t: identity })).toBe(
      "Choose a valid theme and check its presentation settings. Reference ERR-5B17-2016-A193-F8BC.",
    );
  });

  it("does not repeat a reference the server's message already names", () => {
    const message = "Choose a valid theme and check its presentation settings. (error ERR-5B17-2016-A193-F8BC)";
    const error = new ApiError({ message, status: 500 }, { body: { error: message, errorId: "ERR-5B17-2016-A193-F8BC" } });
    expect(themeActivationFailure({ error, fallbackKey: "failed to switch theme", t: identity })).toBe(message);
  });

  it("keeps a plain Error's own message too, so a transport failure is not replaced by the fallback", () => {
    const error = new Error("Failed to fetch");
    expect(themeActivationFailure({ error, fallbackKey: "failed to switch theme", t: identity })).toBe("Failed to fetch");
  });

  it("falls back to the translated key for a rejection that is not an Error", () => {
    expect(themeActivationFailure({ error: "nope", fallbackKey: "failed to switch theme", t: identity })).toBe("The site did not confirm the theme change. No details were returned. Check your connection to the site.");
  });
});
