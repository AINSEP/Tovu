import { ToolInputError } from "@jini-ai/core";
import type { UseNativeFolderPickerDeps } from "@jini-ai/admin/screens/fs-files/use-native-folder-picker.hooks";

type FolderChoice = { status: "selected" | "cancelled" };
type ChooseFolder = () => Promise<FolderChoice>;
let active: ChooseFolder | undefined;

export function mountChatFolderPicker({ deps, onPicked }: { deps: UseNativeFolderPickerDeps; onPicked: (path: string) => void }, _optional = {}) {
  let disposed = false;
  const choose: ChooseFolder = async () => {
    try {
      // Both calls use the signed-in browser and the same permission as the composer button.
      await deps.probe();
      if (disposed) return { status: "cancelled" };
      const { path } = await deps.pick();
      if (disposed || path === null) return { status: "cancelled" };
      onPicked(path);
      return { status: "selected" };
    } catch (error) {
      const message = deps.isDialogAlreadyOpen(error)
        ? "A folder chooser is already open. Finish choosing in that window."
        : error instanceof Error ? error.message : "The folder chooser could not open.";
      throw new ToolInputError({ message }, { cause: error });
    }
  };
  active = choose;
  return () => {
    disposed = true;
    if (active === choose) active = undefined;
  };
}

export async function requestChatFolderPicker({ input }: { input: Record<string, unknown> }, _optional = {}): Promise<FolderChoice> {
  if (Object.keys(input).length) throw new ToolInputError({ message: "The folder chooser takes no arguments. The person selects the directory in the native window." });
  if (!active) throw new ToolInputError({ message: "Open an admin chat on the computer running Tovu to choose a folder." });
  return active();
}
