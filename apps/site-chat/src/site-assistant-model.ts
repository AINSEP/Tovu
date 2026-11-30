/** Read only the public display ID; metadata failure must never disable the visitor composer.
 * Model IDs are provider-owned names, so they are displayed verbatim rather than translated.
 * @complexity O(n) validation, bounded to 512 characters. */
export async function readSiteAssistantModel({ signal }: { signal: AbortSignal },
  { fetch: fetchModel = globalThis.fetch }: { fetch?: typeof fetch } = {},
): Promise<string | null> {
  try {
    const response = await fetchModel('/api/site-assistant/model', {
      signal, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || !('model' in body)) return null;
    const model = body.model;
    if (typeof model !== 'string' || model.length > 512 || /[\u0000-\u001f\u007f]/.test(model)) return null;
    return model.trim() || null;
  } catch { return null; }
}
