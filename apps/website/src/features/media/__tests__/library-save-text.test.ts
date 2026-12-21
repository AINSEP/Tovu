import { AttachmentRejectedError } from "@jini-ai/daemon/http";
import { refuseUnexpectedKeys } from "@jini-ai/core";
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { buildMediaRegistrations, MAX_DOCUMENT_BYTES } from '@jini-ai/cms/media';
import { buildLibrarySaveAttachmentTool } from '@jini-ai/cms/media/site/library-save-attachment';
import { createDocumentArchiveReader } from '@jini-ai/cms/media/site/document-archive';
import * as yauzl from 'yauzl';
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from '@jini-ai/agent-plugins/lifecycle/yauzl';
import { libraryContext, libraryFixture } from './library.fixture.js';
import { buildToolCatalogQuery } from '#src/assistant/tool-catalog-query';
import { buildFilesCopyAgentToolCatalog } from '@jini-ai/cms/asset-transfer/copy-tool';
import { ASSET_SOURCE_SCHEMA } from '#src/features/asset-transfer/asset-sources';
import { FS_FILES_READ_PERMISSION } from '@jini-ai/cms/fs-files/agent-tools';
const filesCopyAgentToolCatalog = buildFilesCopyAgentToolCatalog({ sourceSchema: ASSET_SOURCE_SCHEMA, fsReadPermission: FS_FILES_READ_PERMISSION });
/** Host binding: the installed yauzl SDK + agent-plugins streaming reader back the document archive guard. */
const documentArchiveDeps = { yauzl: yauzl as unknown as YauzlPort, createArchiveReader: createYauzlAgentPluginArchiveReader };

/** Generated documents must never consult attachments, even before the attachment store is ready. */
function harness() {
  const { deps: routeDeps, deny } = libraryFixture();
  const deps = { ...routeDeps, createHash };
  const unexpected = () => { throw new Error('generated text must not access attachments'); };
  const tool = buildLibrarySaveAttachmentTool({ deps: { ...deps, refuseUnexpectedKeys: (input, allowed) => refuseUnexpectedKeys({ input, allowed }) }, getStore: unexpected, getMessageAttachmentRefs: unexpected, readFile: unexpected, archiveReader: createDocumentArchiveReader(documentArchiveDeps), isAttachmentRejected: ({ error }) => error instanceof AttachmentRejectedError, byteLengthUtf8: ({ text }) => Buffer.byteLength(text, "utf8"), encodeUtf8: ({ text }) => Buffer.from(text, "utf8"), description: 'Save a document to this site\'s private, assistant-only Library so it survives chat cleanup. Supply EITHER attachmentRef from this exact message (use chat_list_pending_attachments), OR name plus content for generated Markdown/plain text, e.g. {name:"BRAND.md",content:"# Brand\\n..."}. Generated text needs a .md/.txt plain filename and a non-empty UTF-8 body. Both modes cap at 100 MiB. Attachments accept .md, .txt, .pdf, .docx, .csv, .json, .doc, .xls, .rtf, .xlsx, .pptx, .pages, .key. For picked-folder/site documents use files_copy with destination:{kind:"library"}. Documents are never published; other attachments remain temporary.' });
  return { deps, deny, save: (input: Record<string, unknown>) => tool.handler(libraryContext(input)), tool };
}

test('Library saves generated Markdown and plain text as private documents readable in a later chat', async () => {
  const h = harness();
  const read = buildMediaRegistrations(h.deps).find(row => row.descriptor.id === 'library_read')!;
  for (const name of ['BRAND.md', 'notes.txt']) {
    const content = '# Brand\n\nKeep the exact text, including 🌍.\n';
    const result = await h.save({ name, content }) as { document: { id: string; publicUrl: null; byteSize: number; filename: string } };
    assert.equal(result.document.publicUrl, null);
    assert.equal(result.document.byteSize, Buffer.byteLength(content));
    assert.equal(result.document.filename, name);
    const row = await h.deps.mediaRepo.findById({ workspaceId: h.deps.workspaceId, id: result.document.id });
    assert.equal(row?.kind, 'document'); assert.equal(row?.createdBy, 'owner');
    const blob = await h.deps.assetBlobRepo.findByHash({ workspaceId: h.deps.workspaceId, sha256: row!.source.sha256 });
    assert.equal(blob?.documentOwned, true, 'the ingestion owner keeps document bytes private');
    const page = await read.handler(libraryContext({ documentId: result.document.id }, 'later-chat')) as { text: string; untrusted: boolean };
    assert.equal(page.text, content); assert.equal(page.untrusted, true);
  }
});

