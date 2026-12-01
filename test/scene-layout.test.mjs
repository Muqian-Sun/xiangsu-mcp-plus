import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {tmpdir} from './tmp.mjs';
import {createServer} from '../src/server.mjs';
const {Library,M}=createRequire(import.meta.url)('../editor-plugin/library.cjs');
const GUID='00112233-4455-6677-8899-aabbccddeeff',OTHER='11223344-5566-7788-99aa-bbccddeeff00';
const object={object_id:'label',guid:GUID};
function snapshot(guid=GUID){return {guid,component_guid:'component-guid',rect:{x:470,y:580,width:60,height:40},parent_rect:{x:360,y:640,width:200,height:100},parent_scale:{x:0.5,y:0.75},scale:{x:2,y:3},pivot:{x:0.5,y:0.5},anchors:{x:0,y:1,z:0,w:1},dependencies:[{guid:'parent-component',properties:['sizeDelta']}],visible:false,future_field:{kept:true}};}
const direct=guid=>({guid,parent_guid:'parent-guid',dependencies:[{guid:'own-component',properties:['pivot','scale']}]});
function setup(run){let project={path:'/project'};const initial=project,calls=[];class GetLayoutSnapshotCommand{executeSync(){}}class GetLayoutDependenciesCommand{executeSync(){}}
const modules={
[M.ef]:{Project:{getCurrent:()=>project}},
[M.layoutSnapshot]:{GetLayoutSnapshotCommand},[M.layoutDependencies]:{GetLayoutDependenciesCommand},
[M.commands]:{CommandExecutor:{executeCommand:async(name,params)=>{calls.push([name,params]);if(run)return run(name,params,{setProject:p=>{project=p},project:initial});return {name,data:{output:name==='GetLayoutSnapshot'?snapshot(params.guid):direct(params.guid)}};}}},
};return {lib:new Library(n=>{if(!modules[n])throw Error('missing '+n);return modules[n]}),calls,modules,setProject:p=>{project=p}};}

test('layout routes raw GUIDs without adopting or loading the mutation manager',async()=>{
const s=setup(),out=await s.lib.managedScene({action:'layout',objects:[object]});
assert.equal(out.success,true);assert.deepEqual(out.summary,{total:1,measured:1,failed:0,not_run:0});
assert.deepEqual(out.canvas,{x:360,y:640,width:720,height:1280});
assert.deepEqual(s.calls,[['GetLayoutSnapshot',{guid:GUID}],['GetLayoutDependencies',{guid:GUID}]]);
assert.deepEqual(out.results[0].snapshot,snapshot());assert.deepEqual(out.results[0].direct_dependencies,direct(GUID));
assert.deepEqual(out.results[0].overflow_pixels,{parent:{left:0,top:30,right:40,bottom:0},canvas:{left:0,top:0,right:0,bottom:0}});
assert.equal(out.results[0].object_id,'label');assert.equal(out.results[0].target_index,0);assert.equal(out.results[0].status,'measured');
});

test('overflow uses native final rectangles once, supports zero dimensions and every edge',async()=>{
const cases=[
[{x:710,y:20,width:40,height:60},{left:0,top:10,right:10,bottom:0}],
[{x:-5,y:1285,width:10,height:10},{left:10,top:0,right:0,bottom:10}],
[{x:360,y:640,width:0,height:0},{left:0,top:0,right:0,bottom:0}],
];for(const [rect,expected]of cases){const s=setup((name,params)=>({data:{output:name==='GetLayoutSnapshot'?{...snapshot(params.guid),rect,parent_rect:{x:360,y:640,width:720,height:1280}}:direct(params.guid)}}));const report=await s.lib.managedScene({action:'layout',objects:[object]});assert.equal(report.success,true);assert.deepEqual(report.results[0].overflow_pixels,{parent:expected,canvas:expected});}
});

