import "@jini-ai/chat/react/styles/chat-settings.css";
import { bindAssistantDockShell } from "@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding";
import { ChatPane, ChatSettingsDialog, ConversationTitle, JiniChatProvider, createMidRunMessagePoster, useChatSettingsDialog, useT, type ChatPaneComposerHandle } from "@jini-ai/chat/react";
import { isTerminalRunStatus } from "@jini-ai/chat/core";
import { ChatCleanupPanel, ChatCleanupSelectionActions } from "@jini-ai/chat/react/chat-cleanup/ChatCleanupPanel";
import { nativeFolderPickerDeps } from "../../features/fs-files/api/fs-files-api";
import { useChatDisplayPreferences } from "./chat-display-preferences.adapter";
import { useChatAgentPluginsPreference } from "./chat-agent-plugin-preferences.adapter";
import { useAssistantRuntimePreferencesPreference } from "./assistant-runtime-preferences.adapter";
import { useDockAgentPermissions, useWiredAssistantSubagentsSettings } from "../../features/ai-assistant/hooks/use-admin-subagents.hooks";
import { lookupOwnedConversation } from "../../features/routines/use-conversation-deep-link";
import { defaultAssistantChatsPort, useDockChatCleanup } from "../../hooks/assistant-chats-dependencies.hooks";
import { useDockRendererRegistry } from "./hooks/use-dock-renderer-registry.hooks";
import { agUiApprovalPoster } from "../../lib/assistant-transport-ag-ui";
import { useTovuDockExecution } from "../../hooks/use-tovu-execution-adapters.hooks";
import { selectedAgentWarning, isDesktopAdmin } from "../../features/settings/ai-agent-presentation";
import { useAdminBrowserAgentSettings } from "../../features/webmcp/browser-agent-settings.hooks";
import { useSkillInstall } from "../../features/skills/skills-host.hooks";
import { VOICE_INPUT_ENABLED } from "../../features/voice-input/voice-input-config";
import { useComposerVoiceInput } from "@jini-ai/voice/react";
import { createExecutionPort } from "../../lib/execution-settings";
import { useAssistantDockChrome, resolveAssistantConversationTitle, useChatsSeam } from "./hooks/dock-chrome.hooks";
import { useAttachmentUploaderSeam, useAttachmentValidatorSeam, useFolderDropBridge, TOVU_LEGACY_MANIFEST_NAMES } from "./hooks/composer-files.hooks";
import { useComposerCapabilitiesSeam, useComposerDiscoverySelect } from "./hooks/composer-discovery.hooks";
import { useTovuAssistantTransport, useTovuLocalCliDaemonPrewarm } from "./hooks/assistant-transport.binding";
import { useAgentsPlaceholder, useRuntimeAccess } from "./hooks/runtime-access.hooks";
import { useByokRuntimeSeam } from "./hooks/byok-runtime.hooks";
import { useExecutionConfig } from "./hooks/execution-config.hooks";
import { useLocalCliSelectionSeam } from "./hooks/local-cli-selection.hooks";
import { t as translateMedia } from "../../features/media/media-i18n";
import { t as translateAiAssistant } from "../../features/ai-assistant/ai-assistant-i18n";
import { PushToTalkMicButton } from "../../features/voice-input/PushToTalkMicButton";
import { getVoiceInputPort } from "../../features/voice-input/voice-input-port";
import { createAdminTypedAnswerPoster, onTovuSecretRedacted } from "../../lib/shell-collaborators";
import { SKILL_INSTALL_CONFIRMATION_HOST } from "../../features/skills/skill-install-confirmation-host";
import "../../styles/assistant.css";
import "@jini-ai/ui/settings-dialog.css";

export const AssistantDock = bindAssistantDockShell({
  state: {
    kit: { ChatPane }, hooks: {
      useDockRendererRegistry, useAdminBrowserAgentSettings, useChrome: useAssistantDockChrome, useChatDisplayPreferences,
      useChatAgentPlugins: useChatAgentPluginsPreference, useAssistantRuntimePreferences: useAssistantRuntimePreferencesPreference,
      useChatSettingsDialog, useDockAgentPermissions, useExecutionConfig, useDockExecutionPolicy: useTovuDockExecution, useByokRuntimeSeam,
      useLocalCliSelectionSeam, useChatsSeam, useAssistantTransport: useTovuAssistantTransport, useAttachmentUploaderSeam, useAttachmentValidatorSeam,
      useSkillInstall, useRuntimeAccess, useAgentsPlaceholder, useComposerCapabilitiesSeam, useDiscoverySelect: useComposerDiscoverySelect,
      useComposerVoiceInput: useComposerVoiceInput<ChatPaneComposerHandle>, usePrewarm: useTovuLocalCliDaemonPrewarm, useDropBridge: useFolderDropBridge },
    deps: { agUiApprovals: agUiApprovalPoster, translateMedia, legacyManifestNames: TOVU_LEGACY_MANIFEST_NAMES, createExecutionPort,
      selectedAgentWarning, nativeFolderPickerDeps, MESSAGE_CHANGE_DEPS: { isTerminalRunStatus }, publishMessages: (messages) => window.__tovuAssistantMessages = messages,
      resolveAssistantConversationTitle, defaultAssistantChatsPort, lookupOwnedConversation, assistantTitleKey: "Tovu assistant" },
  }, pane: {
    kit: { JiniChatProvider, ChatSettingsDialog, ConversationTitle, chat: { useT },
      PushToTalkMicButton: ({ onTranscript }) => <PushToTalkMicButton onTranscript={onTranscript} voicePort={getVoiceInputPort({ targetWindow: undefined })} />,
      ChatCleanupPanel: (props) => <ChatCleanupPanel {...props} cleanup={props.cleanup as ReturnType<typeof useDockChatCleanup>} />,
      ChatCleanupSelectionActions: (props) => <ChatCleanupSelectionActions {...props} cleanup={props.cleanup as ReturnType<typeof useDockChatCleanup>} /> },
    hooks: { useDockChatCleanup, useWiredAssistantSubagentsSettings },
    deps: { createAdminTypedAnswerPoster, createMidRunMessagePoster, fetch, baseUrl: "", onSecretRedacted: onTovuSecretRedacted,
      translateAiAssistant, voiceInputEnabled: VOICE_INPUT_ENABLED, skillInstallConfirmationHost: SKILL_INSTALL_CONFIRMATION_HOST, isDesktopAdmin,
      assistantTitleKey: "Tovu assistant", folderWindowNoteKey: "Folder window opened on the computer running Tovu", localCliDataAttribute: "data-tovu-local-cli" },
  },
});
