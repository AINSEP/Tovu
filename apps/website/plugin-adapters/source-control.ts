/** Earlier exports wrote ownership under the host's product name. Only this provider
 * understands that predecessor manifest and can reconcile it on the next commit. */
export function legacyCommitOptions({ providerId }: { providerId: string }, _options = {}): { previousManagedManifestPath?: string } {
  return providerId === "github" ? { previousManagedManifestPath: ".tovu/managed-files.json" } : {};
}
