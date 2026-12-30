/**
 * @file Pinned checksums, one per migration id (ADR-066 §3). The runner records these and compares
 * them with the ledger; `__tests__/checksums.test.ts` re-derives each from the step's sources, so an
 * edit to a shipped step goes red instead of silently differing between databases.
 *
 * - `0000_legacy_baseline`: sha256 of the frozen drizzle chain's (tag, file hash) list and the
 *   Postgres baseline statements (`legacyBaselineChecksum()`).
 * - Every later step: sha256 of its `NNNN_name.ts` source with comments removed and whitespace
 *   collapsed (the test's `sourceChecksum`). Chat steps are keyed `chat/NNNN_name` (their file under
 *   `chat/`). Pinned, not computed at runtime: dev runs the `.ts`
 *   through tsx and production runs tsc output, which would hash differently.
 *
 * Add new ids with `UPDATE_MIGRATION_CHECKSUMS=1`; the updater never changes an existing one.
 */
export const MIGRATION_CHECKSUMS: Readonly<Record<string, string>> = {
  "0000_legacy_baseline": "2dc785cd1a16b371ac1cc8f6798c688d3c2e0a9a489c54535ef1cf8ca324e714",
  "0001_post_search": "234ca1fdbacd2462582ef55c551f4b5046236384b6e90f799d95fecb944e6795",
  "chat/0000_chat_baseline": "d7673b2b2ac8af992a396b375fa38da8ffbf852285c772016dc47c82d66d17a9",
  "0002_drop_empty_legacy_chat_tables": "1e33d7ab4ba950fcfa5c8fdb86d312a571f5e88c2d043e603970ad2914a7583b",
  "chat/0001_sqlite_chat_tables": "6ab892750dcd9201f17bd05df3f3f69f84a6342d54647984d6c834dd7d5d164f",
  "0003_coercion_json_as_json": "1135e06ed42097731f6ef16c2c4d826b0b23a171640e50df96517136876e99cf",
  "0004_drop_unused_deployment_tables": "315701db702123c69de2b4f56497b191b1245f326fa6fdd2beabc01550838b3c",
  "0005_media_createdby": "81cefae555b8d577076fcc3adb42ff50be82935d4e76ed13042f9475f3346c5a",
  "0006_submission_ip_retention": "46d094a528ef15a53db38f942c1984194e203afaae931da2c1e8ce61d07f89e7",
  "0007_publish_backstop": "2cb8d296d59a3b5c68cd66d995b8a36c6e5221cabe592e7ffb8a7fc4fabbfc5d",
  "0008_posts_publish_at_featured_media": "8e8c5e9e817d50991eb5ec93bcaf6f947f6626b207774da00587c06efc4eb149",
  "0009_posts_author": "d1459a9e838af891cfb4feafab4a989b5a5e712885656668047b472841438cd2",
  "chat/0003_active_run_index": "8655b54d8d75d7b316c83c634bdcbeb7f6c8c06a3c3c63d11cba8879a47b8bd0",
  "chat/0002_durable_run_attempts": "c5737dcb73f4c5711ad44db8531e268551c0b7c94f219dee609539138acd9414",
  "0010_members_credentials_revoked_at": "51b21e04877cf8293e02af18121767ea6b95b7ada284e6d82468f93be607e571",
  "0011_archive_legacy_commerce": "9285bd7e510617f03e3aca422c32e7094312a65d64481411a1a78af37899a7ac",
  "0011_drop_empty_core_commerce_tables": "047fc0b89a63c6a42a82e63d3e6d5f5065be0359a99e8740779ef794a4b0b9ad",
  "0012_secrets_vault": "8d01ea77b29f63e6dc3a0a41ee22d71f364dbeaad70083572a190382d9c20d16",
  "0013_unify_vault_credentials": "c5f2e8abb16c9cd25b505c7968e882a5ce0c2ff5165a5f16777b1b920bd18ab9",
  "0014_media_library": "579fe4c08722557d03a91faf7126d4215f43dd0c4fb892e4d4817dc5a3e5af11",
  "0015_document_blob_ownership": "d0c2253051a23d3d788c2b12868cb3a42272bb0cf26f8ddf96b00d76f4fc3a51",
  "0016_publish_destination_history": "2b400f28186beb7ace8845629523cf6a42fdcf1685f4694b4035a6603554d93b",
  "0017_publish_history_kind": "283a3c719013f6d7489b0d75abf7e98d8f1f097ac00928a6d6b13313d9a33b70",
  "0018_form_submission_remote_receipts": "0dcd48feebad2a61c5dad7faa6925c93f264654b4430bbf6e4a8f2a63df0679c",
  "0019_form_delivery_plans": "77551d3bffd03981c82bbe488f9554fada2366434287ca50e56276a785ec5a66",
  "0020_vault_api_connection_kind": "daab33d39387598f9967109e44fa6edaa3cc5879cbcaa3638f1d793755ff02f5",
  "0021_site_consent_revisions": "29797f0c56ff957d30bd723a38eb4a8a8047f4db723d7a8ddb18026ffedae820",
  "0022_workspace_mcp_cascade": "f467936254b564a808247e7f56cadf2d89724d36a6f863e966aa8b0ce58f787d",
  "0023_mail_ledgers": "abfddfb661663c537d23b2c3ebd84c0cf06f6bc7a1948fcbbff25d60c3505319",
  "0024_domain_bindings": "cea288e4c976a8ddb3d504639671ce802dbe025762c5543964821be62244a791",
  "0025_mail_feedback_processed": "296fe07516f30c5404dc2147293bd498d84214c419902322995096212daea75b",
  "0026_domain_binding_version": "c21e7bc7eadfed3163cf4fb3c40a7b36a3b20ba3b6a72b86e55f1095a4ccf671",
  "0027_search_index": "fb9ef990445cbc825ca90e1bd5e60aed5874b23a962e40e74a86041a120116e7",
  "0028_search_index_retired": "f996ef75e19887474111b1d8d75d5f5e051786ff21e1a4d1f6a4d5bc418c5b54",
  "0029_mail_activity_indexes": "25d2c17ae98790635739b8de1a7c654a21f9401a5c2e6b4578a72b733d459482",
  "0030_mail_suppression_admin": "c20e15d2f7965eed4cb580daa0eaa066f8ae5f70a1bfc5e99d55c4108e0f0381",
  "0031_mail_activity_retention": "164f0f2db8b390a0aabd7c5ef12c7c24ba32d02d57e16719f57e5181a9d29608",
  "0032_member_signup_email": "3560fb4543e01863f5c6f5794311111dda9a6a1f856f9f0e31d5e4c2820098cc",
  "0033_mail_activity_message": "1f23854e73deab75ef484a402590a625c9986f90a43e50a4bd9422b88f530c79",
  "0034_member_auth": "403f34c611a2c9201ce2c858f5487b9769f4ff5996692bc50a2bd24bc89825b0",
  "0035_member_external_identities": "a60c087db621fd381f864b39ab9431284b7f2fb746ab03a6582321e64df5845f",
  "0036_publish_history_config_jsonb": "8bcb63861c14baba193a5755a3815ffab6bfdc1a6f353a95b5be6c3a34f605bc",
  "0038_newsletter_sending_index": "2953d66f25a2b8f30bf8c74a9884a9b0cf5465b4847b0820aff0044f3a52a98c",
  "0037_media_source_metadata": "46eef246db5cb1266df6411a4099cdc6f258b404a6f488e196b826e7a8670d61",
  "project/0000_project_vault": "c6206893120f96b25319cc2568584b1d12a52f29366923be7fc89da7e7672154",
  "project/0001_project_credential_kinds": "08e2740b64e8316ac8b53af08494c53d5954d834806dee4e7df2411998bf547f",
  "project/0002_site_key_attachments": "5ddcf07dfaf428543682569901d65167803a98f1c3f2049d9f44c0bf50e3c6ea",
  "0039_owner_recovery_codes": "6c639b1d746ab6aff9a18dc9ecbe2ec086e9e967acc1fe5bb704ec0d296f242f",
  "0040_owner_mfa": "069ad71da2b69d001c82446cdc56e5c105b4f59ce38a87814807a6c4c793bb29",
  "0041_owner_passkeys": "df042694218e9c1b82b69f5969c4fa63545d0e52511300f97326906d494ea20d",
  "commerce/0000_catalog": "56fecf3aebb6e372ae017a51fb678c357bbe8ac2272f7da91768441c444330d6",
  "0042_optimistic_concurrency_versions": "d1760220186d4de4a528bbadb1123548d51490f26b8e8b60bb0c17e6e2beb50b",
  "0043_webhook_subscription_creator_kind": "e5acaafff22bfc4f7747139e2c7cf2c20b71ffaa31c15e634392cd485b1029ce",
  "0044_agent_pause_creator_kind": "532d51463fafb6f9edbb79f0b027106f31fae854ef47d4284e1e7ab80c5d9fc8",
  "0045_media_captions": "1ee6820db03385b6df3539815f4caf035d30aced21148ec0b8b3e9e897697944",
  "0046_media_description": "3f7d0d70e20a881b7267a2ff6dd05d13670b2235c5dc1d7ff79061fd5feb45b1",
  "0047_change_set_actor_kind": "576afd8e38e34e4b5b4f06d2aca407fec3767bd3984516db33d327b0b20a6887",
  "chat/0049_scrub_assistant_chat_titles": "8758a15c470d39216ed508381e2484b9291b5d1161f259b45bdc3e0d73ded55f",
  "chat/0004_chat_pinned": "4021777ec3533f459aaa740d88002011a49a3523f08f07b2d289f17160d69188",
  "0048_blob_gc_journal": "384f2a2a45628fdb04a6479c49b910f5b576fd74c73d607475f01eab6aac0293",
  "0050_ledger_actor_kind": "8451263a8850109e6257deb1e29bd681aceacbacd55e3413c5c75fae0522dda9",
  "0051_postgres_bigint_counters": "27b00e9c618d22af173fdc6c9b31ec744eb5b8d861ddfc8b1d388379c94c548e",
  "0052_personal_execution_providers": "bdd6f9ddb44f605206dbfd1d67363cc5a49a4cb4eae3368ae60919c1c581f6c2",
  "0052_mail_send_ledger_error_message": "e5b715387d9cbf6da50c39bd75e4f8a9968b5b186f8f225ccc9b02d85a173cdc",
  "0053_personal_byok_harness": "3307e349fea7a03df4e8a98cfffabca33b004679db43878e84b8b041e4bf41e9",
};
