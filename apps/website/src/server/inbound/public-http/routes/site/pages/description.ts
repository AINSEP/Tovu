import { parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
import { extractPostBodyPlainText } from "@jini-ai/cms/posts/search";
import type { PublicPostRecord } from "@jini-ai/cms/posts/post";
import type { GetEntryMetaDeps } from "@jini-ai/cms/seo";

function omitSections(root: DefaultTreeAdapterMap["parentNode"]) {
  root.childNodes = root.childNodes.filter(node => {
    if (!("attrs" in node)) return true;
    if (node.attrs.some(attr => attr.name === "data-nosnippet")) return false;
    omitSections(node);
    return true;
  });
}

function snippetBody(post: PublicPostRecord) {
  if (post.bodyFormat === "html") {
    const root = parseFragment(post.bodyHtml ?? "");
    omitSections(root);
    return { ...post, bodyHtml: serialize(root) };
  }
  const bodyJson = JSON.parse(JSON.stringify(post.bodyJson, (_, value) => value?.attrs?.noSnippet === true ? null : value));
  return { ...post, bodyJson };
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

export function descriptionFromText(text: string): string {
  const prose = text.replace(/\s+/gu, " ").trim();
  const recent: string[] = [];
  let best = "";
  for (const { segment } of sentences.segment(prose)) {
    const sentence = segment.trim();
    if (!/[.!?…。！？]["'”’»)]*$/u.test(sentence)) continue;
    recent.push(sentence);
    while (recent.join(" ").length > 160) recent.shift();
    const candidate = recent.join(" ");
    if (candidate.length >= 150) return candidate;
    if (candidate.length > best.length) best = candidate;
  }
  if (best || prose.length <= 160) return best || prose;
  const prefix = Array.from(prose).slice(0, 159).join("");
  return (prefix.replace(/\s+\S*$/u, "") || prefix) + "…";
}

// Scope the fallback to one render. The engine still resolves authored overrides first,
// and a generated description must never become part of an editable post or revision.
export function withDescription<T extends GetEntryMetaDeps>(deps: T, post?: PublicPostRecord): T {
  if (!post) return deps;
  const settings: GetEntryMetaDeps["settings"] = {
    ...deps.settings,
    async getSeoSettings(input) {
      const saved = await deps.settings.getSeoSettings(input);
      if (saved.defaultDescription?.trim()) return saved;
      const text = extractPostBodyPlainText({ post: snippetBody(post) });
      return { ...saved, defaultDescription: descriptionFromText(text) };
    },
  };
  return { ...deps, settings };
}
