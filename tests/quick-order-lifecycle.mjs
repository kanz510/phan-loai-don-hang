import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const read=path=>fs.readFileSync(new URL('../'+path,import.meta.url),'utf8');

async function updater({pending=false,busy=false,accept=false}={}){
  const state={pending,busy,accept,reloads:[],prompts:0},nodes=[],listeners={};
  const element=()=>({style:{},listeners:{},setAttribute(){},append(){},addEventListener(name,fn){this.listeners[name]=fn;}});
  const document={hidden:false,body:{dataset:{},append(){}},querySelector:selector=>selector.includes('app-version')?{content:'old'}:null,querySelectorAll:()=>[],addEventListener(name,fn){listeners[name]=fn;},createElement(){const node=element();nodes.push(node);return node;}};
  const ctx={document,window:{quickOrderState:{hasPending:()=>state.pending,isBusy:()=>state.busy},addEventListener(){}},location:{href:'https://example.test/index.html',pathname:'/index.html',replace:href=>state.reloads.push(href)},confirm:()=>{state.prompts++;return state.accept;},sessionStorage:{getItem(){return null;},setItem(){}},URL,AbortController,Date,setTimeout:()=>1,clearTimeout(){},DOMParser:class{parseFromString(){return{querySelector:()=>({content:'new'})};}},fetch:async()=>({ok:true,text:async()=>'<html></html>'})};
  vm.runInNewContext(read('app-update.js'),ctx);
  for(let i=0;i<8;i++)await Promise.resolve();
  return{state,button:nodes[2]};
}
let app=await updater();assert.equal(app.state.reloads.length,1,'idle page updates');
app=await updater({pending:true});assert.equal(app.state.reloads.length,0,'pending quick drafts block automatic reload');
app.button.listeners.click();assert.equal(app.state.prompts,1);assert.equal(app.state.reloads.length,0,'declined update retains drafts');
app.state.accept=true;app.button.listeners.click();assert.equal(app.state.reloads.length,1,'explicit discard allows manual update');
app=await updater({busy:true,accept:true});app.button.listeners.click();assert.equal(app.state.reloads.length,0);assert.equal(app.state.prompts,0,'in-flight/uncertain writes cannot be discarded by the updater');
console.log('PASS: automatic updates protect quick drafts and active or uncertain imports.');

// A new authenticated identity must clear drafts before the new user's data is shown.
const trace=[];
const ctx={window:{accountToolsReset(){},quickOrderState:{resetForSession(){trace.push('reset');}}},authEpoch:1,activeUser:{id:'old'},authorized:true,orders:[{id:1}],commissionAuditRows:[],commissionAuditReady:true,commissionAuditError:'',dataLoaded:true,editorReady:true,editId:null,editVersion:null,pollTimer:null,channel:null,page:'index',refreshSeq:0,busy:true,document:{hidden:false,body:{dataset:{}},querySelectorAll:()=>[]},$:()=>null,setText(){},clearInterval(){},setInterval:()=>1,render(){trace.push('render:'+ctx.authorized);},cloud:{member:async()=>{trace.push('member');throw Error('not a member');}},errorText:e=>e.message};
vm.createContext(ctx);vm.runInContext(read('app-auth.js'),ctx);
await vm.runInContext("applySession({user:{id:'new'}})",ctx);
assert.equal(ctx.authEpoch,2);assert.deepEqual(trace.slice(0,2),['reset','render:false']);assert.equal(ctx.orders.length,0);assert.equal(ctx.authorized,false);assert.equal(ctx.busy,false,'old account must not keep the new account busy');
console.log('PASS: account changes discard in-memory import data before membership/data refresh.');
