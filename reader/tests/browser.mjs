import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../../',import.meta.url)), shots=join(root,'shots');
const site=new URL(process.env.FOLIO_TEST_URL || 'http://127.0.0.1:5173/');
assert.ok(['127.0.0.1','localhost'].includes(site.hostname),'仅测试本机服务');
const kind=process.argv[2] || 'desktop'; assert.ok(['desktop','mobile'].includes(kind));
const mobile=kind==='mobile', [width,height]=mobile?[390,844]:[1440,900];
let chrome=process.env.CHROME_BIN;
if(!chrome){for(const candidate of ['/usr/bin/chromium','/opt/google/chrome/chrome','/usr/bin/google-chrome']){try{await access(candidate);chrome=candidate;break;}catch{}}}
assert.ok(chrome,'请用 CHROME_BIN 指定已安装的 Chromium/Chrome');
const dir=await mkdtemp(join(tmpdir(),'folio-browser-')), profile=join(dir,'profile');
await mkdir(shots,{recursive:true});
const ch=spawn(chrome,['--headless=new','--disable-gpu','--disable-extensions','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']});
const browserWS=await new Promise((ok,no)=>{let s='';ch.stderr.on('data',b=>{s+=b;const m=s.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m)ok(m[1]);});ch.once('exit',c=>no(Error('Chrome exited '+c+': '+s.slice(-800))));});
const pages=await fetch(browserWS.replace('ws:','http:').replace(/\/devtools\/browser\/.*/, '/json/list')).then(r=>r.json());
const ws=new WebSocket(pages.find(t=>t.type==='page').webSocketDebuggerUrl);await once(ws,'open');
let id=0;const pending=new Map(), errors=[], badRequests=[], responses=new Map();
ws.addEventListener('message',e=>{
 const v=JSON.parse(e.data);
 if(v.id){const h=pending.get(v.id);if(h){pending.delete(v.id);if(v.error)h.no(Error(v.error.message));else h.ok(v.result);}}
 else if(v.method==='Runtime.exceptionThrown')errors.push(v.params.exceptionDetails.exception?.description||v.params.exceptionDetails.text);
 else if(v.method==='Network.responseReceived'){
  const {status,url,mimeType}=v.params.response;
  responses.set(url,{status,mimeType});
  if(status>=400)badRequests.push([status,url]);
 }
});
function send(method,params={}){return new Promise((ok,no)=>{const n=++id;pending.set(n,{ok,no});ws.send(JSON.stringify({id:n,method,params}));});}
async function js(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||expression);return r.result.value;}
async function wait(expr){const until=Date.now()+10000;while(Date.now()<until){if(await js(expr))return;await new Promise(r=>setTimeout(r,40));}throw Error('Timed out waiting for '+expr+': '+await js('document.body.innerText.slice(-1400)'));}
async function click(sel){
 const selector=JSON.stringify(sel);await wait(`!!document.querySelector(${selector})`);
 const pt=await js(`(()=>{const e=document.querySelector(${selector});e.scrollIntoView({block:'center',inline:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,visible:r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth}})()`);
 assert.ok(pt.visible,'Control must be visible: '+sel);
 for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,x:pt.x,y:pt.y,button:'left',clickCount:1});
}
async function write(sel,text){await js(`document.querySelector(${JSON.stringify(sel)}).focus()`);await send('Input.insertText',{text});}
async function fill(sel,text){await js(`document.querySelector(${JSON.stringify(sel)}).select()`);await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});await write(sel,text);}
async function key(key,code=key,vk=0){
 const event={key,code,windowsVirtualKeyCode:vk};
 // Chromium creates the native button-activating keypress from Enter's text.
 if(key==='Enter')await send('Input.dispatchKeyEvent',{...event,type:'keyDown',text:'\r'});
 else await send('Input.dispatchKeyEvent',{...event,type:'rawKeyDown'});
 await send('Input.dispatchKeyEvent',{...event,type:'keyUp'});
}
async function tab(shift=false){const modifiers=shift?8:0;await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers});}
async function shot(name){
 await wait(`!document.querySelector('#notice.show') && (!document.querySelector('#notice') || getComputedStyle(document.querySelector('#notice')).opacity==='0')`);
 await js(`Promise.all(document.getAnimations().filter(a=>a.effect.getComputedTiming().endTime!==Infinity).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
 const v=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
 await writeFile(shots+'/'+name+'.png',Buffer.from(v.data,'base64'));
}
const trigger = s=>`[data-act="${s}"]`;
async function upload(path){if(!await js(`document.querySelector('.lib-page')`))await click('.brand-button');const doc=await send('DOM.getDocument');const input=await send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#import-file'});await send('DOM.setFileInputFiles',{files:[path],nodeId:input.nodeId});}
async function fit(){
 if(mobile){
  const covered=await js(`(()=>{
   const link=document.querySelector('.site-return');
   if(!link||document.querySelector('dialog[open]'))return [];
   const r=link.getBoundingClientRect();
   return document.elementsFromPoint(r.left+r.width/2,r.top+r.height/2).filter(el=>el.closest('main')&&el.matches('p,h1,h2,h3,li,a,button,input,textarea,img')).map(el=>el.tagName);
  })()`);
  assert.deepEqual(covered,[],'Return link must not cover reader text or controls');
 }
 const r=await js(`(()=>{const main=document.querySelector('#main'),dialog=document.querySelector('dialog[open]');return {width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth,main:main.scrollWidth,mainWidth:main.clientWidth,dialog:dialog?.scrollWidth,dialogWidth:dialog?.clientWidth}})()`);
 assert.equal(r.width,width);assert.equal(r.height,height);assert.ok(r.scroll<=width,JSON.stringify(r));assert.ok(r.main<=r.mainWidth+1,JSON.stringify(r));if(r.dialogWidth)assert.ok(r.dialog<=r.dialogWidth+1,JSON.stringify(r));return r;
}
async function blankBoxes(){return js(`[...document.querySelectorAll('.blank-wrap')].map(w=>{const a=w.getBoundingClientRect(),b=document.querySelector('#pdf-img').getBoundingClientRect();return {x:(a.x-b.x)/b.width,y:(a.y-b.y)/b.height,w:a.width/b.width,h:a.height/b.height}})`) }
async function enterOn(sel){
 const selector=JSON.stringify(sel);
 // Finish the previous view's scheduled focus before moving to its next action.
 await js(`new Promise(resolve=>requestAnimationFrame(()=>{document.querySelector(${selector}).focus();resolve(true)}))`);
 assert.ok(await js(`document.activeElement.matches(${selector})`),sel);await key('Enter','Enter',13);
}
async function motion(value){await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value}]});}
async function welcomeLayout(reduced){
 await fit();
 const state=await js(`(()=>{
  const inner=document.querySelector('.welcome-inner'),primary=document.querySelector('.welcome-primary'),s=getComputedStyle(inner);
  const inView=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight};
  const r=primary.getBoundingClientRect();
  return {heading:inView(document.querySelector('#welcome-title')),button:inView(primary)&&primary.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),name:s.animationName,duration:parseFloat(s.animationDuration),iterations:s.animationIterationCount,transition:Math.max(...[s,getComputedStyle(primary)].flatMap(style=>style.transitionDuration.split(',').map(parseFloat)))};
 })()`);
 assert.ok(state.heading&&state.button,`Welcome hero clipped or covered: ${JSON.stringify(state)}`);
 if(reduced){
  assert.ok(state.name==='none'||state.duration<=.001,JSON.stringify(state));
  assert.ok(state.transition<=.001,JSON.stringify(state));
 }else{
  assert.notEqual(state.name,'none');assert.equal(state.iterations,'1');assert.ok(state.duration>0&&state.duration<=.18,JSON.stringify(state));
 }
 await wait(`getComputedStyle(document.querySelector('.welcome-inner')).opacity==='1'`);
}
async function searchEscape(){await key('Escape','Escape',27);await wait(`!document.querySelector('dialog[open]') && document.activeElement.matches('.top-tools [data-act=find]')`);}
async function zoomTo(percent){
 const current=await js(`Number(document.querySelector('.zoom-select').value)*100`),up=percent>current;
 if(mobile)await js(`document.querySelector('.zoom-select').focus()`);
 for(let i=0;i<Math.round(Math.abs(percent-current)/20);i++){
  if(mobile)await key(up?'ArrowDown':'ArrowUp',up?'ArrowDown':'ArrowUp',up?40:38);
  else await click(trigger(up?'larger':'smaller'));
 }
 await wait(`document.querySelector('.zoom span').textContent==='${percent}%'`);
}
function sameBoxes(actual,expected,stage){
 assert.equal(actual.length,expected.length,stage);
 actual.forEach((box,i)=>{for(const coord of ['x','y','w','h'])assert.ok(Math.abs(box[coord]-expected[i][coord])<.002,`${stage}: blank ${i+1} ${coord}: ${box[coord]} vs ${expected[i][coord]}`);});
}
async function anchoredPractice(){
 await wait(`document.querySelector('#pdf-img')?.naturalWidth && document.activeElement.id==='blank-0'`);
 if(mobile)await shot('mobile-practice');
 await zoomTo(100);
 const base=await blankBoxes();
 sameBoxes(base,[{x:.33334,y:.242583,w:.106669,h:.04}],'page two at 100%');
 await zoomTo(160);await fit();sameBoxes(await blankBoxes(),base,'160%');
 const cover=await js(`(()=>{
  const field=document.querySelector('.blank-wrap input'),ctx=document.createElement('canvas').getContext('2d');
  ctx.fillStyle=getComputedStyle(field).backgroundColor;ctx.fillRect(0,0,1,1);
  let opacity=1;for(let e=field;e;e=e.parentElement)opacity*=Number(getComputedStyle(e).opacity);
  return {alpha:ctx.getImageData(0,0,1,1).data[3],opacity};
 })()`);
 assert.deepEqual(cover,{alpha:255,opacity:1},'The PDF answer must be covered by an opaque input');
 await js(`document.querySelector('.pdf-scroll').focus()`);
 const start=await js(`document.querySelector('.pdf-scroll').scrollLeft`);await key('ArrowRight','ArrowRight',39);
 await wait(`document.querySelector('.pdf-scroll').scrollLeft>${start}`);
 sameBoxes(await blankBoxes(),base,'panned at 160%');await fit();
 await zoomTo(100);sameBoxes(await blankBoxes(),base,'restored to 100%');
}
async function wrongBlank(){
 await fill('#blank-0','共用这些地址映射');await key('Enter','Enter',13);
 await wait(`document.querySelector('#feedback').innerText.includes('第 1 空')`);
 assert.ok(await js(`document.querySelector('#blank-0').matches('[data-state=bad][aria-invalid=true]:not(:disabled):not([readonly])')`));
 await fit();await js(`document.querySelector('#feedback').scrollIntoView({block:'center'})`);await shot(kind+'-wrong');
}
try{
 await send('Runtime.enable');await send('Network.enable');await send('Page.enable');await send('DOM.enable');
 await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});await motion('no-preference');
 await send('Page.navigate',{url:site.href});await wait(`document.querySelector('main#main.welcome-page[aria-labelledby=welcome-title] .welcome-primary[data-act=open][data-id]')`);await js('document.fonts.ready.then(()=>true)');
 const staticDemo=await js('Boolean(window.FOLIO_STATIC)'),last=`localStorage.getItem('folio.v1.last')`;
 assert.equal(await js('document.title'),'主动阅读 · AI 沉浸式记忆训练助手');
 assert.equal(await js(`document.querySelectorAll('h1').length`),1);
 assert.ok(!await js(`document.querySelector('.workspace,#pdf-img,#checkpoint')`));assert.equal(await js(last),null);
 await welcomeLayout(false);await shot(kind+'-welcome');
 await click(trigger('theme'));assert.equal(await js('document.documentElement.dataset.theme'),'dark');await welcomeLayout(false);await shot(kind+'-welcome-dark');
 await motion('reduce');await click(trigger('theme'));assert.equal(await js('document.documentElement.dataset.theme'),'light');await welcomeLayout(true);
 await click('.welcome-page [data-act=library]');await wait(`document.querySelector('.lib-page')`);await fit();assert.equal(await js(last),null);
 assert.equal(await js(`document.querySelector('.lib-state').textContent`),'未开始');assert.ok(!await js(`document.querySelector('.lib-last time')`));
 if(staticDemo){
  assert.match(await js(`document.querySelector('.lib-import').innerText`),/在线站点只加载内置讲义/);
  assert.ok(!await js(`document.querySelector('#import-file,[data-act=pick]')`));
 }
 await click('.topbar [data-act=welcome]');await wait(`document.activeElement.matches('main.welcome-page')`);assert.equal(await js(last),null);
 await tab();assert.ok(await js(`document.activeElement.matches('.welcome-primary')`),'Tab from welcome main should focus the sample action');
 const demoId=await js(`document.activeElement.dataset.id`);await key('Enter','Enter',13);
 await wait(`document.querySelector('#pdf-img')?.naturalWidth>0 && document.querySelector('#checkpoint')`);
 assert.equal(await js(last),demoId);assert.ok(await js(`document.activeElement.matches('main.reader-scroll')`));
 assert.equal(await js(`document.querySelector('.page-nav span').innerText.trim()`),'01 / 03');
 console.log(kind,'reader entry',await fit());await shot(kind+'-reader');
 await click('[data-act="theme"]');assert.equal(await js('document.documentElement.dataset.theme'),'dark');await fit();await click('[data-act="theme"]');
 if(mobile){
  assert.equal(await js('getComputedStyle(document.querySelector(".left-rail")).display'),'none');
  assert.equal(await js('document.querySelector(".mode-switch [data-act=pdf]").getAttribute("aria-pressed")'),'true');
  await click('.mobile-menu[data-act=outline]');await wait(`document.querySelector('dialog.outline[open]')`);
  await click('dialog .outline [data-page="1"][aria-disabled=true]');assert.equal(await js(`document.querySelector('.page-nav span').innerText.trim()`),'01 / 03');await key('Escape','Escape',27);
  await click('.source-mark');await wait('document.querySelector("dialog.study[open]")');await fit();await shot('mobile-margin');await click('dialog .source-ref');await wait('document.activeElement.matches(".source-mark")');
  await click('[data-act="text"]');await wait('document.querySelector(".flow-page")');await click('.flow-mark');await wait('document.querySelector("dialog.study[open]")');await click('dialog [data-act="figure"]');await wait('document.querySelector("#pdf-img")?.naturalWidth');await zoomTo(120);assert.equal(await js('document.querySelector(".page-frame").style.getPropertyValue("--zoom")'),'1.2');await fit();await click('[data-act="text"]');
 }else{
  await click('.source-mark');assert.ok(await js('document.activeElement.matches(".right-rail button.source-ref[data-act=source]")'));await shot('desktop-margin');await click('.right-rail .source-ref');assert.ok(await js('document.activeElement.matches(".source-mark")'));
  const pos=()=>js(`(()=>{let a=document.querySelector('.source-mark').getBoundingClientRect(),b=document.querySelector('.pdf-sheet').getBoundingClientRect();return [(a.x-b.x)/b.width,(a.y-b.y)/b.height,a.width/b.width,a.height/b.height]})()`);
  const rect=await pos();await click(trigger('larger'));const rect2=await pos();rect.forEach((v,i)=>assert.ok(Math.abs(v-rect2[i])<.002));await fit();await click(trigger('smaller'));
  await click('.desktop-toggle[data-act="outline"]');assert.ok(await js('document.querySelector(".workspace").classList.contains("without-left")'));await click('.desktop-toggle[data-act="outline"]');
  await click('.outline [data-page="1"]');assert.equal(await js('document.querySelector(".page-nav span").innerText.trim()'),'01 / 03');
 }
 await click('.top-tools [data-act="find"]');await write('#doc-search','快照');await wait('document.querySelector(".empty-text")');assert.ok(!await js('document.querySelector(".hit")'));await searchEscape();
 await click('.page-nav [data-act="next"]');await wait('document.querySelector("#blank-0")');
 assert.equal(await js('document.querySelectorAll(".blank-field").length'),2);
 await wait('document.activeElement.id==="blank-0"');await tab();assert.equal(await js('document.activeElement.id'),'blank-1');await tab(true);assert.equal(await js('document.activeElement.id'),'blank-0');
 const blankLabel=await js('document.querySelector("#blank-1").getAttribute("aria-label")');assert.ok(blankLabel.includes('5 个字')&&!blankLabel.includes('另一块内存'),blankLabel);
 if(!mobile){
  const boxes=await blankBoxes();assert.equal(boxes.length,2);assert.ok(boxes.every(b=>b.y>0&&b.y<.8),JSON.stringify(boxes));
  await shot('desktop-practice');
  await click('[data-act="explain"]');await wait('document.querySelector("#answer")');await shot('desktop-composer');
  await write('#answer','线程是程序。');await click('#submit-answer');await wait('document.querySelector(".fallback-note")');await wait('document.querySelector("#blank-0")');
  assert.ok(!await js('document.querySelector("#answer")'));
  await enterOn('[data-act=back-to-answer]');await wait('document.querySelector("#answer")');assert.equal(await js('document.querySelector("#answer").value'),'线程是程序。');
  await enterOn('[data-act=use-blanks]');await wait('document.querySelector("#blank-0")');
  await js(`document.querySelector('#blank-0').focus()`);
  const prevented=await js(`(()=>{const e=new ClipboardEvent('paste',{bubbles:true,cancelable:true});document.querySelector('#blank-0').dispatchEvent(e);return e.defaultPrevented})()`);assert.ok(prevented);assert.ok((await js('document.querySelector("#feedback").innerText')).includes('手动'));
  await wrongBlank();
  await enterOn('[data-act=read]');await wait('!document.querySelector(".blank-field")');assert.ok(await js('document.querySelector(".source-mark, .flow-mark")'));
  await enterOn('[data-act=practice]');await wait('document.querySelector("#blank-0")');assert.equal(await js('document.querySelector("#blank-0").value'),'共用这些地址映射');
 }else{
  assert.equal(await js('document.querySelectorAll(".flow-blank-field").length'),2);
  assert.equal(await js('document.querySelector(".extra-source")'),null);
  await click('.mobile-menu[data-act="study"]');await wait('document.querySelector("dialog.study[open]")');await fit();await click('dialog .source-ref');await wait('document.activeElement.matches(".flow-mark, p")');
  await js(`document.querySelector('#blank-0').focus()`);
  await send('Emulation.setDeviceMetricsOverride',{width,height:490,deviceScaleFactor:1,mobile:true});await wait('document.querySelector("#blank-0").getBoundingClientRect().bottom <= visualViewport.height');assert.equal(await js('document.activeElement.id'),'blank-0');
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
 }
 await fill('#blank-0','共用这份地址映射');assert.equal(await js('document.querySelector("#blank-0").value'),'共用这份地址映射');await fill('#blank-1','另一块内存');await wait('document.querySelector(".unlock-row")');assert.equal(await js('document.querySelector(".page-nav span").innerText.trim()'),'01 / 03');assert.ok(await js('document.querySelector(".continuation")'));
 await click('.unlock-row [data-act="next"]');await wait('document.querySelector(".page-nav span").innerText.trim()==="02 / 03"');
 if(mobile)await click('[data-act="pdf"]');
 await wait('document.querySelector("#pdf-img")?.naturalWidth>0');assert.equal(await js('document.querySelectorAll(".blank-field").length'),0);
 await click('.page-nav [data-act="next"]');await wait('document.querySelector("#blank-0")');assert.equal(await js('document.querySelectorAll(".blank-field").length'),1);
 await anchoredPractice();
 const label=await js(`document.querySelector('#blank-0').getAttribute('aria-label')`);assert.ok(label.includes('4 个字')&&!label.includes('地址空间'),label);
 if(mobile){await click('.mobile-menu[data-act=study]');await wait(`document.querySelector('dialog.study[open]')`);await fit();}
 const notes=mobile?'dialog.study':'.right-rail';
 assert.match(await js(`document.querySelector('${notes} blockquote').innerText`),/〔　〕/);
 assert.doesNotMatch(await js(`document.querySelector('${notes}').innerText`),/地址空间/);
 if(mobile)await key('Escape','Escape',27);
 await click('.top-tools [data-act="find"]');await write('#doc-search','地址空间');await wait('document.querySelector(".hit")');const hits=await js(`[...document.querySelectorAll('.hit span')].map(el=>el.innerText)`);assert.ok(hits.some(t=>t.includes('〔　〕'))&&hits.every(t=>!t.includes('地址空间')),JSON.stringify(hits));await searchEscape();
 await js(`document.querySelector('#blank-0').focus()`);await send('Input.imeSetComposition',{text:'di',selectionStart:2,selectionEnd:2});assert.equal(await js('document.querySelector("#blank-0").getAttribute("aria-invalid")'),null);assert.ok(!await js('document.querySelector(".unlock-row")'));
 await send('Input.insertText',{text:'地址空间'});await wait('document.querySelector(".unlock-row")');
 await click('.unlock-row [data-act="next"]');await wait('document.querySelector(".chapter-end") && document.querySelector("#pdf-img")?.naturalWidth>0');assert.ok(!await js(`document.querySelector('.summary-page')`));
 await click('.chapter-end button');await wait('document.querySelector(".summary-page")');await fit();await shot(kind+'-summary');assert.match(await js('document.querySelector(".summary-total dd").innerText'),/02\s*\/\s*02/);
 const reviews=await js(`[...document.querySelectorAll('.summary-retry')].map(e=>e.innerText)`);assert.equal(reviews.length,2);assert.ok(reviews.every(text=>text.includes('经原文填空核对')),JSON.stringify(reviews));
 const reviewText=await js('document.querySelector(".summary-practice").innerText');
 if(mobile){
  assert.ok(reviewText.includes('没有记录到误答'),reviewText);
  // First verify the clean summary; make and correct a real mobile error in review.
  await click('[data-act=retry-at][data-page="0"]');await wait(`document.activeElement.id==='blank-0'`);await wrongBlank();
  await fill('#blank-0','共用这份地址映射');await fill('#blank-1','另一块内存');await wait(`document.querySelector('.unlock-row')`);
  await click('.unlock-row [data-act=next]');await click(trigger('retry'));
 }else{
  assert.ok(reviews[0].includes('曾有误答')&&reviews[0].includes('第 1 页'),reviewText);
  await click('[data-act=retry-at][data-page="1"]');
 }
 await wait('document.querySelector("#blank-0")');await click(trigger('end-review'));await click(trigger('retry'));await wait(`document.activeElement.id==='blank-0'`);
 await fill('#blank-0','地址空间');await wait(`document.querySelector('.unlock-row')`);
 assert.deepEqual(await js(`JSON.parse(localStorage.getItem('folio.v1.'+${JSON.stringify(demoId)})).passed`),[0,1],'Review must not double count passed gates');
 await send('Page.reload',{ignoreCache:true});await wait('document.querySelector(".unlock-row")');assert.equal(await js('document.querySelector(".page-nav span").innerText.trim()'),'02 / 03');assert.ok(!await js(`document.querySelector('.welcome-page')`));
 await click('.brand-button');await wait('document.querySelector(".lib-page")');await fit();await shot(kind+'-library');await js('document.querySelector("#library-search").focus()');await send('Input.imeSetComposition',{text:'cao',selectionStart:3,selectionEnd:3});await send('Input.insertText',{text:'操作'});await wait('document.querySelector("#library-search").value==="操作"');assert.ok(await js('document.querySelector(".lib-open")'));await js('document.querySelector("#library-search").select()');await key('Backspace','Backspace',8);await click('[data-act="filter"][data-filter="done"]');assert.ok(await js('document.querySelector(".lib-open")'));
 if(!staticDemo&&!mobile){
  const sample=dir+'/学习笔记.txt';await writeFile(sample,'磁盘把数据保存在非易失介质上。\n系统重启后仍可读取已写入磁盘的数据。');await upload(sample);await wait('document.title.includes("学习笔记")');await wait('document.querySelector(".checkpoint")');await click('[data-act="practice"]');await wait('document.querySelector(".blank-field")');await wait('document.querySelector(".flow-page")');
  await send('Page.reload',{ignoreCache:true});await wait('document.title.includes("学习笔记")');await upload(join(root,'reader/public/processes.pdf'));await wait('document.title.startsWith("processes")');await wait('document.querySelector("#pdf-img")?.naturalWidth>0');await fit();await click('[data-act="practice"]');await wait('document.querySelector(".blank-field")');await wait('document.querySelector("#pdf-img")?.naturalWidth>0');await shot('imported-pdf');
  await click('.brand-button');await js(`(()=>{const data=new DataTransfer();data.items.add(new File(['正文需要理解，也需要自己组织语言。'],'拖入的资料.txt',{type:'text/plain'}));document.getElementById('drop-zone').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));})()`);await wait('document.title.startsWith("拖入的资料")');await wait('document.querySelector(".checkpoint")');await click('[data-act="practice"]');await wait('document.querySelector(".blank-field")');
  const old=dir+'/旧稿.ppt';await writeFile(old,'not a ppt');await upload(old);await wait('document.querySelector("#import-state")?.textContent.includes("另存")');
 }
 assert.deepEqual(errors,[]);assert.deepEqual(badRequests,[]);
 if(staticDemo&&site.pathname==='/folio/'){
  for(const [file,mime] of [['src/welcome.js',/javascript/],['src/welcome.css',/^text\/css$/],...[1,2,3].map(n=>[`processes-${n}.png`,/^image\/png$/])]){
   const response=responses.get(new URL(file,site).href);assert.ok(response?.status===200&&mime.test(response.mimeType),`${file}: ${JSON.stringify(response)}`);
  }
  // The classic app also has a deliberately untracked optional config and a CDN font.
  // Its subresources aren't part of the Folio bundle; check the real root page and return.
  await send('Network.setBlockedURLs',{urls:['https://cdn.jsdelivr.net/*']});
  await click('a.site-return[href="/"]');await wait(`location.href===${JSON.stringify(site.origin+'/')} && document.querySelector('#navWorkbench')`);
  await send('Page.navigate',{url:site.href});await wait(`document.querySelector('.workspace #pdf-img')?.naturalWidth>0`);
  assert.equal(await js(`document.querySelector('.page-nav span').innerText.trim()`),'02 / 03');
  assert.deepEqual(badRequests.filter(([,url])=>url.startsWith(site.href)),[]);assert.deepEqual(errors,[]);
 }
 console.log(kind,'completed',staticDemo?'static demo':'local reader');
}finally{ws.close();const stopped=once(ch,'close');ch.kill();await stopped;await rm(dir,{recursive:true,force:true,maxRetries:3});}