test('unsupported snapshot preserves native cause and dependencies while later objects continue',async()=>{
const native={name:'GetLayoutSnapshot',data:{error:{code:'INTERNAL_ERROR',message:'UNSUPPORTED_LAYOUT_SPACE: rotated or non-invertible transform.'}}};
const s=setup((name,{guid})=>name==='GetLayoutSnapshot'&&guid===GUID?native:{data:{output:name==='GetLayoutSnapshot'?snapshot(guid):direct(guid)}});
const out=await s.lib.managedScene({action:'layout',objects:[object,{object_id:'other',guid:OTHER}]});assert.equal(out.success,false);
assert.deepEqual(out.summary,{total:2,measured:1,failed:1,not_run:0});assert.equal(out.results[0].status,'unavailable');
assert.match(out.results[0].errors[0].message,/UNSUPPORTED_LAYOUT_SPACE/);assert.deepEqual(out.results[0].errors[0].native,native);
assert.deepEqual(out.results[0].direct_dependencies,direct(GUID));assert.equal(out.results[0].snapshot,undefined);assert.equal(out.results[1].success,true);assert.equal(s.calls.length,4);
});

test('failed dependency reads retain a measured snapshot but cannot report overall success',async()=>{
const s=setup(name=>name==='GetLayoutSnapshot'?{data:{output:snapshot()}}:{data:{error:[{code:'DEPENDENCY_FAILED',message:'native refused'}]}});
const out=await s.lib.managedScene({action:'layout',objects:[object]});assert.equal(out.success,false);assert.deepEqual(out.results[0].snapshot,snapshot());assert.match(out.results[0].errors[0].message,/DEPENDENCY_FAILED/);assert.equal(out.results[0].errors[0].operation,'dependencies');
});

test('snapshot identity and geometry contracts fail closed without discarding available dependencies',async()=>{
const mutations=[s=>({...s,guid:OTHER}),s=>({...s,component_guid:''}),s=>({...s,rect:{...s.rect,x:NaN}}),s=>({...s,parent_rect:{...s.parent_rect,width:-1}}),s=>({...s,pivot:null}),s=>({...s,anchors:{x:0,y:0,z:0}}),s=>({...s,parent_scale:null}),s=>({...s,scale:null}),s=>({...s,dependencies:null})];
for(const change of mutations){const s=setup(name=>({data:{output:name==='GetLayoutSnapshot'?change(snapshot()):direct(GUID)}}));const out=await s.lib.managedScene({action:'layout',objects:[object]});assert.equal(out.success,false);assert.match(out.results[0].errors[0].message,/INVALID_LAYOUT_RESPONSE: snapshot/);assert.deepEqual(out.results[0].direct_dependencies,direct(GUID));}
});

test('dependency identity and shape are checked independently',async()=>{
for(const value of [{...direct(GUID),guid:OTHER},{guid:GUID,dependencies:null}]){const s=setup(name=>({data:{output:name==='GetLayoutSnapshot'?snapshot():value}}));const out=await s.lib.managedScene({action:'layout',objects:[object]});assert.equal(out.success,false);assert.match(out.results[0].errors[0].message,/INVALID_LAYOUT_RESPONSE: dependencies/);}
});

test('malformed and disconnected native results produce explicit per-object errors',async()=>{
for(const reply of [undefined,{}, {data:{}}]){const s=setup(()=>reply);const report=await s.lib.managedScene({action:'layout',objects:[object]});assert.equal(report.success,false);assert.equal(report.results[0].errors.length,2);assert.match(report.results[0].errors[0].message,/INVALID_LAYOUT_RESPONSE/);}
const s=setup(()=>{throw Error('native disconnected')});const report=await s.lib.managedScene({action:'layout',objects:[object]});assert.match(report.results[0].errors[0].message,/native disconnected/);assert.equal(report.success,false);
});

test('project object/path changes stop current measurements and explicitly abort the remaining objects',async()=>{
for(const changePath of [false,true]){const s=setup((_n,{guid},ctx)=>{if(changePath)ctx.project.path='/moved';else ctx.setProject({path:'/project'});return {data:{output:snapshot(guid)}}});const out=await s.lib.managedScene({action:'layout',objects:[object,{object_id:'other',guid:OTHER}]});assert.equal(out.success,false);assert.equal(out.results[0].status,'context_changed');assert.match(out.results[0].errors[0].message,/PROJECT_CONTEXT_CHANGED/);assert.equal(out.results[0].errors[0].operation,'snapshot');assert.equal(out.results[0].snapshot,undefined);assert.equal(out.results[1].status,'not_run');assert.deepEqual(out.summary,{total:2,measured:0,failed:1,not_run:1});assert.equal(s.calls.length,1);}
});

