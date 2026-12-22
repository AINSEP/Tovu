// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminFailureChannel, publishLocalAdminFailure, reportReadFailure } from "../../../lib/admin-failure-channel";
import { LoadFailed } from "../LoadFailed";

afterEach(() => {
  cleanup();
  adminFailureChannel.reset();
});

function report(path: string): void {
  reportReadFailure({ path, report: () => publishLocalAdminFailure({ message: "Load failed.", action: "Reload.", step: "Load post", cause: "disk is read-only" }) });
}

describe("LoadFailed", () => {
  it("keeps the server text under Show details and retries on request", () => {
    const onRetry = vi.fn();
    render(<LoadFailed message="Couldn't load this post." detail="database is locked" requestPath="/posts/" onRetry={onRetry} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this post.");
    expect(screen.getByText("Show details").closest("details")).toHaveTextContent("database is locked");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("moves its own request's page-wide report into the box, so the failure shows once", () => {
    report("/workspaces/w/posts/p1");
    render(<LoadFailed message="Couldn't load this post." detail="Couldn't load post" requestPath="/posts/" />);

    expect(adminFailureChannel.getSnapshot()).toBeNull();
    expect(screen.getByText("Show details").closest("details")).toHaveTextContent("disk is read-only");
  });

  it("leaves another request's report on the page-wide notice", () => {
    report("/workspaces/w/media");
    render(<LoadFailed message="Couldn't load this post." detail="database is locked" requestPath="/posts/" />);

    expect(adminFailureChannel.getSnapshot()).not.toBeNull();
  });
});
