import { SHARED_SCREEN_DIRECT_CONTROLS } from './admin-shared-screen-control-handles.js';

// Review the event handler and any shared dialog's final action when adding a handle.
// Unknown handles keep the card. Row patterns enumerate the reviewed actions explicitly.
const DIRECT_CONTROLS: readonly (string | RegExp)[] = [
  ...SHARED_SCREEN_DIRECT_CONTROLS,
  /* Behavior-reviewed plugin-add controls: input/disclosure/cancel or installation that stays off.
   * Do not add destructive or publish controls here, including their final confirmation buttons. */
  // Plugin pickers and previews change local form state. The skills installer refuses collisions.
  /^plugins-row-[a-z0-9-]+-(?:details|inspect|settings|remove-cancel)$/,
  /^agent-plugin-row-[a-z0-9-]+-(?:details|inspect|manage|update|update-choose|update-choose-folder|update-replace|update-file-input|update-folder-input|update-dropzone|disable-cancel|remove-cancel)$/,
  /^plugins-tab-(?:installed|downloaded|add|marketplace)$/,
  'agent-plugins-marketplace-spec-link', 'agent-plugins-spec-link',
  'plugins-install-advanced', 'plugins-install-folder', 'plugins-install-folder-upload',
  'plugins-install-folder-input', 'plugins-install-zip-input', 'plugins-install-dropzone',
  'plugins-install-zip', 'plugins-install-replace', 'plugins-install-preview', 'plugins-install-cancel',
  'agent-plugin-add-choose', 'agent-plugin-add-choose-folder', 'agent-plugin-add-replace',
  'agent-plugin-add-url', 'agent-plugin-add-from-url', 'agent-plugin-add-dropzone',
  'agent-plugin-add-file-input', 'agent-plugin-add-folder-input',
  'skills-add-url-input', 'skills-add-url', 'skills-add-files', 'skills-add-folder',
  'skills-add-files-input', 'skills-add-folder-input', 'skills-install-cancel', 'skills-install-confirm',
  // Post/page editor: view switches, preview size and saving delete nothing, and the save tools
  // already run without a card. Publish and delete buttons stay out.
  // The editor's Delete and Convert buttons only open a dialog. The dialog submits the mutation.
  /^(?:post|page)-(?:actions|header|back-to-list|title|slug|status|template-choice|view-live|save|delete)$/,
  /^(?:post|page)-(?:delete-confirm|save-unchanged-confirm)-cancel$/,
  /^(?:post|page)-save-unchanged-confirm-confirm$/,
  /^post-view-(?:edit|preview|template)$/, /^page-view-(?:preview|html|interactive)$/,
  /^(?:post|page)-preview-(?:width-(?:desktop|tablet|mobile)|expand)$/,
  /^(?:post|page)-(?:version-conflict|version-conflict-dismiss|autosave-recovery|autosave-stale)$/,
  'page-save-unchanged-confirm', 'page-convert-to-html', 'page-convert-to-html-confirm-cancel', 'page-html-source',
  'page-external-change', 'page-external-change-keep-edits',
  'post-save-unchanged-confirm', 'post-body', 'post-editor-shell', 'post-settings-open', 'post-settings-done', 'post-author',
  'post-featured', 'post-publish-at', 'post-show-author', 'post-slug-collision-warning', 'post-override-theme-page',
  'pages-tab-bar', 'pages-tab-mine', 'pages-tab-theme',
  'pages-new', 'pages-new-empty', 'posts-new', 'posts-new-empty',
  'posts-delete-cancel', 'pages-delete-cancel',
  /^pages-row-[a-z0-9-]+-(?:edit|view-live|menu)$/,
  /^trash-row-[a-z0-9-]+-select$/,
  'trash-load-more', 'trash-refresh', 'trash-select-all', 'trash-coverage-info', 'trash-purge', 'trash-purge-confirm-cancel',
  'post-cover-add', 'post-cover-change', 'post-cover-remove', 'post-cover-hide-in-body', 'post-cover-hide-in-body-info',
  // Dashboard publishing opens the planner; only its final action sends changes to the live site.
  'dashboard-all-posts', 'dashboard-change-theme', 'dashboard-recent-toggle', 'dashboard-view-site',
  'dashboard-password-banner', 'dashboard-password-banner-change', 'dashboard-password-banner-dismiss',
  'dashboard-site-key-banner', 'dashboard-publish-content', 'dashboard-publish-content-cancel',
  'dashboard-publish-content-peer', 'dashboard-publish-content-plan', 'dashboard-publish-content-select-all',
  'dashboard-publish-content-overwrite-all', 'dashboard-publish-content-up-to-date',
  /^publish-section-(?:posts|pages|forms)$/,
  'media-upload-open', 'media-upload-toolbar', 'media-upload-file', 'media-upload-alt',
  'media-grid-size', 'media-order-by', 'media-lightbox-close', 'media-lightbox-prev', 'media-lightbox-next',
  'media-load-more', 'media-purge-cancel', 'email-test-to',
  // Theme and admin-theme browsing changes the visible panel or admin chrome only.
  /^themes-card-[a-z0-9-]+-(?:preview|explore|menu)$/,
  /^theme-page-row-[a-z0-9-]+-(?:edit|view-live|menu)$/,
  /^themes-held-back-[a-z0-9-]+-check$/,
  /^theme-explore-file-[a-z0-9-]+-menu$/,
  // View-only: show the file list, open and close the full screen preview.
  // The former protected entry said, "View toggles with no earlier entry: listed here so they keep the approval they already needed."
  // The direct entries already existed. The duplicate protected entry won because it was checked first.
  'theme-explore-file-list-toggle', 'theme-explore-fullscreen-open', 'theme-explore-fullscreen-close',
  /^theme-explore-group-(?:page|partial|style|script|config|asset|other)$/,
  /^admin-themes-(?:scheme|card)-[a-z0-9-]+$/,
  'themes-view-site', 'themes-rescan', 'theme-page-details-close', 'theme-page-details-dialog',
  'theme-page-details-collision-open',
  'theme-explore-reset-file-cancel', 'theme-explore-rename-page-cancel', 'theme-explore-delete-file-cancel',
  'themes-delete-theme-cancel', 'themes-restore-held-back-cancel',
  // Site forms and disclosure. The submit controls with their own approval are listed below.
  'sites-dir-override-notice', 'sites-pending-activation', 'sites-process-notices', 'sites-switching-disabled',
  'sites-create-database', 'sites-create-name', 'sites-create-cancel', 'sites-create-admin-login-info',
  'sites-create-form', 'sites-export-info', 'sites-export-static', 'sites-import-info',
  'sites-import-archive-form', 'sites-import-file-remove', 'sites-import-file-choose', 'sites-import-link',
  'sites-import-live-form', 'sites-import-live-address', 'sites-import-live-desktop',
  'sites-import-open', 'sites-import-owner-form',
  // Comparing two copies and picking a side write nothing. Applying and trashing are listed below.
  'sites-import-update-copy', 'sites-import-make-new', 'sites-import-update-refresh',
  /^sites-import-update-conflict-[a-z0-9-]+-(?:mine|theirs)$/,
  /^sites-export-[1-9][0-9]*-(?:copy|download)$/,
  /^sites-import-[1-9][0-9]*-(?:finish|open)$/,
  /^sites-tab-(?:all|new|trash)$/,
  'ai-assistant-visitor-test-key-info', 'ai-assistant-visitor-save-key-info', 'ai-assistant-visitor-provider',
  'admin-ui-tab-theme', 'admin-ui-tab-appearance', 'source-control-header', 'load-try-again',
  'orders', 'products', 'subscriptions', 'billing', 'activity-log', 'newsletter',
  'entry-insert-widget', 'entry-body', 'settings-mcp-server',
];

