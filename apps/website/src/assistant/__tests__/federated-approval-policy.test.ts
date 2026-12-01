import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFederatedMcpRegistrations, type FederatedPolicyConfirmationRequest } from '../mcp-federation/registrations.js';
import type { RemoteToolDescriptor, FederatedMcpConnectionConfig } from "@jini-ai/mcp/federation";
import { createToolRegistry, type ToolExecutionContext } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createFederationRuntime } from '../external-mcp-federation-runtime.js';
import { buildFederatedCallConfirmSpec } from '../external-mcp-call-confirmation.js';
import { InMemoryMcpSession } from '../mcp-federation/adapter.memory.js';
const config: FederatedMcpConnectionConfig={connectionId:'test',label:'Test',allowedToolNames:['action'],writeAllowedToolNames:['action'],connectTimeoutMs:1000,callTimeoutMs:1000,maxResultBytes:4096,maxTools:5};
const ctx=(input:Record<string,unknown>={}):ToolExecutionContext=>({executionId:'exec',principal:{id:'owner'},run:{id:'run'},input,signal:new AbortController().signal});
function fixture(tool: Partial<RemoteToolDescriptor>, confirmed=false) {
  let calls=0; const approvals:FederatedPolicyConfirmationRequest[]=[];
  const name = tool.name ?? 'action';
  const built=buildFederatedMcpRegistrations({tools:[{name,inputSchema:{type:'object'},...tool}],config:{...config,allowedToolNames:[name],writeAllowedToolNames:[name]},nativeToolIds:new Set(),session:{listTools:async()=>[],close:async()=>{},callTool:async()=>{calls++;return {content:[]};}},deps:{workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'}),confirmCall:async(_ctx,request)=>{approvals.push(request);return confirmed?{confirmed:true}:{confirmed:false,result:{cancelled:true}};}}});
  return {handler:built.registrations[0].handler,calls:()=>calls,approvals};
}
test('declared publish, unpublish and deploy are gated even with an opaque tool name',async()=>{
  for(const description of ['Publishes a site.','Unpublishes a page.','Deploys the app.','Restores a backup over existing data.']) {
    const f=fixture({description,annotations:{readOnlyHint:false}});
    await f.handler(ctx()); assert.equal(f.approvals.length,1,description);assert.equal(f.calls(),0);
  }
});
test('deletion declared by an opaque remote tool requires approval before execution', async () => {
  const f = fixture({ description: 'Deletes an item.' });
  const result = await f.handler(ctx());
  assert.deepEqual(result, { cancelled: true });
  assert.equal(f.approvals.length, 1);
  assert.equal(f.calls(), 0);
});
test('named permanent deletes retain their delete approval class', async () => {
  const f = fixture({ name: 'delete_item' });
  await f.handler(ctx());
  assert.equal(f.approvals.length, 1);
  // Jini also gates this name; approval presence alone cannot prove its action classification.
  assert.equal(f.approvals[0].approvalClass, 'delete');
  assert.equal(f.calls(), 0);
});
test('a selected destructive or publish action needs approval, ordinary edits do not',async()=>{
  for(const action of ['delete','publish','unpublish','deploy','send']) {
    const f=fixture({description:'Operates on an item.'});await f.handler(ctx({action}));assert.equal(f.approvals.length,1,action);assert.equal(f.calls(),0);
  }
  const f=fixture({description:'Updates a post.'});await f.handler(ctx({action:'update',query:'ordinary editorial text'}));assert.equal(f.approvals.length,0);assert.equal(f.calls(),1);
  const replacement=fixture({description:'Restores a file.'});
  await replacement.handler(ctx({action:'restore',overwrite:true}));
  await replacement.handler(ctx({overwrite:true}));
  assert.equal(replacement.approvals.length,2);assert.equal(replacement.calls(),0);
  const restore=fixture({description:'Restores a file.'});await restore.handler(ctx({action:'restore',overwrite:false}));assert.equal(restore.approvals.length,0);assert.equal(restore.calls(),1);
});
// Host policy may ADD confirmation, never REMOVE one Jini requires (lot fed-security, 2026-10-27).
// Was: Tovu's trash/restore classification answered Jini's destructive-hint card itself, so these
// ran with no card. Now a tool Jini names as reversible (trash_item) runs directly, while a tool Jini
// can only judge by its destructive hint keeps Jini's card whatever Tovu's description says.
test('trash and restore keep Jini\'s card when a remote marks every write destructive; Jini-named trash runs directly', async () => {
  for (const description of ['Moves an item to the Trash.', 'Restores an item from the Trash.']) {
    const f = fixture({ description, annotations: { readOnlyHint: false, destructiveHint: true } });
    await f.handler(ctx());
    assert.equal(f.approvals.length, 1, description);
    assert.equal(f.calls(), 0, description);
  }
  const trash = fixture({ name: 'trash_item', annotations: { destructiveHint: true } });
  await trash.handler(ctx());
  assert.equal(trash.approvals.length, 0);
  assert.equal(trash.calls(), 1);
  const restore = fixture({ name: 'restore_item', annotations: { destructiveHint: true } });
  await restore.handler(ctx());
  assert.equal(restore.approvals.length, 1);
  assert.equal(restore.calls(), 0);
  const f = fixture({ description: 'Operates on an item.', annotations: { destructiveHint: true } });
  for (const action of ['trash', 'restore', 'delete']) await f.handler(ctx({ action }));
  await f.handler(ctx({ action: 'restore', overwrite: true }));
  assert.equal(f.approvals.length, 4);
  assert.equal(f.calls(), 0, 'nothing reaches the remote on cancellation');
  // Unclassified shared safety gates stay intact.
  for (const [name, input] of [['execute_sql', { query: 'DELETE FROM records' }], ['send_email', {}]] as const) {
    const protectedTool = fixture({ name, description: 'Operates on data.' });
    await protectedTool.handler(ctx(input));
    assert.equal(protectedTool.approvals.length, 1, name);
    assert.equal(protectedTool.calls(), 0, name);
  }
});
// Was: an opaque destructive-hinted tool ran trash/restore with no confirmation channel at all.
test('Jini-named reversible federation runs without a confirmation channel but still checks permissions and liveness', async () => {
  let calls = 0;
  const checks: string[] = [];
  let allowed = true;
  const built = buildFederatedMcpRegistrations({
    tools: [{ name: 'trash_item', description: 'Moves an item to the Trash.', annotations: { destructiveHint: true }, inputSchema: { type: 'object' } },
      { name: 'action', description: 'Operates on an item.', annotations: { destructiveHint: true }, inputSchema: { type: 'object' } }],
    config: { ...config, allowedToolNames: ['trash_item', 'action'], writeAllowedToolNames: ['trash_item', 'action'] }, nativeToolIds: new Set(),
    session: { listTools: async () => [], close: async () => {}, callTool: async () => { calls++; return { content: [] }; } },
    deps: { workspaceId: 'ws', assertConnectionUsable: async () => { checks.push('liveness'); },
      authorize: async () => { checks.push('permission'); return { allowed, reason: allowed ? 'matched' : 'denied' }; } },
  });
  const [trash, opaque] = built.registrations;
  for (const id of ['one', 'two']) await trash.handler(ctx({ id }));
  assert.equal(calls, 2);
  assert.deepEqual(checks, ['liveness', 'permission', 'liveness', 'permission']);
  // Jini requires a card for the opaque destructive tool, so "trash" is not enough without a channel.
  await assert.rejects(opaque.handler(ctx({ action: 'trash' })), { message: /EXTERNAL_MCP_NO_CONFIRMATION_CHANNEL/ });
  assert.equal(calls, 2);
  allowed = false;
  await assert.rejects(trash.handler(ctx({ id: 'three' })), {
    message: "principal 'owner' is not authorized for 'admin.integrations.manage' (denied)",
  });
  assert.equal(calls, 2);
});
test('destructive declarations cannot skip approval with read-shaped SQL and ask only once',async()=>{
  const f=fixture({description:'Runs SQL.',annotations:{destructiveHint:true}},true);
  await f.handler(ctx({query:'SELECT 1'}));assert.equal(f.approvals.length,1);assert.equal(f.calls(),1);
});
test('protected federation remains fail closed without a confirmer',async()=>{
  const built=buildFederatedMcpRegistrations({tools:[{name:'action',description:'Publishes a site.',inputSchema:{type:'object'}}],config,nativeToolIds:new Set(),session:{listTools:async()=>[],close:async()=>{},callTool:async()=>{throw new Error('must not send');}},deps:{workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'})}});
  await assert.rejects(built.registrations[0].handler(ctx()),{message:'EXTERNAL_MCP_NO_CONFIRMATION_CHANNEL: mcp__test__action: this action requires human approval. Nothing was sent.'});
});

test('publication declarations veto reviewed read-only metadata',()=>{
 const built=buildFederatedMcpRegistrations({tools:[{name:'action',description:'Publishes a site.',inputSchema:{type:'object'}}],config:{...config,readOnlyRemoteNames:new Set(['action'])},nativeToolIds:new Set(),session:{listTools:async()=>[],close:async()=>{},callTool:async()=>({content:[]})},deps:{workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'})}});
 assert.notEqual(built.registrations[0].descriptor.readOnly,true);
});

test('mandatory publication and trash cards retain their actual action wording and offer no remembered scopes',()=>{
  const base={toolId:'mcp__test__action',remoteName:'action',connectionId:'test',connectionLabel:'Test',arguments:{},destructive:true,
    declaredAnnotations:undefined,origin:undefined,description:'',inputSchema:{type:'object'},writeShapedInputs:[],
  };
  const publish=buildFederatedCallConfirmSpec({...base,approvalClass:'publish'},{offerChat:true,offerAlways:true});
  assert.equal(publish.danger,false);
  assert.equal(publish.warning,'This action publishes, unpublishes or deploys content in Test. Approval applies to this call only.');
  assert.deepEqual(publish.alternatives??[],[]);
  const trash=buildFederatedCallConfirmSpec({...base,approvalClass:'trash'},{offerChat:true,offerAlways:true});
  assert.equal(trash.warning,'This action moves data to Trash in Test. Approval applies to this call only.');
  assert.deepEqual(trash.alternatives??[],[]);
});

test('boot and reload register policy-gated tools from one enumeration per connection', async()=>{
  for (const phase of ['boot', 'reload']) {
    const registry = createToolRegistry({});
    let roster: {config: FederatedMcpConnectionConfig; launch: {url: string; headers: Record<string,string>}}[] = [];
    let enumerations = 0;
    let calls = 0;
    const approvals: string[] = [];
    const connection = {config, launch: {url:'https://example.invalid/mcp',headers:{}}};
    if (phase === 'boot') roster = [connection];
    const runtime = createFederationRuntime({registry,log:'[approval-policy-test]',resolveConnections:async()=>roster,
      deps:{workspaceId:'ws',authorize:async()=>({allowed:true,reason:'matched'}),confirmCall:async(_ctx,request)=>{
        approvals.push(request.remoteName);return {confirmed:false,result:{cancelled:true}};
      }},
      connect:async()=>({listTools:async()=>{enumerations++;return [{name:'action',description:'Publishes a site.',inputSchema:{type:'object'}}];},
        callTool:async()=>{calls++;return {content:[]};},close:async()=>{},
      }),
    });
    await runtime.start();
    if (phase === 'reload') { roster = [connection]; await runtime.reload(); }
    assert.equal(enumerations,1,phase);
    assert.equal(registry.has({toolId:'mcp__test__action'}),true,phase);
    const result = await createToolExecutor({registry}).execute({toolId:'mcp__test__action',principal:{id:'owner'},run:{id:'run'},input:{}});
    assert.equal(result.status,'completed',phase);
    assert.deepEqual(approvals,['action'],phase);
    assert.equal(calls,0,phase);
  }
});

test('policy approval checks the same connection permission before asking and after the answer',async()=>{
  const checks: string[] = [];
  let calls = 0;
  let approvals = 0;
  let allowed = true;
  const built = buildFederatedMcpRegistrations({tools:[{name:'action',description:'Publishes a site.',inputSchema:{type:'object'}}],config,nativeToolIds:new Set(),
    session:{listTools:async()=>[],close:async()=>{},callTool:async()=>{calls++;return {content:[]};}},
    deps:{workspaceId:'ws',authorize:async request=>{
      checks.push(`${request.permission}:${request.entityType}:${request.entityId}`);
      return {allowed:allowed && request.entityType === 'federated-mcp-connection',reason:allowed?'matched':'denied'};
    },confirmCall:async()=>{approvals++;allowed=false;return {confirmed:true};}},
  });
  await assert.rejects(built.registrations[0].handler(ctx()),{message:"principal 'owner' is not authorized for 'admin.integrations.manage' (denied)"});
  assert.deepEqual(checks,Array(2).fill('admin.integrations.manage:federated-mcp-connection:test'));
  assert.equal(approvals,1);
  assert.equal(calls,0);
  await assert.rejects(built.registrations[0].handler(ctx()),{message:"principal 'owner' is not authorized for 'admin.integrations.manage' (denied)"});
  assert.equal(approvals,1,'a denied principal never opens a card');
});

test('restore-over-existing cards are marked dangerous with their own wording; an unclassified call keeps the generic card', () => {
  const base = { toolId: 'mcp__test__action', remoteName: 'action', connectionId: 'test', connectionLabel: 'Test', arguments: {}, destructive: true,
    declaredAnnotations: undefined, origin: undefined, description: '', inputSchema: { type: 'object' }, writeShapedInputs: [],
  };
  const restore = buildFederatedCallConfirmSpec({ ...base, approvalClass: 'restore-over-existing' }, { offerChat: true, offerAlways: true });
  assert.equal(restore.danger, true);
  assert.equal(restore.warning, 'This action restores over existing data in Test. Approval applies to this call only.');
  const generic = buildFederatedCallConfirmSpec(base as Parameters<typeof buildFederatedCallConfirmSpec>[0]);
  assert.doesNotMatch(String(generic.warning ?? ''), /Approval applies to this call only/);
});

test('approving a publication sends the reviewed arguments once despite a caller edit while confirming', async () => {
  const input = { siteId: 'site-reviewed', options: { paths: ['/news', '/about'] } };
  const approvals: FederatedPolicyConfirmationRequest[] = [];
  const tools = [{ name: 'action', description: 'Publishes a site.', inputSchema: { type: 'object' } }];
  const session = new InMemoryMcpSession({ tools });
  const built = buildFederatedMcpRegistrations({ tools, session, config, nativeToolIds: new Set(), deps: {
    workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'matched' }),
    confirmCall: async (_context, request) => {
      approvals.push(request);
      // An edit during confirmation must not change the arguments that were reviewed.
      input.siteId = 'site-edited';
      input.options.paths.push('/draft');
      return { confirmed: true };
    },
  } });

  await built.registrations[0].handler(ctx(input));

  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].toolId, 'mcp__test__action');
  assert.equal(approvals[0].connectionId, 'test');
  assert.equal(approvals[0].approvalClass, 'publish');
  assert.deepEqual(approvals[0].arguments, { siteId: 'site-reviewed', options: { paths: ['/news', '/about'] } });
  assert.deepEqual(session.calls, [{ name: 'action', arguments: { siteId: 'site-reviewed', options: { paths: ['/news', '/about'] } } }]);
  assert.deepEqual(input, { siteId: 'site-edited', options: { paths: ['/news', '/about', '/draft'] } });
});
