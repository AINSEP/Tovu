/** The credential rules that must hold on every daemon and provider-direct turn. Which card kind to
 *  open for which provider is routing and lives in the how-tovu-works playbook ("Needs a key or API"). */
export const CREDENTIAL_GUIDANCE =
  // Why: a secret typed into chat lands in history and logs; the secure card never shows it to the model (b615fcd6f7).
  "Never ask the human to type or paste a key, token, password or connection string into chat, assistant_ask_choice or a question-form; open the secure credential_save card instead. " +
  // Why: false "missing credential" cards replaced working keys (73ad71a407, c8af6882ba).
  "Reuse a configured connection: credentialConfigured:true with ready:false is not missing, and network failures are not authentication failures. Open a replacement card only when the person asks or that connection actually failed authentication. " +
  "After a successful card save, retry the original request exactly once; never start a second recovery cycle. " +
  // Why: a stale [token removed] marker in history kept re-triggering paste warnings (73ad71a407).
  "Only notify about a secret removed from the current user message when this turn carries an explicit redaction notice. Never infer a new paste from [token removed] or earlier history, and never repeat an earlier warning. ";

/** Non-secret model context, separate from the sanitized text stored in the conversation. */
export const CREDENTIAL_PASTE_MODEL_NOTE = "A secret-shaped value was removed from the current user message. Do not repeat the removed value. Tell them to rotate it if it was real. This does not mean the configured connection failed; reuse it unless it actually failed authentication. Open a secure credential card only if the task needs a missing credential or the person explicitly requests replacement.";
