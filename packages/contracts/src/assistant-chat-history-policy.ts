/** Site setting: rewrite old chat rows into Jini's compact stored form once per boot. */
export const CHAT_HISTORY_COMPACTION_NAMESPACE = "core.assistant-chat-history";
export const CHAT_HISTORY_COMPACTION_KEY = "compact";
export const CHAT_HISTORY_COMPACTION_LABEL = "Compact chat history";
/** Shown beside the switch. Jini 0.7.25 exports no such string, so Tovu words it. */
export const CHAT_HISTORY_COMPACTION_INFO =
  "Shrinks old chats saved before Jini 0.7.25 each time Tovu starts, so they take far less memory and disk. "
  + "If you turn this off, old chats stay full size: memory and the database will grow substantially, "
  + "and Tovu will use much more of both as chats pile up.";
