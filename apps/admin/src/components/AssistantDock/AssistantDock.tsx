import { useAgentFailureSurface } from "@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks";
import { adminFailureNow } from "@/lib/admin-error-options";
import "@jini-ai/chat/react/styles/chat-settings.css";
// Before the shell binding: its dock.css only adjusts these base rules.
import "@jini-ai/chat/react/styles/conversation-list.css";
import { bindAssistantDockShell } from "@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding";
import { ConversationTitle, JiniChatProvider, createMidRunMessagePoster, useChatSettingsDialog, useI18n, useT, type ChatPaneComposerHandle, type ChatPaneProps } from "@jini-ai/chat/react";
import { isTerminalRunStatus } from "@jini-ai/chat/core";
import { ChatCleanupPanel, ChatCleanupSelectionActions } from "@jini-ai/chat/react/chat-cleanup/ChatCleanupPanel";
import { ChatPaneWithAgentSettings } from "./ChatPaneWithAgentSettings";
import { ChatSettingsDialogWithCompaction } from "./ChatSettingsDialogWithCompaction";
import { useChatFolderPicker } from "./hooks/chat-folder-picker.hooks";
import { nativeFolderPickerDeps } from "../../features/fs-files/api/fs-files-api";
import { useChatDisplayPreferences } from "./chat-display-preferences.adapter";
import { useChatAgentPluginsPreference } from "./chat-agent-plugin-preferences.adapter";
import { useAssistantRuntimePreferencesPreference } from "./assistant-runtime-preferences.adapter";
import { PersonalMcpChatControl } from "../../features/ai-assistant/PersonalMcpChatControl";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { useDockAgentPermissions, useWiredAssistantSubagentsSettings } from "../../features/ai-assistant/hooks/use-admin-subagents.hooks";
import { lookupOwnedConversation } from "../../features/routines/use-conversation-deep-link";
import { defaultAssistantChatsPort, useDockChatCleanup, useSharedConversationRefreshSignal } from "../../hooks/assistant-chats-dependencies.hooks";
import { useDockRendererRegistry } from "./hooks/use-dock-renderer-registry.hooks";
import { useForkFromMessage } from "./hooks/fork-from-message.hooks";
import { agUiApprovalPoster } from "../../lib/assistant-transport-ag-ui";
import { useTovuDockExecution } from "../../hooks/use-tovu-execution-adapters.hooks";
import { selectedAgentWarning, isDesktopAdmin } from "../../features/settings/ai-agent-presentation";
import { useAdminBrowserAgentSettings } from "../../features/webmcp/browser-agent-settings.hooks";
import { useSkillInstall } from "../../features/skills/skills-host.hooks";
import { VOICE_INPUT_ENABLED } from "../../features/voice-input/voice-input-config";
import { useComposerVoiceInput } from "@jini-ai/voice/react";
import { createExecutionPort } from "../../lib/execution-settings";
import { useAssistantDockChrome, resolveAssistantConversationTitle, useChatsSeam } from "./hooks/dock-chrome.hooks";
import { useStopRunOnDockClose } from "./hooks/use-stop-run-on-dock-close.hooks";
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

function ChatPane(props: ChatPaneProps) {
  return <ChatPaneWithAgentSettings {...props} useI18nHook={useI18n} />;
}

/** Jini's composer voice hook, which owns the composer handle "Stop on exit" needs. */
const useDockComposerVoiceInput: typeof useComposerVoiceInput<ChatPaneComposerHandle> = function useDockComposerVoiceInput(...args) {
  const voiceInput = useComposerVoiceInput<ChatPaneComposerHandle>(...args);
  useStopRunOnDockClose({ composerHandle: voiceInput.composerHandle });
  return voiceInput;
};

const useHostAgentFailureSurface: typeof useAgentFailureSurface = (required, optional = {}) =>
  useAgentFailureSurface(required, { now: adminFailureNow, ...optional });

