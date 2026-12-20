import { ApiError } from "@/lib/admin-http/request";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { describe, expect, it, vi } from "vitest";
import { useSkillFiles } from "../skills-host.hooks";
import type { SkillFiles } from "@jini-ai/agentic/react/skills/api";
import { t as translateSkills } from "@jini-ai/admin/screens/skills/skills-i18n";

const listing: SkillFiles = {
  toolId: "skill_example", truncated: false,
  limits: { maxFiles: 200, maxEntries: 2000, maxFileBytes: 524288, maxTotalBytes: 4194304 },
  files: [
    { relativePath: "README.md", sizeBytes: 4, content: "Read", omitted: null },
    { relativePath: "SKILL.md", sizeBytes: 5, content: "Rules", omitted: null },
    { relativePath: "references/check.md", sizeBytes: 5, content: "Check", omitted: null },
  ],
};
const t = (key: string) => key;

describe("useSkillFiles", () => {
  it("translates loading and non-Error fallbacks and exposes copyable file-read details", async () => {
    const translate = (key: string) => translateSkills({ locale: "es", key });
    const read = async (): Promise<SkillFiles> => { throw null; };
    const { result } = renderHook(() => useSkillFiles({ toolId: "translated", read, t: translate }));
    expect(result.current.status?.text).toBe("Cargando archivos de la habilidad…");
    await waitFor(() => expect(result.current.status?.text).toBe("No se pudieron cargar los archivos de la habilidad."));
    expect(result.current.failure?.copyText).toContain("No se pudieron cargar los archivos de la habilidad.");
    expect(result.current.failure?.action).toBe(translate("Reload skills before trying the change again."));
  });
  it("loads files, opens SKILL.md first and permits selecting references", async () => {
    const read = vi.fn().mockResolvedValue(listing);
    const { result } = renderHook(() => useSkillFiles({ toolId: listing.toolId, read, t }));
    expect(result.current.status).toEqual({ text: "Loading skill files…", role: "status" });
    await waitFor(() => expect(result.current.files).toHaveLength(3));
    expect(read).toHaveBeenCalledWith({ toolId: listing.toolId });
    expect(result.current.selectedFile).toEqual({ relativePath: "SKILL.md", content: "Rules" });
    expect(result.current.status).toBeNull();
    act(() => result.current.selectFile({ path: "references/check.md" }));
    expect(result.current.selectedFile?.content).toBe("Check");
    act(() => result.current.selectFile({ path: "unknown.md" }));
    expect(result.current.selectedFile?.relativePath).toBe("SKILL.md");
  });

  it("shows failures with no files or selected content", async () => {
    const read = vi.fn().mockRejectedValue(new ApiError({ status: 403, message: "Permission denied" }));
    const { result } = renderHook(() => useSkillFiles({ toolId: listing.toolId, read, t }));
    await waitFor(() => expect(result.current.status).toEqual({ text: "Permission denied", role: "alert" }));
    expect(result.current.files).toEqual([]);
    expect(result.current.selectedFile).toBeNull();
  });

  it("shows a readable fallback when the file reader rejects without an Error", async () => {
    const read = async (): Promise<SkillFiles> => { throw "permission denied"; };
    const { result } = renderHook(() => useSkillFiles({ toolId: listing.toolId, read, t }));
    await waitFor(() => expect(result.current.status).toEqual({ text: "Could not load skill files.", role: "alert" }));
    expect(result.current.files).toEqual([]);
    expect(result.current.selectedFile).toBeNull();
  });

  it("discards stale reads and resets selection when inspecting another skill", async () => {
    let resolveFirst!: (value: SkillFiles) => void;
    const read = vi.fn(({ toolId }: { toolId: string }) => toolId === "first" ? new Promise<SkillFiles>(resolve => { resolveFirst = resolve; }) : Promise.resolve(listing));
    const { result, rerender } = renderHook(({ toolId }) => useSkillFiles({ toolId, read, t }), { initialProps: { toolId: "first" } });
    rerender({ toolId: "second" });
    await waitFor(() => expect(result.current.files).toHaveLength(3));
    await act(async () => resolveFirst({ ...listing, files: [] }));
    expect(result.current.files).toHaveLength(3);
    act(() => result.current.selectFile({ path: "references/check.md" }));
    rerender({ toolId: "third" });
    expect(result.current.files).toEqual([]);
    await waitFor(() => expect(result.current.selectedFile?.relativePath).toBe("SKILL.md"));
  });

  it("avoids requests when closed and reports empty and capped listings", async () => {
    const read = vi.fn().mockResolvedValue({ ...listing, files: [], truncated: true });
    const { result, rerender } = renderHook(({ toolId }) => useSkillFiles({ toolId, read, t }), { initialProps: { toolId: null as string | null } });
    expect(read).not.toHaveBeenCalled();
    rerender({ toolId: "empty" });
    await waitFor(() => expect(result.current.status?.text).toBe("No files to show for this skill."));
    expect(result.current.listNotice).toBe("Some files are not listed: this package is larger than the viewer's limits.");
  });
});

it("preserves a non-Error file rejection for redacted copy details", async () => {
  const cause = "password=FILES_CANARY";
  const read = vi.fn().mockRejectedValue(cause);
  const { result } = renderHook(() => ({
    files: useSkillFiles({ toolId: "cause-check", read, t }),
    query: useFetchQuery({ key: ["skills", "files", "cause-check"], fetch: async () => { throw new Error("observer must join the active read"); } }, { staleTime: 0 }),
  }));
  await waitFor(() => expect(result.current.files.failure).toBeTruthy());
  expect(result.current.query.error?.cause).toBe(cause);
  expect(result.current.files.failure?.copyText).not.toContain("FILES_CANARY");
});
