/**
 * @file Source digests for steps whose file text changed in a reviewed edit that changes no behavior
 * (2026-11-15, C3t: the deleted storage facades' imports were repointed; `MigrationStep`/`StorageKernel`
 * type names were rewritten). Refreshed for two later no-behavior edits: 72a2612a65 (2026-11-18)
 * moved `tableExists(kernel, table)` to `tableExists({ kernel, table })` in 0002, both 0011 steps and
 * 0012; 74dfdb7c38 (2026-11-19) moved 0006's SQLite table rebuild, unchanged, into its own function.
 * The ledger checksum in `checksums.ts` is what databases recorded and never
 * changes; `__tests__/checksums.test.ts` compares a step's source with the digest here when there is one,
 * else with its ledger checksum. A NEW step never gets an entry: it is pinned in `checksums.ts` only.
 */
// Reviewed 2026-11-30: 72a2612a65 only adapts tableExists arguments;
// 74dfdb7c38 extracts the same submission-table rebuild. SQL and ledger pins stay unchanged.
export const MIGRATION_SOURCE_DIGESTS: Readonly<Record<string, string>> = {
  "0001_post_search": "e4d853674cddc3112a53b904930aeb738a4b9e27ebc8c6570e548be896c256a1",
  "chat/0000_chat_baseline": "9b5a877d1b886d70c03debca509528d54e3f87056b1667e4a354a016ec0e2640",
  "0002_drop_empty_legacy_chat_tables": "1a62d1ef839c589368fc00632c05128fe610df4f749e80c74d08a3e0d06e1a80",
  "chat/0001_sqlite_chat_tables": "cc48f6b86abb2cf27fcac66001537874034b7df990298157491250a0e33bed47",
  "0003_coercion_json_as_json": "47fb97d6ab6fd995fc11923a4fe86faef8ecbd59f469a3150fa6041e92cc96a6",
  "0004_drop_unused_deployment_tables": "9ad307d22859e360c2445ca85cdaa6fb024ec55411805c2ca64bb332850bafe0",
  "0005_media_createdby": "f0d28b1d5ed27208a304f1eefb16dc6b5144287002caefc04666d07e0f0976cc",
  "0006_submission_ip_retention": "9e5c71a9683f2dfc3cb842328fb61cf3ad27d662db73763563c181d1b266dfc4",
  "0007_publish_backstop": "b7a04b3aa178c8f3b0a676007494f5b993e20325851ecaba69d2abc8561fe21b",
  "0008_posts_publish_at_featured_media": "fbc5d1390d1076eced95e22dbe26859d772542cd311ddd04a92f675bddbd7424",
  "0009_posts_author": "425a6661a8ac5f5b485480e03418de4ac8cf0355d53cb8e485f498b54df2c514",
  "chat/0003_active_run_index": "0535b8f1855cb3cc8a18de00ef6621d849e7786d7079b0e398701bc089f0c871",
  "chat/0002_durable_run_attempts": "395f6701feb9a38af656580e82245451e811ec160b68a31cc277f3b022e96584",
  "0010_members_credentials_revoked_at": "99caef82bf3a6144cb1d9287eafe046fb1ebf98a0888415e56e9a23829aa1b36",
  "0011_archive_legacy_commerce": "ffee7247aad7d1e10fdb7947df47a7a58cc815a7341988962f00417e6c829ca0",
  "0011_drop_empty_core_commerce_tables": "92286a106c8054387846d629f898e97b2cb45d4ddfc7d8cec91953de1dbb1d02",
  "0012_secrets_vault": "1728aa8596c23610df0afb18f4e25376d02bb4e1e8fc95aca204f386053872d7",
  "0013_unify_vault_credentials": "08b09ab64af23e6c93a0c641f215a00ed926c214cd9b36f590fa73b4215731ce",
  "0014_media_library": "1c541d58d2d081084f7bed8fc869b7d315a1d47116d6a6e41924846b7839bd16",
  "0015_document_blob_ownership": "c8e469b1fed3746714055ef1f20f555417ff6dca4f01ee4aa06c367861e44581",
  "0016_publish_destination_history": "3bfd96e463efa22d46105dc1d59451a6fdc57d799ca91b879a2651a07785272e",
  "0017_publish_history_kind": "a1b4c207c84cbcec9bcb4a509c729c41c18a7a31799dcc9bc117e83c4a15d66c",
  "0018_form_submission_remote_receipts": "cac8b35fc39b6d1074fd542d4de2c0c9719146e4e33516a56fcd4ed15c1a43cd",
  "0019_form_delivery_plans": "da6bbaf9880eabdc610d5c4d10084fb29a66d752ea2209a93fcc21341f66b0be",
  "0020_vault_api_connection_kind": "ff5bcc88f8d6d356fa9e8e08dd9d9d1f47ff4e29d47be4a58b96e85824a1c76f",
  "0021_site_consent_revisions": "c8608d85b71791cd1abb3be81ed7ea78c80626d129fa68ab986084350dcc6b7a",
  "0022_workspace_mcp_cascade": "d2e5e82239fc2ace3a3ff30c51e6fe0bdbfb495f2b0665285212bfe58dfd0b9f",
  "0023_mail_ledgers": "b57cb2c85cd417ec710ba2b156744d9b63380554f9424b3ed6aad618d08dd5d0",
  "0024_domain_bindings": "427c08cb6ca666075aad6687eb3eab992f0177719a49320360f23303f33fa6d9",
  "0025_mail_feedback_processed": "8eddf69795b8dffbbed368c3c920e477fa5b8ac93bf7068a5e661fc82894c3f7",
  "0026_domain_binding_version": "87a06d61300005f36f4615aef724d4961799179ba2119dd0676ec362e61e735e",
  "0027_search_index": "4b16018c16554283e58940e160e16e14d3ff2f1689bd946d1947e563f5e436fe",
  "0028_search_index_retired": "43934af411763d467532285d52de45f82b88a53e927d63c75a2a8eb201dca196",
  "0029_mail_activity_indexes": "c5024cd67d7328c7256374cd9a87342c9fe82ba0fc28667761f6bfee1137a93a",
  "0030_mail_suppression_admin": "7bc394075b42fc6df85ad7503966e63b9739eaa6e25c3106e6abccf311e93e4a",
  "0031_mail_activity_retention": "34a3a69636a6315e32ed0e90c9b304d768feebc88e92eac4bc1a2362f9984fcf",
  "0032_member_signup_email": "b05840f3a0d96ecbcfca2eb88c76bd550702e0e1ca460fd89fa6ed2c9bf27f93",
  "0033_mail_activity_message": "a6547dd263b087647fe51703442399762cf9262296372d38698290e2a8878f2b",
  "0034_member_auth": "57a7537625e5f52a73ae614af01f22e41f48a8d95457cf86939d45685446d967",
  "0035_member_external_identities": "647283191d553d4008ab8fabb49e17db785e0497ad1b37403be187d86ec066fc",
  "0036_publish_history_config_jsonb": "f826d0720debc5437cf6bc4e38e0f05317e1c002299b2d14db28a7caa1954d44",
  "0038_newsletter_sending_index": "c5aaf78981b12d5dad5d7ff63d55f22d9a046f58b95f73f2f7a96c04710f6f0c",
  "0037_media_source_metadata": "199e093a8c278e762c6fd2a5e414e9e407d38db5e244da26eb55f84287742ed7",
  "project/0000_project_vault": "ee97f787a75c80ecae7ae81f3c44efbd1eb7af0fb0444fa5d4894826f7cef749",
  "project/0001_project_credential_kinds": "16ed8285071bfdf81429f2fa65e826a4d62c60a850454e51aa3b76ec7731a4ce",
  "project/0002_site_key_attachments": "699eb9ceb9eab8899e5b03e47c53d394506a768bfe852b3be924b0f71f47f1f0",
  "0039_owner_recovery_codes": "1bb505a29324134616f6c5b288b6c5397e128ae95c88b2192e1a2e3457c48168",
  "0040_owner_mfa": "2fe8c021ea8b8c9aed7c7485046814edb96230261c0a5663deba6d9c47b1c0a9",
  "0041_owner_passkeys": "cc42a837b02b26b5fdf6b59a78c1a1408bb06ad3babfd06a32e075de72bef78a",
  "commerce/0000_catalog": "0a7af0f5b271bd1a7292ee59b065b694f099a9d948157557703936cc2bf5050f",
  "0042_optimistic_concurrency_versions": "288f23b1e534f6f4eaf726ada297ec37843b9bf83bafede609310f35a9d0c0b1",
};