const DockShell = bindAssistantDockShell({
  state: {
    kit: { ChatPane }, hooks: {
      useDockRendererRegistry, useAdminBrowserAgentSettings, useChrome: useAssistantDockChrome, useChatDisplayPreferences,
      useChatAgentPlugins: useChatAgentPluginsPreference, useAssistantRuntimePreferences: useAssistantRuntimePreferencesPreference,
      useChatSettingsDialog, useDockAgentPermissions, useExecutionConfig, useDockExecutionPolicy: useTovuDockExecution, useByokRuntimeSeam,
      useLocalCliSelectionSeam, useChatsSeam, useAssistantTransport: useTovuAssistantTransport, useAttachmentUploaderSeam, useAttachmentValidatorSeam,
      useSkillInstall, useRuntimeAccess, useAgentsPlaceholder, useComposerCapabilitiesSeam, useDiscoverySelect: useComposerDiscoverySelect,
      useComposerVoiceInput: useDockComposerVoiceInput, useConversationRefreshSignal: useSharedConversationRefreshSignal, usePrewarm: useTovuLocalCliDaemonPrewarm, useDropBridge: useFolderDropBridge },
    deps: { agUiApprovals: agUiApprovalPoster, translateMedia, legacyManifestNames: TOVU_LEGACY_MANIFEST_NAMES, createExecutionPort,
      selectedAgentWarning, nativeFolderPickerDeps, MESSAGE_CHANGE_DEPS: { isTerminalRunStatus }, publishMessages: (messages) => window.__tovuAssistantMessages = messages,
      resolveAssistantConversationTitle, defaultAssistantChatsPort, lookupOwnedConversation, assistantTitleKey: "Tovu assistant" },
  }, pane: {
    kit: { JiniChatProvider, ChatSettingsDialog: ChatSettingsDialogWithCompaction, ConversationTitle, chat: { useT },
      PushToTalkMicButton: ({ onTranscript }) => <PushToTalkMicButton onTranscript={onTranscript} voicePort={getVoiceInputPort({ targetWindow: undefined })} />,
      ChatCleanupPanel: (props) => <ChatCleanupPanel {...props} cleanup={props.cleanup as ReturnType<typeof useDockChatCleanup>} />,
      ChatCleanupSelectionActions: (props) => <ChatCleanupSelectionActions {...props} cleanup={props.cleanup as ReturnType<typeof useDockChatCleanup>} /> },
    hooks: { useDockChatCleanup, useWiredAssistantSubagentsSettings },
    deps: { createAdminTypedAnswerPoster, createMidRunMessagePoster, fetch, baseUrl: "", onSecretRedacted: onTovuSecretRedacted,
      translateAiAssistant, voiceInputEnabled: VOICE_INPUT_ENABLED, skillInstallConfirmationHost: SKILL_INSTALL_CONFIRMATION_HOST, isDesktopAdmin,
      assistantTitleKey: "Tovu assistant", folderWindowNoteKey: "Folder window opened on the computer running Tovu", localCliDataAttribute: "data-tovu-local-cli" },
  },
}, { state: { hooks: { useAgentFailureSurface: useHostAgentFailureSurface, useNativeFolderPicker: useChatFolderPicker } } });

// Share one controller with the picker, deep links and transport. The shell forwards the fork prop in 0.7.16.
export function AssistantDock({ useChatsSeamHook = useChatsSeam, useForkFromMessageHook = useForkFromMessage, useAdminLocaleHook = useAdminLocale, ...props }: Parameters<typeof DockShell>[0] & { useChatsSeamHook?: typeof useChatsSeam; useForkFromMessageHook?: typeof useForkFromMessage; useAdminLocaleHook?: typeof useAdminLocale }) {
  const locale = useAdminLocaleHook();
  const chats = useChatsSeamHook({ override: props.useChats }, { principalId: props.principalId });
  const { error, ...fork } = useForkFromMessageHook({
    chats, principalId: props.principalId, port: defaultAssistantChatsPort,
    lookup: props.deepLinkPorts?.lookupConversation ?? lookupOwnedConversation,
  });
  return <>
    {error && <p className="chat-fork-notice" role="alert">{error}</p>}
    <DockShell {...props} {...fork} />
    <PersonalMcpChatControl t={(key) => translateAiAssistant({ locale, key })} />
  </>;
}
