export const CREDENTIAL_MESSAGE_POLICY = { namespace: "site.assistant", key: "block_credential_messages" } as const;
export const CREDENTIAL_MESSAGE_BLOCKED = {
  code: "CREDENTIAL_MESSAGE_BLOCKED",
  error: "This message appears to contain a credential. Remove it and send the message again.",
} as const;
