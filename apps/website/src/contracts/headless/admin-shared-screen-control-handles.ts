// Reviewed controls of the shared admin screens. They navigate, filter, fill a field, copy, save an
// edit that can be changed back, or only open a dialog. Controls that delete, remove, purge, trash,
// send, publish, pay, replace a secret or grant a permission are left out, so they keep the card.
// A dialog's own buttons are `<dialog>-confirm` and `<dialog>-cancel`; only cancel is listed here.
export const SHARED_SCREEN_DIRECT_CONTROLS: readonly (string | RegExp)[] = [
  // Tabs, view switches and preview widths change what is on screen only.
  /^(?:media|consent|seo|form|roles|library|import-export|security|providers|ai-assistant-visitor)-tab-[a-z0-9-]+$/,
  /^(?:page-view|menu-mode|post-settings-tab|email-template-view)-[a-z0-9-]+$/,
  /^(?:email-template-preview-width|page-preview-width)-[a-z0-9-]+$/,
  'security-access-tokens-category-filter', /^security-access-tokens-category-[a-z0-9-]+$/,
  /^deployment-tab-[a-z0-9-]+$/, 'source-control-tab-providers',

  // Sites: opening the settings dialog, and choosing what a static download holds.
  'sites-home-settings-open', 'sites-export-static', 'sites-export-static-choose', 'sites-export-static-all',
  /^sites-export-static-theme-[a-z0-9-]+$/,

  // Cancel closes a dialog without doing its action.
  /^(?:comments-purge|forms-delete|form-submission-delete-confirm|form-editor-leave-confirm|form-editor-reload-confirm)-cancel$/,
  /^(?:redirects-delete|roles-delete-role|roles-delete-policy|roles-remove-permission|taxonomy-delete-term|taxonomy-delete-taxonomy)-cancel$/,
  /^(?:email-capture-clear-confirm|email-template-trash|widgets-trash|lifecycle-confirm|sites-local-confirm|media-edit-delete)-cancel$/,
  'edit-fields-cancel', 'new-content-type-cancel', 'lifecycle-cancel', 'media-edit-cancel', 'media-edit-close',
  'form-field-attrs-cancel', 'import-export-git-backup-cancel', 'security-access-tokens-add-custom-cancel',

  // Row menus and the items that edit, view or copy. Delete and trash items are not listed.
  /^(?:comments|forms|redirects|roles|policies|collections|collection-entries|widgets|media|posts|pages|taxonomy)-(?:row|item|menu)-[a-z0-9-]+-menu$/,
  /^taxonomy-term-[a-z0-9-]+-menu$/,
  /^(?:comments|forms|redirects|roles|policies|collections|collection-entries|widgets|media|posts|pages|taxonomy)-(?:row|item|menu|term)-[a-z0-9-]+-menu-item-(?:edit|rename|details|download|preview|edit-fields|pause|resume|spam)$/,
  /^(?:forms|widgets|posts|pages|media-item)-(?:row-)?[a-z0-9-]+-(?:edit|view-live|expand)$/,
  /^collections-row-[a-z0-9-]+-(?:entries|copy-embed)$/,
  /^widget-regions-row-[a-z0-9-]+-(?:key|manage)$/,
  /^redirects-row-[a-z0-9-]+-load-hits$/,
  /^trash-row-[a-z0-9-]+-select$/,

  // Comments, redirects and roles.
  'comments-load-more', 'comments-status-filter', /^comments-settings-[a-z0-9-]+$/,
  /^redirects-create-(?:from-pattern|match-type|status-code|submit|to-target)$/,
  'redirects-import-fields-info', 'redirects-import-json', 'redirects-import-submit',
  'roles-create-name', 'roles-create-submit', 'policies-create-name', 'policies-create-description', 'policies-create-submit',
  /^(?:roles|policies)-row-[a-z0-9-]+-(?:rename-name|rename-description|save|cancel)$/,

  // Forms and their field editor. Field removal is not listed.
  'forms-header', 'forms-new', 'form-editor-back', 'form-editor-header', 'form-editor-name', 'form-editor-slug',
  'form-editor-save', 'form-editor-status-toggle', 'form-submission-back', 'form-submission-delete',
  'form-submissions-load-more', 'form-fields-add', 'form-fields-table', 'form-field-options-add',
  'form-field-attrs-add-row', 'form-field-attrs-classname', 'form-field-attrs-dialog', 'form-field-attrs-save',
  /^form-field-settings(?:-[a-z0-9-]+)?$/,
  /^form-field-[a-z0-9-]+-(?:attributes|id|label|max-length|type)$/,
  /^form-field-attrs-row-[a-z0-9-]+-(?:name|value)$/, /^form-field-option-[a-z0-9-]+-label$/,

  // Collections. Field removal and lifecycle changes are not listed.
  'collections-header', 'collections-new', 'collection-entries-breadcrumb', 'collection-entries-header',
  'collection-entries-new', 'edit-fields-dialog', 'edit-fields-submit', 'edit-fields-add-field',
  'new-content-type-add-field', 'new-content-type-dialog', 'new-content-type-key', 'new-content-type-label',
  'new-content-type-submit', /^(?:ct-field|ct-edit-field)-[a-z0-9-]*(?:kind|name|queryable|required)$/,

  // Media and documents. Delete and replace are not listed.
  'media-header', 'media-search', 'media-upload-submit', 'media-providers-reload',
  /^media-choose-[a-z0-9-]+$/, 'media-edit-dialog', 'media-edit-panel', 'media-edit-save',
  /^media-edit-(?:alt|caption|credit|css-class|height|html-attributes|slug|title|width)$/,
  /^media-edit-copy-[a-z0-9-]+$/,
  'alt', 'caption', 'credit', 'css-class', 'height', 'html-attributes', 'slug', 'title', 'width',
  'library-upload-documents', 'library-view-documents',

  // Menus, taxonomy and terms. Merging terms is not listed: it cannot be undone.
  'menu-html-source', 'menu-editor-actions', 'menu-editor-back', 'menu-editor-copy-html-embed',
  'menu-editor-header', 'menu-editor-save',
  'taxonomy-header', 'taxonomy-new-hierarchical', 'taxonomy-new-name', 'taxonomy-new-submit', 'taxonomy-new-toggle',
  'taxonomy-delete-term', 'taxonomy-delete-taxonomy',
  /^taxonomy-new-term-[a-z0-9-]+-(?:open|parent|submit)$/,
  'term-detail-rename', 'term-detail-rename-save', 'term-merge-target', 'term-merge-plan',
  /^term-picker-(?:add-term|new-term|open-new-term)-[a-z0-9-]+$/, 'term-picker-save',

  // Widgets. Removing a placement is not listed.
  /^widget-instance-(?:back|header|save|config|title)$/,
  /^widget-region-(?:add|editor-back|editor-header|editor-save)$/,
  /^widget-regions-(?:back|bind|header|new-key)$/,
  /^widget-region-placement-[a-z0-9-]+-(?:enabled|move-down|move-up)$/,
  'widgets-add-new', 'widgets-create-type', 'widgets-regions-link', 'widgets-trash',

  // SEO, content analysis and observability.
  /^seo-(?:default|entry)-[a-z0-9-]+$/, /^seo-sitemap(?:-[a-z0-9-]+)?$/, 'seo-per-entry', 'seo-save-settings',
  'seo-regenerate-sitemap', 'seo-title-template', 'seo-twitter-site', 'seo-view-sitemap', 'content-analysis-analyze',
  'observability-header', 'observability-status', 'observability-run-self-test', 'observability-errors-list',
  'observability-errors-refresh', 'observability-otel-docs-link',

  // Database timeline. The migration confirm and execute steps are not listed.
  /^database-filter-[a-z0-9-]+$/, 'database-migrate-plan', 'database-migrate-reset', 'database-timeline-load-more',

  // Email. Unblocking an address, clearing captured mail and sending are not listed.
  'email-activity-more', 'email-activity-outcome', 'email-activity-recipient', /^email-activity-[0-9]+-details$/,
  'email-blocked-more', 'email-blocked-search', 'email-removal-reason', 'email-capture-clear',
  'email-sender-email', 'email-sender-name', 'email-sender-save', 'email-dns-check',
  /^email-dns-[0-9]+-copy-(?:host|value)$/,
  'email-template-actions', 'email-template-back', 'email-template-header', 'email-template-html',
  'email-template-mode-sent', 'email-template-name', 'email-template-preview', 'email-template-rename',
  'email-template-rename-name', 'email-template-save', 'email-templates-new',

  // Settings, identity, workspace, sites, import/export and assistant panels.
  /^settings-(?:ai-agent|instructions|language|memory|notifications|privacy|interface-[a-z0-9-]+)$/,
  /^app-identity-(?:icon|name|pick-icon|save|web-address)$/,
  'workspace-name', 'workspace-save', 'workspace-slug',
  'sites-created-notice', 'sites-empty', 'sites-empty-new-site',
  'import-export-git-backup-again', 'import-export-git-backup-card', 'import-export-git-backup-commit-link',
  'import-export-git-backup-connection', 'import-export-git-backup-plan',
  'import-export-git-backup-source-control-link', 'import-export-static-link',
  'ai-assistant-admin-dock-toggle', 'ai-assistant-daemon-check-status', 'ai-assistant-daemon-restart',
  /^ai-assistant-visitor-(?:enable|widget|widget-info|key-info|tools-info|tools-reset)$/,
  'assistant-subagents-indicator', 'chat-transcript',

  // Provider and credential screens: browsing only. Saving a token is not listed.
  'providers-header', 'security-header', 'security-access-tokens', 'security-access-tokens-search',
  'security-access-tokens-load-error', 'security-other-credentials-load-error',
  'security-access-tokens-add-custom-provider', 'security-access-tokens-add-custom-dialog',

  // Plugin package file browser and external tool picker: looking, searching and selecting.
  /^plugin-file-[a-z0-9-]+-(?:select|toggle)$/,
  /^mcp-server-[a-z0-9-]+-(?:description-toggle|tools-modal-close)$/,
];