const PROTECTED_CONTROLS: readonly (string | RegExp)[] = [
  // The same install control can replace an installed package when the replace option is checked.
  'plugins-install-confirm', 'agent-plugin-add-install',
  /^plugins-row-[a-z0-9-]+-remove-confirm$/,
  /^agent-plugin-row-[a-z0-9-]+-(?:enable|enabled|remove|uninstall|update-install|disable-confirm|remove-confirm)$/,
  'dashboard-publish-content-confirm', 'email-test-send', 'media-purge', 'media-purge-confirm',
  'posts-delete', 'posts-delete-confirm', 'pages-delete', 'pages-delete-confirm',
  'trash-restore', 'trash-purge-confirm', 'trash-purge-confirm-confirm',
  /^(?:post|page)-(?:publish|delete-confirm-confirm|version-conflict-(?:overwrite|load-latest)|autosave-(?:discard|restore))$/,
  'page-delete-confirm', 'post-delete-confirm', 'page-external-change-load-latest', 'page-convert-to-html-confirm', 'page-convert-to-html-confirm-confirm',
  /^theme-page-row-[a-z0-9-]+-publish$/, /^themes-card-[a-z0-9-]+-activate$/,
  /^themes-held-back-[a-z0-9-]+-restore$/,
  'themes-disable', 'themes-delete-theme', 'themes-delete-theme-confirm', 'themes-restore-held-back', 'themes-restore-held-back-confirm',
  'theme-explore-save-original', 'theme-explore-reset-file', 'theme-explore-reset-file-confirm',
  'theme-explore-rename-page', 'theme-explore-rename-page-confirm', 'theme-explore-delete-file', 'theme-explore-delete-file-confirm',
  // Preserve the existing secret, provider, folder and restore confirmations.
  /^sites-create-token-[a-z0-9-]+$/,
  'sites-create-submit', 'sites-create-admin-password', 'sites-create-admin-password-reveal',
  'sites-import-update-apply', 'sites-import-update-confirm', 'sites-import-update-trash',
  /^sites-import-update-removed-[a-z0-9-]+$/,
  'sites-import-start', 'sites-import-owner-submit', 'sites-import-live-start', 'sites-export-create',
  /^sites-export-[1-9][0-9]*-revoke$/,
  'ai-assistant-admin-byok-migration', 'ai-assistant-admin-byok-save-key', 'ai-assistant-admin-byok-save-settings',
  'ai-assistant-visitor-test-key', 'ai-assistant-visitor-save-key', 'ai-assistant-visitor-save-settings',
];

function matches({ handle, controls }: { handle: string; controls: readonly (string | RegExp)[] }): boolean {
  return controls.some(control => typeof control === 'string' ? control === handle : control.test(handle));
}

export function adminControlApproval({ handle }: { handle: unknown }): 'direct' | 'protected' | undefined {
  if (typeof handle !== 'string' || !/^[a-z0-9-]+$/.test(handle)) return undefined;
  if (matches({ handle, controls: PROTECTED_CONTROLS })) return 'protected';
  if (matches({ handle, controls: DIRECT_CONTROLS })) return 'direct';
  return undefined;
}
