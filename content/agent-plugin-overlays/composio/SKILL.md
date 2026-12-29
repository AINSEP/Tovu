---
name: composio
description: Connect an app through Composio Connect and use its specific app tools.
---

## Connect an account

Ask which app and action the user wants. Connecting the account opens the plugin-declared **Connect Composio** card.

The plugin ships off. If it is off, offer to turn it on, then enable the plugin with confirmation: call `plugins_set_enabled` with `family: "agent-plugin"`, `pluginId: "composio"`, `enabled: true`.

**Sign in.** Connect the account. It provisions the declared connection, shows the secure browser sign-in card and waits for the person to complete OAuth. Never ask the user for a Composio API key or access token.

The host guidance describes how to open the connection and where to manage grants. If an account is disconnected, use the connection card or the host's sign-in instructions. The user must finish browser sign-in before you proceed.

## Grants

Ask for the app tools needed for this task. These connection and discovery tools support the flow:

- `COMPOSIO_SEARCH_TOOLS` finds app tools.
- `COMPOSIO_GET_TOOL_SCHEMAS` reads their input schemas.
- `COMPOSIO_MANAGE_CONNECTIONS` checks an app's connection or offers sign-in.
- `COMPOSIO_WAIT_FOR_CONNECTIONS` checks whether browser sign-in completed.
- `COMPOSIO_MULTI_EXECUTE_TOOL` calls the specific app tools that match the request.

Do not grant or use `COMPOSIO_REMOTE_WORKBENCH` or `COMPOSIO_REMOTE_BASH_TOOL`.

## Use an app tool

Use the tools listed under `mcp__composio__`. Find the app operation, inspect its schema and confirm the account and target before calling it. Follow the host's confirmation requirements for writes. If the required tool is missing, report the host's admission or refusal message and direct the user to the connection settings.
