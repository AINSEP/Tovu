import { readAgentPluginMetadata } from "@jini-ai/agent-plugins/manifest";
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { bundledContributionSources } from '../../features/agent-plugins/bundled-contribution-sources.js';
import { bundledAgentPluginsDir } from '../../platform/site-dir/product-root.js';
import { nativeToolMetadata } from '../../contracts/core/tool-metadata/index.js';
import { readBundledToolKeywords, toolSearchKeywords, indexedDescriptionFor, stripSearchKeywords } from '../tool-search-keywords.js';

const declaration = (value: unknown) => JSON.stringify({ extensions: { tovu: { toolKeywords: value } } });

test('without a product-owned source selector no manifest is read or contributes search words', () => {
  const keywords = readBundledToolKeywords({ sourceRoot: '/untrusted/plugins' }, {
    readText: () => assert.fail('no source selector means no manifest authority'),
  });
  assert.equal(Object.getPrototypeOf(keywords), null);
  assert.deepEqual(Object.entries(keywords), []);
});

test('shipped search data is inert, ordered, optional and independent of activation', () => {
  const files: Record<string, string> = {
    first: declaration({ credential_save: ' example-provider ', external_mcp_save: 'example-mcp' }),
    second: declaration({ credential_save: 'other-provider', fake_tool: 'cannot-register', search_status: 42, search_query: '  ' }),
    null: declaration(null), array: declaration([]), scalar: declaration('bad'), absent: '{}',
    malformed: '{', noContainer: 'null', noExtension: '{"extensions":{}}',
  };
  const seen: string[] = [];
  const keywords = readBundledToolKeywords({ sourceRoot: '/shipped' }, {
    sources: required => {
      assert.deepEqual(required, { sourceRoot: '/shipped', filename: 'plugin.json' });
      return [...Object.keys(files), 'unreadable'].map(pluginId => ({ pluginId, packageRoot: `/shipped/${pluginId}` }));
    },
    readText: file => {
      seen.push(file);
      const value = files[file.split('/').at(-2)!];
      if (value === undefined) throw new Error('missing');
      return value;
    },
  });
  assert.deepEqual({ ...keywords }, { credential_save: 'example-provider other-provider', external_mcp_save: 'example-mcp' });
  assert.equal(seen.length, Object.keys(files).length + 1);
  assert.equal(Object.hasOwn(keywords, 'fake_tool'), false);
  assert.deepEqual({ ...readBundledToolKeywords({ sourceRoot: '/missing' }, { sources: () => { throw new Error('absent'); } }) }, {});
  assert.deepEqual({ ...readBundledToolKeywords({ sourceRoot: '/empty' }, { sources: () => [] }) }, {});
});

test('registered metadata retains its authority and enrichment strips back to authored text', () => {
  const metadata = structuredClone(nativeToolMetadata.byId.credential_save!);
  const before = structuredClone(metadata);
  const description = 'Save a credential securely.';
  const indexed = indexedDescriptionFor({ toolId: 'credential_save', description: description }, { metadata, includeDoc2query: false });
  assert.equal(stripSearchKeywords({ indexed: indexed }), description);
  assert.deepEqual(metadata, before, 'enrichment cannot mutate registration or approval policy');
  assert.equal(stripSearchKeywords({ indexed: indexedDescriptionFor({ toolId: 'unknown', description: description }, { metadata: {} }) }), description);
  assert.equal(indexedDescriptionFor({ toolId: 'unknown', description: description }, { metadata: {} }), description);
  const custom = indexedDescriptionFor({ toolId: 'credential_save', description: description }, { metadata: { search: { keywords: 'custom-word' } } });
  assert.ok(custom.includes('custom-word'));
  const noSearch = indexedDescriptionFor({ toolId: 'credential_save', description: description }, { metadata: {} });
  assert.ok(noSearch.includes('credential'));
});


test('shipped tool words enrich both legacy and registered search without plugin activation', () => {
  toolSearchKeywords({}, { sources: bundledContributionSources });
  const sources = bundledContributionSources({ sourceRoot: bundledAgentPluginsDir(), filename: 'plugin.json' });
  let declarations = 0;
  for (const source of sources) {
    const manifest = JSON.parse(readFileSync(path.join(source.packageRoot, 'plugin.json'), 'utf8'));
    for (const [id, words] of Object.entries(readAgentPluginMetadata({ value: manifest }).metadata.toolKeywords ?? {})) {
      declarations++;
      assert.equal(typeof words, 'string', `${source.pluginId}: ${id}`);
      assert.ok(Object.hasOwn(nativeToolMetadata.byId, id), `${source.pluginId}: ${id}`);
      const description = 'Authored tool description.';
      for (const options of [{ includeDoc2query: false }, { metadata: nativeToolMetadata.byId[id], includeDoc2query: false }]) {
        const indexed = indexedDescriptionFor({ toolId: id, description: description }, options);
        for (const word of (words as string).split(' ')) assert.ok(indexed.includes(word), `${source.pluginId}: ${id}: ${word}`);
        assert.equal(stripSearchKeywords({ indexed: indexed }), description);
      }
    }
  }
  assert.ok(declarations > 0, 'the contract must exercise real shipped declarations');
});


test('portable search metadata takes precedence while older copies remain readable', () => {
  const readText = () => JSON.stringify({ extensions: {
    jini: { toolKeywords: { credential_save: 'portable-provider' } },
    tovu: { toolKeywords: { credential_save: 'stale-provider' } },
  } });
  const sources = () => [{ pluginId: 'example', packageRoot: '/shipped/example' }];
  const keywords = readBundledToolKeywords({ sourceRoot: '/shipped' }, { sources, readText });
  assert.deepEqual({ ...keywords }, { credential_save: 'portable-provider' });
});
