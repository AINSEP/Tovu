import { randomUUID } from "node:crypto";
import { mintToken as mintApprovalToken } from "@jini-ai/core/gated-mutations";

/** Fixture-only host token policy; production confirmation is exercised through the gateway. */
export function mintToken(
  required: Omit<Parameters<typeof mintApprovalToken>[0], "generateToken" | "ttlSeconds"> & { ttlSeconds?: number },
  _optional: Record<string, never> = {},
) {
  return mintApprovalToken({ ...required, ttlSeconds: required.ttlSeconds ?? 600, generateToken: () => `ctok_${randomUUID()}` });
}
