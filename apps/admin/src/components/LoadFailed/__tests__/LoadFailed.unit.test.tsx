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
  it("shows a fallback reason that matches the headline only once and keeps retry available", () => {
    const message = "Couldn't load exports.";
    render(<LoadFailed message={message} detail={message} requestPath="/site-shares" />);

    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("shows a refusal's reason in plain view, asks for no report, and retries on request", () => {
    const onRetry = vi.fn();
    render(<LoadFailed message="Couldn't load this post." detail="You don't have permission to see this post." requestPath="/posts/" onRetry={onRetry} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this post.");
    expect(screen.getByText("You don't have permission to see this post.")).toBeVisible();
    expect(screen.queryByText("Show details")).toBeNull();
    expect(screen.getByRole("alert")).not.toHaveTextContent(/report this problem/i);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps a server failure's text under Show details and takes its page-wide report, so it shows once", () => {
    report("/workspaces/w/posts/p1");
    render(<LoadFailed message="Couldn't load this post." detail="database is locked" requestPath="/posts/" />);

    expect(adminFailureChannel.getSnapshot()).toBeNull();
    const details = screen.getByText("Show details").closest("details");
    expect(details).toHaveTextContent("database is locked");
    expect(screen.getByRole("alert")).toHaveTextContent(/report this problem/i);
    expect(screen.getByText("Show details").closest("details")).toHaveTextContent("disk is read-only");
  });

  it("keeps the report's time and versions when it takes the report over", () => {
    report("/workspaces/w/posts/p1");
    render(<LoadFailed message="Couldn't load this post." detail="database is locked" requestPath="/posts/" />);

    const details = screen.getByText("Show details").closest("details");
    expect(details).toHaveTextContent(/App version: Tovu Admin /);
    expect(details).toHaveTextContent(/Time: \d{4}-\d{2}-\d{2}T/);
  });

  it("leaves another request's report on the page-wide notice", () => {
    report("/workspaces/w/media");
    render(<LoadFailed message="Couldn't load this post." detail="database is locked" requestPath="/posts/" />);

    expect(adminFailureChannel.getSnapshot()).not.toBeNull();
  });
});
