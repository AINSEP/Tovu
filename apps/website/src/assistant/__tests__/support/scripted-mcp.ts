import {
  ScriptedMcpStdioChannel as SharedStdioChannel,
  ScriptedMcpHttpExchange as SharedHttpExchange,
  type CapturedRpcMessage, type CapturedHttpRequest, type ScriptedHttpReply,
} from "@jini-ai/mcp/federation/testing";
import { tovuFederationMessages } from "../../mcp-federation/presets.js";

/** Bind host script callbacks and close wording; Jini owns scheduling, capture and fan-out. */
export class ScriptedMcpStdioChannel extends SharedStdioChannel {
  constructor(options: { respond: (message: CapturedRpcMessage) => unknown }, _optional: Record<string, never> = {}) {
    const respond = options.respond;
    super({ respond: ({ message }) => respond(message), messages: tovuFederationMessages });
  }
}

/** Bind host script callbacks; Jini owns response scripting and cancellation. */
export class ScriptedMcpHttpExchange extends SharedHttpExchange {
  constructor(options: { respond: (request: CapturedHttpRequest) => ScriptedHttpReply | undefined }, _optional: Record<string, never> = {}) {
    const respond = options.respond;
    super({ respond: ({ request }) => respond(request) });
  }
}