test('save-to-Library search discovers the existing copy and save tools with guidance for both input modes', () => {
  const h = harness();
  const catalog = buildToolCatalogQuery({ list: () => [h.tool.descriptor,
    ...filesCopyAgentToolCatalog.map(tool => ({ id: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
    { id: 'library_read', description: 'Read a saved document.' },
  ] });
  const ids = catalog.search({ query: 'save library' }, { limit: 10 }).map(hit => hit.id);
  assert.ok(ids.includes('library_save_attachment')); assert.ok(ids.includes('files_copy'));
  assert.match(catalog.describe({ id: 'library_save_attachment' })!.description, /name plus content/);
  // Jini 0.7.43's sectioned description names the private library in prose; the literal kind value
  // moved to the destination schema, where the model reads it when filling the call.
  assert.match(catalog.describe({ id: 'files_copy' })!.description, /save documents to the private library/);
  const filesCopy = filesCopyAgentToolCatalog.find(tool => tool.name === 'files_copy')!;
  assert.match(JSON.stringify(filesCopy.inputSchema), /"enum":\["site","theme","media","library"\]/);
});

test('generated text rejects ambiguous input, paths, other formats, empty bodies and binary text before persistence', async () => {
  const h = harness();
  for (const input of [
    {}, { name: 'BRAND.md' }, { content: '# Brand' }, { name: 'BRAND.md', content: 42 },
    { attachmentRef: 'attachment:current', name: 'BRAND.md', content: '# Brand' },
    { attachmentRef: 'attachment:current', content: '# Brand' },
    { name: '../BRAND.md', content: '# Brand' }, { name: 'nested/BRAND.md', content: '# Brand' },
    { name: 'nested\\BRAND.md', content: '# Brand' }, { name: 'brand.pdf', content: '%PDF-1.7' },
    { name: 'brand.json', content: '{}' }, { name: 'brand.md', content: '' },
    { name: 'brand.txt', content: '\u0000binary' }, { name: 'brand.md', content: 'text', public: true },
  ]) await assert.rejects(h.save(input), { name: 'ToolInputError' });
  assert.deepEqual(await h.deps.mediaRepo.list({ workspaceId: h.deps.workspaceId }), []);
});

test('generated text enforces the 100 MiB UTF-8 byte cap at the boundary', async () => {
  const h = harness();
  const content = '🌍'.repeat(MAX_DOCUMENT_BYTES / 4);
  const result = await h.save({ name: 'boundary.txt', content }) as { document: { byteSize: number } };
  assert.equal(result.document.byteSize, MAX_DOCUMENT_BYTES);
  await assert.rejects(h.save({ name: 'too-big.md', content: content + 'x' }), /100 MiB/);
  assert.equal((await h.deps.mediaRepo.list({ workspaceId: h.deps.workspaceId })).length, 1);
});

test('generated text still requires media.upload and propagates storage faults', async () => {
  const h = harness(); const fault = new Error('blob storage offline');
  h.deps.blobStore.put = async () => { throw fault; };
  await assert.rejects(h.save({ name: 'brand.md', content: '# Brand' }), error => error === fault);
  h.deny();
  await assert.rejects(h.save({ name: 'brand.md', content: '# Brand' }), /not authorized/);
  assert.deepEqual(await h.deps.mediaRepo.list({ workspaceId: h.deps.workspaceId }), []);
});
