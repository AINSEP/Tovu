import { useEffect, useRef } from "react";
import { useNativeFolderPicker } from "@jini-ai/admin/screens/fs-files/use-native-folder-picker.hooks";
import { mountChatFolderPicker } from "../../../features/fs-files/chat-folder-picker";

/** Reuse the composer's onPicked path so a folder chosen from chat has the same effect as the button. */
export const useChatFolderPicker: typeof useNativeFolderPicker = (input, deps) => {
  const onPicked = useRef(input.onPicked);
  useEffect(() => { onPicked.current = input.onPicked; }, [input.onPicked]);
  useEffect(() => mountChatFolderPicker({ deps, onPicked: path => onPicked.current(path) }), [deps]);
  return useNativeFolderPicker(input, deps);
};
