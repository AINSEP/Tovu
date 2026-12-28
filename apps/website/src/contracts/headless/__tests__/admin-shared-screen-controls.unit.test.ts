import assert from "node:assert/strict";
import test from "node:test";
import { directPageAction } from "../index.js";

const click = (handle: string) => directPageAction({ capabilityId: "page.click", input: { handle } });

test("ordinary controls on the shared admin screens click without a card", () => {
  const handles = [
    "widgets-add-new", "widget-instance-save", "widgets-row-abc-edit", "widgets-trash",
    "taxonomy-new-toggle", "taxonomy-new-submit", "taxonomy-term-abc-menu", "term-detail-rename-save",
    "roles-tab-policies", "roles-create-submit", "roles-row-abc-menu", "roles-row-abc-menu-item-rename",
    "forms-new", "form-editor-save", "form-fields-add", "comments-settings-save", "redirects-create-submit",
    "seo-tab-sitemap", "seo-save-settings", "email-template-save", "workspace-save",
    "database-filter-apply", "media-search", "media-edit-save", "settings-language",
    "deployment-tab-history", "source-control-tab-providers", "sites-home-settings-open",
    "sites-export-static-choose", "sites-export-static-all", "sites-export-static-theme-basic",
  ];
  assert.deepEqual(handles.filter(handle => !click(handle)), []);
});

test("controls that delete, send, publish or grant on the shared admin screens keep the card", () => {
  const handles = [
    "media-edit-delete", "comments-purge-confirm", "forms-delete-confirm", "form-submission-delete-confirm-confirm",
    "redirects-delete-confirm", "roles-delete-role-confirm", "roles-remove-permission-confirm",
    "taxonomy-delete-term-confirm", "widgets-trash-confirm", "widgets-row-abc-trash",
    "roles-row-abc-menu-item-delete", "forms-row-abc-menu-item-trash", "comments-row-abc-menu-item-purge",
    "term-merge-execute", "database-migrate-confirm", "database-migrate-execute", "lifecycle-confirm",
    "email-capture-clear-confirm-confirm", "email-blocked-0-remove", "consent-publish",
    "import-export-git-backup-push", "media-providers-save", "security-access-tokens-add-custom-save",
    "policy-permission-form-abc-add", "widget-region-placement-abc-remove", "email-template-trash",
  ];
  assert.deepEqual(handles.filter(click), []);
});
