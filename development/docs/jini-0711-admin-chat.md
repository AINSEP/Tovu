# Admin chat smoke prompts for Jini 0.7.11

Use a disposable Tovu site, an owner account, and the admin chat's API provider mode. Run the prompts in separate turns. Check the tool trace as well as the reply. The provider should receive the same four Jini tools throughout each turn, even after describing a command.

1. **Search:** “Find the command that lists draft posts in this site. Search for it, but do not describe or run any command. Tell me the matching command ID.”
2. **Describe:** “Describe `content_read.content_post`. Tell me how to look up one post by slug and which inputs are required. Do not execute it.”
3. **Read and write:** “Read the current workspace details. Then create an unpublished draft post titled ‘Jini migration smoke draft’ with the body ‘Created to verify admin chat command routing.’ Do not publish it. Tell me the workspace name and the draft ID from the tool results.”

Expect the first two turns to call `search_tools` and `describe_tool` respectively. The third turn should use `execute_readonly_delegated_tool` for the workspace read and `execute_delegated_tool` for the draft write. If the site asks for confirmation, use the normal admin card. Verify the draft is still unpublished in Posts.

These prompts are a manual checklist, not part of the automated suite.