test('a context change during dependency lookup retains only the earlier valid snapshot',async()=>{
const s=setup((name,{guid},ctx)=>{if(name==='GetLayoutDependencies')ctx.setProject({path:'/project'});return {data:{output:name==='GetLayoutSnapshot'?snapshot(guid):direct(guid)}}});
const report=await s.lib.managedScene({action:'layout',objects:[object,{object_id:'next',guid:OTHER}]});assert.equal(report.success,false);assert.deepEqual(report.results[0].snapshot,snapshot());assert.equal(report.results[0].direct_dependencies,undefined);assert.equal(report.results[0].errors[0].operation,'dependencies');assert.equal(report.results[1].status,'not_run');assert.equal(s.calls.length,2);
});

test('layout has an isolated self-check and requires explicit full GUID targets',async()=>{
const s=setup();assert.equal(s.lib.selfCheck({feature:'managedScene',operation:'layout'}).ok,true);
for(const objects of [undefined,[],[{object_id:'label',guid:'s1'}],[{object_id:' ',guid:GUID}]])await assert.rejects(s.lib.managedScene({action:'layout',objects}),/EXPLICIT_OBJECT_GUIDS_REQUIRED/);
assert.deepEqual(s.calls,[]);s.setProject(null);await assert.rejects(s.lib.managedScene({action:'layout',objects:[object]}),/NO_ACTIVE_PROJECT/);
delete s.modules[M.layoutDependencies];await assert.rejects(s.lib.managedScene({action:'layout',objects:[object]}),/INCOMPATIBLE_EDITOR.*GetLayoutDependenciesCommand/);
});

test('an explicit project binding rejects pre-dispatch switches and accepts filesystem aliases',async()=>{
const s=setup(),root=fs.realpathSync(tmpdir('xs-layout-bound-')),other=tmpdir('xs-layout-other-');s.setProject({path:root});
await assert.rejects(s.lib.managedScene({action:'layout',objects:[object],expected_project_path:other}),/PROJECT_CONTEXT_CHANGED/);assert.deepEqual(s.calls,[]);
const alias=path.join(tmpdir('xs-layout-alias-'),'link');fs.symlinkSync(root,alias,'dir');const report=await s.lib.managedScene({action:'layout',objects:[object],expected_project_path:alias});assert.equal(report.success,true);assert.equal(report.project_path,root);
});

test('managed_scene MCP exposes layout action, retains partial errors and validates raw GUIDs',async()=>{
const calls=[],reply={success:false,results:[{object_id:'label',errors:[{operation:'snapshot',message:'UNSUPPORTED_LAYOUT_SPACE'}],direct_dependencies:direct(GUID)}]};
const server=createServer({official:{listTools:async()=>[],callJson:async()=>({instances:[{instance_id:'2',project_path:'/project'}]})},callPlugin:async(...args)=>(calls.push(args),reply)});
const[a,b]=InMemoryTransport.createLinkedPair(),client=new Client({name:'test',version:'0'});await Promise.all([server.connect(a),client.connect(b)]);
const out=await client.callTool({name:'managed_scene',arguments:{action:'layout',objects:[object],instance_id:'2'}});assert.equal(out.isError,true);assert.deepEqual(JSON.parse(out.content[0].text),reply);assert.deepEqual(calls[0],['managed_scene',{action:'layout',objects:[object],expected_project_path:'/project'},{projectPath:'/project'}]);
const bad=await client.callTool({name:'managed_scene',arguments:{action:'layout',objects:[{object_id:'bad',guid:'s1'}]}});assert.equal(bad.isError,true);assert.equal(calls.length,1);await client.close();
});
