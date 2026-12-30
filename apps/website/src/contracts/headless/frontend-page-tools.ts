/** The part of the daemon's frontend control that says which page tools a run can use. */
export interface PageToolControl {
  readonly toolRegistrations: readonly { readonly descriptor: { readonly id: string } }[];
  advertisesTool(required: { readonly runId: string; readonly toolId: string }): boolean;
}

/** Exclude registrations the current tab cannot carry from lists offered to the agent. */
export function unavailableFrontendToolIds({ control, runId }: { control: PageToolControl; runId: string }, _optional = {}): ReadonlySet<string> {
  const ids = control.toolRegistrations.map(({ descriptor }) => descriptor.id);
  return new Set(ids.filter((toolId) => !control.advertisesTool({ runId, toolId })));
}
