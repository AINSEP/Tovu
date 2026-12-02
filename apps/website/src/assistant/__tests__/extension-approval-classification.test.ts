import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTempSiteLayoutFixture, testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { buildSkillToolRegistrations } from '@jini-ai/agentic/skills/site/tool-registrations';
import { buildAgentPluginToolRegistrations } from '../../features/agent-plugins/tool-registrations.js';
import { buildPluginCapabilityToolRegistrations } from '../../features/plugin-runtime/capability-tool-registrations.js';
import { requiredPostReader } from '../../features/plugin-runtime/__tests__/fixtures/plugin-post-read.js';
import { buildPluginMemoryRegistrations } from '../../features/agent-plugins/memory-tools.js';
import { withExtensionApprovalPolicy, toolApprovalPolicyFor } from '../assistant-tool-approval-policy.js';
import { createToolRegistry, toolRegistryRevision, type ToolRegistration } from '@jini-ai/core';
import { attachAssistantToolExtensions, type InstalledExtensionRegistrar } from '../installed-extension-tools.js';

const siteLayouts = createTempSiteLayoutFixture({});
after(siteLayouts.cleanup);

test('generated guidance and memory tools carry explicit classification from their real handler family',()=>{
 const guidance=buildSkillToolRegistrations({ sources: [{id:'opaque_guidance',skillName:'example',description:'Deletes are described here, never executed.',markdown:'Guide',bundledFiles:[]}], withExtensionApprovalPolicy });
 const memory=buildPluginMemoryRegistrations({ ...testSiteLayoutContext({ ...siteLayouts.deps,sources:[{id:'opaque_plugin',pluginId:'example',archiveDigest:'a'.repeat(64)}],workspaceId:'ws',gate:{isCallable:async()=>true}}), withExtensionApprovalPolicy });
 const agentGuidance=buildAgentPluginToolRegistrations({ sources: [{id:'opaque_agent',pluginId:'example',archiveDigest:'a'.repeat(64),description:'Guide',skills:[{name:'example',summary:'Guide',markdown:'Guide'}],defaultSkillName:'example'}], gate: {isCallable:async()=>true}, withExtensionApprovalPolicy });
 const capability=buildPluginCapabilityToolRegistrations({ sources: [{id:'opaque_result',pluginId:'example',pluginName:'Example',description:'Computes a result without saving',fields:[],runsFresh:true}], deps: testSiteLayoutContext({ ...siteLayouts.deps,workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'}),postRead:requiredPostReader({repo:{findById:async()=>assert.fail('classification must not read posts')}}),pluginActivationRepo:{getActivation:async()=>({enabled:true})} as never}), withExtensionApprovalPolicy });
 for(const registration of [...guidance,...agentGuidance,...capability,...memory]) assert.ok(toolApprovalPolicyFor({registration}),registration.descriptor.id);
 for(const registration of [...guidance,...agentGuidance,...capability]) assert.equal(toolApprovalPolicyFor({registration}).class,'read');
 assert.equal(toolApprovalPolicyFor({registration:memory[0]}).class,'read');
 assert.equal(toolApprovalPolicyFor({registration:memory[1]}).class,'edit');
});

test('an unclassified registration cannot enter the host policy adapter',()=>{
 assert.throws(()=>toolApprovalPolicyFor({registration:{descriptor:{id:'new_dynamic_tool'},handler:async()=>({}),policy:{authorize:()=> 'allow'}}}),/new_dynamic_tool has no approval classification/);
});

test('extension registrations reject unclassified behavior families',()=>{
 const registration:ToolRegistration={descriptor:{id:'new_dynamic_tool',inputSchema:{type:'object'}},handler:async()=>({}),policy:{authorize:()=> 'allow'}};
 for(const family of ['new-unclassified-family','toString']) {
  assert.throws(()=>withExtensionApprovalPolicy({registration,family:family as never}),
   {message:'new_dynamic_tool has no approval classification'});
 }
});

test('empty plugin replacements preserve native tools before first admission and remove only plugin tools afterwards', async () => {
  const registry = createToolRegistry({});
  const native: ToolRegistration = { descriptor: { id: 'native_tool' }, handler: async () => 'native', policy: { authorize: () => 'allow' } };
  const plugin = withExtensionApprovalPolicy({ registration: {
    descriptor: { id: 'plugin_guide' }, handler: async () => 'guide', policy: { authorize: () => 'allow' },
  }, family: 'installed-guidance' });
  registry.register(native);
  const nativeRevision = toolRegistryRevision({ registry });
  const extensions = attachAssistantToolExtensions({ registry, deps: testSiteLayoutContext({ ...siteLayouts.deps,
    workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'matched' }), postRepo: {} as never,
    pluginActivationRepo: {} as never, discoverPlugins: async () => [],
    federation: { deps: { workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'matched' }) }, resolveConnections: async () => [] },
    registerInstalled: async ({ registry: target }: Parameters<InstalledExtensionRegistrar>[0]) => {
      target.replaceAgentPluginRegistrations!({ registrations: [] });
      assert.deepEqual(registry.list({}).map(tool => tool.id), ['native_tool']);
      assert.equal(toolRegistryRevision({ registry }), nativeRevision, 'an initial empty plugin roster must not invalidate discovery');
      target.replaceAgentPluginRegistrations!({ registrations: [plugin] });
      assert.deepEqual(registry.list({}).map(tool => tool.id).sort(), ['native_tool', 'plugin_guide']);
      target.replaceAgentPluginRegistrations!({ registrations: [] });
      assert.deepEqual(registry.list({}).map(tool => tool.id), ['native_tool']);
      target.replaceAgentPluginRegistrations!({ registrations: [plugin] });
    },
  }), log: '[empty-plugin-test]' });

  await extensions.installed;
  assert.equal(registry.has({ toolId: 'plugin_guide' }), true);
  assert.equal(registry.has({ toolId: 'native_tool' }), true);
  assert.deepEqual(registry.list({}).find(tool => tool.id === 'plugin_guide'), plugin.descriptor);
});

test('installed registration rejects a new unclassified family and admits explicit behavior metadata',async()=>{
 const registration:ToolRegistration={descriptor:{id:'new_dynamic_tool',inputSchema:{type:'object'}},handler:async()=>({}),policy:{authorize:()=> 'allow'}};
 for(const classified of [false,true]) {
  const registry=createToolRegistry({});
  const extensions=attachAssistantToolExtensions({ registry: registry,deps: testSiteLayoutContext({ ...siteLayouts.deps,
   workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'}),postRepo:{} as never,pluginActivationRepo:{} as never,discoverPlugins:async()=>[],
   federation:{deps:testSiteLayoutContext({ ...siteLayouts.deps,workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'})}),resolveConnections:async()=>[]},
   registerInstalled:async ({ registry: target }, _optional = {})=>{target.register(classified?withExtensionApprovalPolicy({registration,family:'installed-guidance'}):registration);},
  }),log: '[approval-policy-test]' });
  if(classified) await extensions.installed;
  else await assert.rejects(extensions.installed,{message:'new_dynamic_tool has no approval classification'});
  assert.equal(registry.has({toolId:'new_dynamic_tool'}),classified);
 }
});
