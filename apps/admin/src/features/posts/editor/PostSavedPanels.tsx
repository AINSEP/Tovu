import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { ContentAnalysisCard } from "@jini-ai/admin/screens/content-analysis/ContentAnalysisCard";
import { useWiredContentAnalysis } from "../../content-analysis/hooks/use-content-analysis.hooks";
import { TermPicker } from "@jini-ai/admin/screens/taxonomy/TermPicker";
import { useTermListReveal } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-list-reveal.hooks";
import { SuggestInput } from "@jini-ai/ui/admin-widgets";
import { useWiredTermPicker } from "../../taxonomy/taxonomy-wired.hooks";

/* Content analysis (AW-7 Tier 2) — renders nothing unless the `content-analyzer` plugin is
    enabled. Gets the live `title`/`bodyJson` so "Analyze now" covers unsaved edits, and `post`
    so a save's freshly stored analysis replaces it. */
/* Categories & Tags — the same box the collection-entry editor mounts; it saves on its own
    button, separately from the post's Save/Publish. Both panels need a saved identity. */
export function PostSavedPanels({
  post, title, bodyJson,
  useContentAnalysisHook = useWiredContentAnalysis,
  useTermPickerHook = useWiredTermPicker,
  useTermListRevealHook = useTermListReveal,
}: {
  post: AdminPost; title: string; bodyJson: unknown;
  useContentAnalysisHook?: typeof useWiredContentAnalysis;
  useTermPickerHook?: typeof useWiredTermPicker;
  useTermListRevealHook?: typeof useTermListReveal;
}) {
  return post.id ? (
    <>
      <ContentAnalysisCard post={post} title={title} bodyJson={bodyJson} useContentAnalysisHook={useContentAnalysisHook} />
      <TermPicker contentType={post.kind} contentId={post.id} useTermPickerHook={useTermPickerHook} useTermListRevealHook={useTermListRevealHook} SuggestInput={SuggestInput} />
    </>
  ) : null;
}
