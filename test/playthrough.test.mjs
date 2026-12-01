import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {PNG} from 'pngjs';
import {tmpdir} from './tmp.mjs';
import {playthroughStep,validatePlaythrough,buildPlaythroughReport} from '../src/playthrough.mjs';
import {createServer} from '../src/server.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const require=createRequire(import.meta.url),{M,Library,METHODS}=require('../editor-plugin/library.cjs'),feature=require('../editor-plugin/features/playthrough.cjs');
const log=(content,level_name='info')=>({content,level_name,level:level_name==='error'?4:2,time:new Date().toISOString()});
function frame(value=0){const p=new PNG({width:2,height:2});for(let i=0;i<p.data.length;i+=4){p.data[i]=p.data[i+1]=p.data[i+2]=value;p.data[i+3]=255;}return {mimeType:'image/png',data:PNG.sync.write(p).toString('base64')};}
const step=(id,checks=[])=>({id,action:{kind:'wait',duration_ms:1},checks});
function execution(plan,logsByStep={},values={}){const rows=plan.map((s,i)=>({id:s.id,step_index:i,status:'executed',frame:frame(values[s.id]||0),logs:logsByStep[s.id]||[]}));return {run_id:'test-run',project_path:'/project',results:rows,logs:rows.flatMap(r=>r.logs),capture:{overflow:0,errors:[]},cleanup:{success:true,errors:[]}};}
const report=(plan,e,opts={})=>buildPlaythroughReport(plan,e,{dir:tmpdir('xs-play-report-'),...opts});

test('plan rejects absent checks, duplicate IDs, forward frame references and insufficient budgets',()=>{
for(const p of [[step('one')],[step('same',[{kind:'log',match:'exact',text:'ok',min:1}]),step('same')],[step('a',[{kind:'frame_diff',reference_step:'later',metric:'mean',max:0}])]])assert.throws(()=>validatePlaythrough(p,1000));
assert.throws(()=>validatePlaythrough([step('a',[{kind:'json_log',prefix:'S:',path:['score']}])],1000),/EXPECTED_VALUE_REQUIRED/);
assert.throws(()=>validatePlaythrough([{...step('a',[{kind:'log',match:'exact',text:'ok',min:1}]),wait_ms:1000}],1000),/BUDGET_TOO_SMALL/);
for(const checks of [[{kind:'log',match:'contains',text:'x'}],[{kind:'log',match:'exact',text:'x',min:2,max:1}],[{kind:'frame_diff',reference_step:'a',metric:'mean',max:0,region:{x:.8,y:0,width:.5,height:1}}]])assert.equal(playthroughStep.safeParse(step('x',checks)).success,false);
});

test('exact and substring log assertions apply explicit counts and preserve full evidence',async()=>{
const p=[step('a',[{kind:'log',match:'exact',text:'score=1',min:1,max:1},{kind:'log',match:'contains',text:'score=',min:2,max:2},{kind:'log',match:'exact',text:'forbidden',max:0}])],e=execution(p,{a:[log('score=1'),log('score=10')]});
const r=await report(p,e);assert.equal(r.success,true);assert.deepEqual(r.results[0].checks.map(c=>c.actual),[1,2,0]);assert.deepEqual(r.summary,{steps:1,executed:1,checks:3,passed:3,failed:0});
assert.ok(fs.existsSync(r.results[0].frame_file));const saved=JSON.parse(fs.readFileSync(r.evidence_file));assert.deepEqual(saved.results[0].logs,e.results[0].logs);assert.equal(saved.results[0].frame,undefined);assert.deepEqual(JSON.parse(fs.readFileSync(r.report_file)),r);
const wrong=await report(p,execution(p,{a:[log('score=10')]}));assert.equal(wrong.success,false);assert.equal(wrong.results[0].checks[0].passed,false);
});

