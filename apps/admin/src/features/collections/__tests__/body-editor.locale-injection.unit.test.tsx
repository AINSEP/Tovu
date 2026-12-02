import { render, screen } from "@/__tests__/fetch-query-render";
import { expect, it, vi } from "vitest";
import { BodyEditor } from "../collection-entry-panel";

it("gets the body editor locale from its injected hook", () => {
  const useAdminLocaleHook = vi.fn(() => "en");
  render(<BodyEditor editor={null} useAdminLocaleHook={useAdminLocaleHook} />);
  expect(useAdminLocaleHook).toHaveBeenCalled();
  expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeInTheDocument();
});
