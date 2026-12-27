import { Media } from "@jini-ai/admin/screens/media/Media";
import { MediaPanel } from "@/media-panel";

const mount = MediaPanel({ tabId: null, itemId: null });
const { hooks, ...otherRequiredProps } = mount.props;
const { useMediaHook, ...otherRequiredHooks } = hooks;

<Media {...otherRequiredProps} hooks={{ ...otherRequiredHooks, useMediaHook }} />;
// @ts-expect-error
<Media {...otherRequiredProps} hooks={otherRequiredHooks} />;