test('JSON logs preserve false/zero/null and malformed selected records or paths fail',async()=>{
for(const expected of [false,0,null]){const p=[step('a',[{kind:'json_log',prefix:'STATE:',path:['state','value'],equals:expected}])];const r=await report(p,execution(p,{a:[log('unrelated'),log('STATE:'+JSON.stringify({state:{value:expected}}))]}));assert.equal(r.success,true);assert.deepEqual(r.results[0].checks[0].actual,expected);}
for(const text of ['STATE:broken','STATE:{"state":{}}','other']){const p=[step('a',[{kind:'json_log',prefix:'STATE:',path:['state','value'],equals:0}])];assert.equal((await report(p,execution(p,{a:[log(text)]}))).success,false);}
const p=[step('a',[{kind:'json_log',prefix:'STATE:',path:['value'],equals:1}])];assert.equal((await report(p,execution(p,{a:[log('STATE:{"value":0}')]}))).success,false);
});

test('frame differences use decoded native pixels and caller bounds, not an automatic visual verdict',async()=>{
const p=[step('base'),step('changed',[{kind:'frame_diff',reference_step:'base',metric:'mean',min:255,max:255}])];
const r=await report(p,execution(p,{}, {base:0,changed:255}));assert.equal(r.success,true);assert.deepEqual(r.results[1].checks[0].actual,{mean:255,max:255});
const failed=await report(p,execution(p));assert.equal(failed.success,false);assert.equal(failed.results[1].checks[0].actual.mean,0);
const noReference=execution(p);noReference.results[0].status='error';assert.equal((await report(p,noReference)).success,false);
});

test('native errors, capture overflow, malformed results and cleanup failures cannot pass',async()=>{
const p=[step('a',[{kind:'log',match:'exact',text:'ok',min:1}])];
for(const modify of [e=>{e.error='startup failed'},e=>{e.cleanup.success=false},e=>{e.capture.overflow=1},e=>{e.capture.errors=['log parse failed']},e=>{e.results[0].id='other'},e=>{e.results[0].step_index=9},e=>{e.results[0].status='not_run'},e=>{e.results[0].frame.data='corrupt'},e=>{e.results=[]}]){const e=execution(p,{a:[log('ok')]});modify(e);assert.equal((await report(p,e)).success,false);}
for(const e of [undefined,{}, {...execution(p),capture:{}}])assert.equal((await report(p,e)).success,false);
const e=execution(p,{a:[log('ok'),log('native failed','error')]});assert.equal((await report(p,e)).success,false);assert.equal((await report(p,e,{allow_script_errors:true})).success,true);
});

function nativeSetup(opts={}){
const calls=[],bus=new EventEmitter(),callbacks=new Set();let current={path:'/project'},active=false;const initial=current;const pm={isPreviewServiceInit:true,playingState:opts.paused?2:1,isRecording:()=>!!opts.recording,resume:()=>{calls.push('resume');pm.playingState=1},pause:()=>{calls.push('pause');pm.playingState=2},stop:()=>{calls.push('stop');pm.playingState=3}};
const emit=(content='touch',level=2)=>{for(const cb of callbacks)cb({content,level,time:new Date(opts.coarseTime?Math.floor(Date.now()/1000)*1000:Date.now()),tag:'UserScript',env:'USER'})};
class AgentHumanActionService{beginSession(){return {started:true}}restoreSession(){return {restored:true}}clearSession(){calls.push('clear_owned_input')}async switchHumanAction(...a){calls.push(['human',...a]);return {success:true}}}
class AgentPlaythroughSessionController{constructor(input){this.input=input}async beginSession(id){calls.push(['begin',id]);active=true;return {started:true}}async restoreSession(id){calls.push(['restore',id]);if(opts.restoreFail)throw Error('restore failed');active=false;return {restored:true}}}
class AgentPlayAudioInputService{setPlayAudioInput(id,input,ms){calls.push(['audio',input,ms]);emit('audio');return {id}}clearPlayAudioInput(){calls.push('clear_audio');if(opts.audioClearFail)throw Error('audio clear failed');return {cleared:true}}}
const manager={previewTouch:async(x,y)=>{calls.push(['touch',x,y]);if(opts.changeProject)current={path:'/other'};if(opts.movePath)initial.path='/moved';emit('touch');if(opts.burst){emit('second');emit('third')}if(opts.touchFail)throw Error('touch failed');return {touched:true}},previewTouchDown:async()=>{calls.push('down');emit('down')},previewTouchUp:async()=>{calls.push('up');return {released:true}},previewDrag:async()=>{calls.push('drag');emit('drag');return {dragged:true}},pausePreview:async()=>{pm.pause();return {paused:true}}};
const modules={
[M.ef]:{Project:{getCurrent:()=>current},Resource:{EditorFoundation:{env:{getSharedResourcesPath:()=>tmpdir('xs-play-cache-')}}}},[M.preview]:{PreviewManager:{getInstance:()=>pm},PreviewStreamState:{Playing:1,Paused:2,Stopped:3,NoInput:0}},
[M.playthroughRuntime]:{isAgentPlaythroughRuntimeSessionActive:()=>active,deactivateAgentPlaythroughRuntimeSession:async(id,reload)=>{calls.push('clear_runtime');await reload();active=false;return {restored:true}}},
[M.humanActionService]:{AgentHumanActionService},[M.playthroughController]:{AgentPlaythroughSessionController},[M.playAudio]:{AgentPlayAudioInputService},[M.orionui]:{LogLevel:{0:'trace',1:'debug',2:'info',3:'warn',4:'error',error:4}},
[M.businessLog]:{logService:{registerCallback:cb=>{calls.push('subscribe');callbacks.add(cb);cb({content:'OLD_WIN',level:2,time:new Date(Date.now()+100000),tag:'UserScript'});return ()=>{calls.push('unsubscribe');callbacks.delete(cb)}}}},
[M.commands]:{CommandExecutor:{getCommand:()=>({isScriptRelevantLog:()=>true})}},[M.events]:{BusinessEventManager:{TypeGuard:()=>bus}},
};
const lib={mod:n=>{if(!modules[n])throw Error('missing '+n);return modules[n]},ensureCompatible:(...a)=>calls.push(['compatible',...a]),ehManager:()=>manager,previewCommand:()=>({reloadSticker:async()=>({reloaded:true})}),previewReset:async()=>{calls.push('reset')},previewFrame:async()=>frame()};Object.assign(lib,feature.methods);
const timer=setInterval(()=>{if(pm.playingState===1&&!opts.noFrames)bus.emit('PreviewTextureUpdated')},2);timer.unref();
return {lib,calls,modules,pm,callbacks,bus,dispose:()=>clearInterval(timer),active:()=>active,emit};
}
const nativeSteps=[{id:'tap',action:{kind:'touch',x:.5,y:.5}}];

test('native runner ignores subscription replay, captures new logs/frames and restores paused input',async()=>{
const s=nativeSetup({paused:true,coarseTime:true});try{const r=await s.lib.playthroughRun({steps:nativeSteps,timeout_ms:500});assert.equal(r.results[0].status,'executed');assert.deepEqual(r.results[0].logs.map(l=>l.content),['touch']);assert.equal(r.logs.some(l=>l.content==='OLD_WIN'),false);assert.equal(r.cleanup.success,true);assert.equal(s.active(),false);assert.equal(s.pm.playingState,2);assert.equal(s.callbacks.size,0);assert.equal(s.bus.listenerCount('PreviewTextureUpdated'),0);assert.ok(s.calls.includes('up'));assert.equal(METHODS.playthrough_run,'playthroughRun');}finally{s.dispose()}
});

test('native audio/human actions are restored and audio fields use native spelling',async()=>{
const s=nativeSetup(),video=path.join(tmpdir('xs-play-material-'),'sample.mp4');fs.writeFileSync(video,'test video');try{const r=await s.lib.playthroughRun({steps:[{id:'audio',action:{kind:'audio',input:{volume:0,pitch_hz:100,keywords:['ok']},duration_ms:100}},{id:'human',action:{kind:'human_action',input_type:'preview_face',action_id:'sample',file_path:video}}],timeout_ms:500});assert.equal(r.results.every(x=>x.status==='executed'),true);assert.deepEqual(s.calls.find(x=>Array.isArray(x)&&x[0]==='audio')[1],{volume:0,pitchHz:100,keywordEvent:{type:'hit',keywords:['ok']}});assert.ok(s.calls.includes('clear_audio'));const human=s.calls.find(x=>Array.isArray(x)&&x[0]==='human');assert.ok(fs.existsSync(human[3]));assert.equal(fs.readFileSync(human[3],'utf8'),'test video');assert.equal(r.cleanup.success,true);}finally{s.dispose()}
});

test('failed steps abort later input and cleanup errors stay visible while the run lock is released',async()=>{
const opts={touchFail:true,restoreFail:true},s=nativeSetup(opts);try{const r=await s.lib.playthroughRun({steps:[...nativeSteps,{id:'later',action:{kind:'wait',duration_ms:0}}],timeout_ms:500});assert.equal(r.results[0].status,'error');assert.match(r.results[0].error,/touch failed/);assert.equal(r.results[1].status,'not_run');assert.equal(r.cleanup.success,false);assert.ok(r.cleanup.errors.some(e=>e.operation==='restore_input_session'));assert.ok(s.calls.includes('clear_runtime'));assert.equal(s.active(),false);assert.equal(s.callbacks.size,0);opts.touchFail=opts.restoreFail=false;assert.equal((await s.lib.playthroughRun({steps:nativeSteps,timeout_ms:500})).cleanup.success,true);}finally{s.dispose()}
});

test('project switches skip restoration into the new project and mark remaining steps not_run',async()=>{
for(const opts of [{changeProject:true},{movePath:true}]){const s=nativeSetup(opts);try{const r=await s.lib.playthroughRun({steps:[...nativeSteps,{id:'later',action:{kind:'wait',duration_ms:0}}],timeout_ms:500});assert.match(r.results[0].error,/PROJECT_CONTEXT_CHANGED/);assert.equal(r.results[1].status,'not_run');assert.equal(r.cleanup.success,false);assert.ok(s.calls.includes('clear_owned_input'));assert.ok(s.calls.includes('clear_runtime'));assert.equal(s.calls.some(x=>Array.isArray(x)&&x[0]==='restore'),false);assert.equal(s.calls.includes('up'),false);}finally{s.dispose()}}
});

test('log budgets, active recording and execution deadlines never silently pass',async()=>{
const s=nativeSetup({burst:true});try{const r=await s.lib.playthroughRun({steps:nativeSteps,max_logs:1,timeout_ms:500});assert.ok(r.capture.overflow>=2);assert.equal(r.logs.length,1);}finally{s.dispose()}
const n=nativeSetup({noFrames:true});try{const r=await n.lib.playthroughRun({steps:nativeSteps,timeout_ms:5});assert.equal(r.results[0].status,'error');assert.match(r.results[0].error,/NO_FRESH_PREVIEW_FRAME|TIMEOUT/);assert.equal(n.bus.listenerCount('PreviewTextureUpdated'),0);}finally{n.dispose()}
const busy=nativeSetup({recording:true});try{await assert.rejects(busy.lib.playthroughRun({steps:nativeSteps}),/PLAYTHROUGH_BUSY/);assert.equal(busy.calls.includes('subscribe'),false);}finally{busy.dispose()}
});

test('MCP requires explicit assertions and forwards project binding with a complete report',async()=>{
const calls=[],p=[step('a',[{kind:'log',match:'exact',text:'ok',min:1}])],e=execution(p,{a:[log('ok')]});const server=createServer({official:{listTools:async()=>[],callJson:async()=>({instances:[{instance_id:'1',project_path:'/project'}]})},callPlugin:async(...a)=>(calls.push(a),e),framesDir:()=>tmpdir('xs-play-mcp-')});const[a,b]=InMemoryTransport.createLinkedPair(),client=new Client({name:'test',version:'0'});await Promise.all([server.connect(a),client.connect(b)]);try{const bad=await client.callTool({name:'playthrough_test',arguments:{project_path:'/project',steps:[step('none')]}});assert.equal(bad.isError,true);assert.equal(calls.length,0);const good=await client.callTool({name:'playthrough_test',arguments:{instance_id:'1',steps:p}});assert.equal(!!good.isError,false);const r=JSON.parse(good.content[0].text);assert.equal(r.success,true);assert.equal(calls[0][0],'playthrough_run');assert.equal(calls[0][1].expected_project_path,'/project');assert.equal(calls[0][2].projectPath,'/project');assert.equal(fs.existsSync(r.report_file),true);}finally{await client.close()}
});
