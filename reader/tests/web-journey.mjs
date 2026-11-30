import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

// Synthetic material only. No seeded app state, private accounts, credentials, API mocks or page patches.
const lesson = 'in 1998 we counted 42 items.';
const title = '观察记录：一份教材';
const sentences = ['in 2004 we counted 84 seeds.', 'in 2012 we counted 64 plants.'];
const workbook = sentences.join('\n');
const bookTitle = '两次观察';
const day = 86400000;
const q = JSON.stringify;
const el = sel => `document.querySelector(${q(sel)})`;
const text = sel => `${el(sel)}.textContent.trim()`;
const visible = sel => `!!${el(sel)}?.getClientRects().length`;
const history = `JSON.parse(localStorage.getItem('memtrainer_history::anon') || '[]')`;
const books = `JSON.parse(localStorage.getItem('memtrainer_book::anon') || '[]')`;
const blank = '#passage input';
const blankAt = n => `#passage input[aria-label*="第 ${n} 空"]`;
const first = blankAt(1), second = blankAt(2);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function nextEvent(on, name) {
  return new Promise((resolve,reject)=>{
    const off=on(name,p=>{clearTimeout(timer);off();resolve(p);});
    const timer=setTimeout(()=>{off();reject(Error('Missing CDP event: '+name));},7000);
  });
}

// Open an *existing* IndexedDB, read using a readonly transaction, release the connection each time.
function rows(table) {
  return `(async()=>{if(!(await indexedDB.databases()).some(d=>d.name==='folio-db'))return [];return new Promise((yes,no)=>{const r=indexedDB.open('folio-db');r.onerror=()=>no(r.error);r.onsuccess=()=>{const db=r.result;const tx=db.transaction(${q(table)},'readonly');const get=tx.objectStore(${q(table)}).getAll();tx.oncomplete=()=>{db.close();yes(get.result)};tx.onabort=()=>{db.close();no(tx.error)}}})})()`;
}

async function startRecording({ on, send, dir, out }) {
  const frames = [], writes = [];
  const folder = join(dir, 'screencast');
  await mkdir(folder);
  const off = on('Page.screencastFrame', ({data,metadata,sessionId}) => {
    const name = String(frames.length).padStart(6,'0') + '.jpg';
    frames.push({name,time:metadata.timestamp});
    writes.push(send('Page.screencastFrameAck',{sessionId}),writeFile(join(folder,name),Buffer.from(data,'base64')));
  });
  await send('Page.startScreencast',{format:'jpeg',quality:78,maxWidth:1120,maxHeight:850,everyNthFrame:1});
  return async () => {
    await send('Page.stopScreencast'); off(); await Promise.all(writes);
    assert.ok(frames.length >= 5, `Not enough real screencast frames: ${frames.length}`);
    const list = frames.map(({name,time},i) => `file '${name}'\nduration ${Math.max(.001,(frames[i+1]?.time ?? Date.now()/1000)-time).toFixed(4)}`).join('\n');
    await writeFile(join(folder,'frames.txt'),list+`\nfile '${frames.at(-1).name}'\n`);
    await promisify(execFile)('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','concat','-safe','1','-i','frames.txt','-vf','fps=20,pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libx264','-threads','2','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart',out],{cwd:folder,timeout:15000});
    console.log('  screencast:',frames.length,'captured frames → MP4');
  };
}

async function startTrace({on,send,out}) {
  const events=[];
  const off=on('Tracing.dataCollected',({value})=>{
    // Timing-only trace: never export event args (possibly URLs, stacks or text typed into controls).
    for(const {name,cat,ph,pid,tid,ts,dur} of value)if(['Layout','PrePaint','Paint','UpdateLayoutTree','EventDispatch','RunTask','AnimationFrame','CompositeLayers'].includes(name))events.push({name,cat,ph,pid,tid,ts,dur});
  });
  await send('Performance.enable');
  await send('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline',transferMode:'ReportEvents'});
  return async()=>{
    // Allow short interactive transitions to finish, then sample a genuinely idle view
    // separately from screenshots/recording. Do not claim a lab trace measures field INP.
    await delay(350);
    const {metrics}=await send('Performance.getMetrics');
    const since=metrics.find(m=>m.name==='Timestamp').value*1e6;
    await delay(420);
    await Promise.all([nextEvent(on,'Tracing.tracingComplete'),send('Tracing.end')]);off();
    await send('Performance.disable');
    assert.ok(events.some(e=>e.name==='EventDispatch'),'Trace must contain a real input dispatch');
    await writeFile(out,JSON.stringify({traceEvents:events}));
    const idle=new Set(events.filter(e=>e.ts>=since && ['Layout','Paint'].includes(e.name)).map(e=>Math.floor(e.ts/16000)));
    assert.ok(idle.size<12,`Continuous idle layout/paint in ${idle.size} frame intervals (420 ms)`);
    const inputMaxMs=Math.round(Math.max(...events.filter(e=>e.name==='EventDispatch').map(e=>e.dur||0))/1000);
    console.log('  trace:',{events:events.length,inputMaxMs,idlePaintOrLayoutFrames:idle.size});
  };
}

export async function runWebJourney(driver) {
  const {site,mobile,width,height,kind,dir,shots,on,send,js,wait,click,fill,key,tab,shot}=driver;
  const prefix='web-'+kind;
  const metrics=(w=width,h=height,scale=1)=>send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:scale,mobile});
  const motion=reduce=>send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduce?'reduce':'no-preference'}]});
  const enter=()=>key('Enter','Enter',13), escape=()=>key('Escape','Escape',27);
  const readText=s=>js(text(s));
  const check=async(expr,message)=>assert.ok(await js(expr),message || expr);
  const focus=s=>js(`${el(s)}.focus()`);
  const expectFocus=s=>wait(`document.activeElement.matches(${q(s)})`);
  const report=message=>console.log(prefix,message);
  const screen=async(name,heading=false)=>{
    await wait(`${el('#screen-'+name)}?.matches('.on:not([hidden])')`);
    await check(`document.querySelectorAll('.screen:not([hidden])').length===1`,'Inactive views must leave the navigation tree');
    if(heading)await expectFocus('#screen-'+name+' h1');
  };
  const fit=async()=>{
    const box=await js(`({viewport:innerWidth,layout:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})`);
    assert.ok(box.scroll<=box.layout+1,`Horizontal overflow: ${JSON.stringify(box)}`);
  };
  const snap=async(name)=>{
    await fit();
    // Still evidence is the settled frame; never hide a notice or change page state to get it.
    await js(`Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getComputedTiming().endTime<=1000).map(a=>a.finished)).then(()=>true)`);
    await shot(prefix+'-'+name);
  };
  const pressTab=async(sel)=>{await tab();await check(`${el(sel)}.contains(document.activeElement)`,sel+' must retain Tab');};
  const modal=async(s)=>{await wait(`${el(s)}?.matches('dialog:modal')`);await check(`${el(s)}.contains(document.activeElement)`,s+' initial focus');};
  const dialogEscape=async(s,trigger)=>{await escape();await wait(`!${el(s)}.open`);await expectFocus(trigger);};
  const openDetails=async(host)=>{
    const s=`details:has(${host})`;
    assert.ok(!await js(`${el(s)}.open`),host+' clock should start collapsed');
    await click(s+' > summary');
  };
  const controlKey=async(letter,vk)=>{
    for(const type of ['rawKeyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:letter,code:'Key'+letter.toUpperCase(),windowsVirtualKeyCode:vk,modifiers:2});
  };
  const paste=async(sel,value,replace=false)=>{
    await click(sel);
    if(replace)await controlKey('a',65);
    await js(`navigator.clipboard.writeText(${q(value)})`);
    await controlKey('v',86);
  };
  const backendId=async(sel)=>{
    const {root}=await send('DOM.getDocument');
    const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:sel});
    assert.ok(nodeId,'Missing '+sel);
    return (await send('DOM.describeNode',{nodeId})).node.backendNodeId;
  };
  // Fail fast on accidental confirmations rather than hanging on a blocked JS event loop.
  let confirmHandler=null;
  const surprises=[];
  on('Page.javascriptDialogOpening', p=>{
    if(confirmHandler){const handler=confirmHandler;confirmHandler=null;handler(p.type);}
    else{surprises.push(p.type);void send('Page.handleJavaScriptDialog',{accept:false});}
  });
  const confirm=async(accept,action)=>{
    let timeout;
    const opened=new Promise((resolve,reject)=>{
      timeout=setTimeout(()=>reject(Error('Expected native confirmation was not opened')),3500);
      confirmHandler=type=>{send('Page.handleJavaScriptDialog',{accept}).then(()=>type==='confirm'?resolve():reject(Error('Expected confirm, saw '+type)),reject);};
    });
    try{await Promise.all([opened,action()]);}finally{clearTimeout(timeout);confirmHandler=null;}
  };
  const resetView=async()=>{
    await Promise.all([nextEvent(on,'Page.loadEventFired'),send('Page.reload',{ignoreCache:true})]);
    await wait(`!!${el('#wbDocsList [data-docid]')}`);await screen('workbench');
  };
  const reading=async(expected)=>{
    await screen('practice');await wait(`${el('#passage')}?.textContent.includes(${q(expected)}) && ${visible('#btnRecall')} && !${el('#btnRecall')}.disabled`);
    await check(`!${visible(blank)} && !${visible('#btnNext')}`,'Reading alone cannot unlock the next segment');
    for(const stat of ['#stTime','#stErr','#stTyped'])await check(visible(stat),'Missing reading statistic '+stat);
  };
  const recall=async()=>{await click('#btnRecall');await wait(visible(first));};
  const expectReady=()=>wait(`${el('#btnNext')}.getAttribute('aria-disabled')==='false'`);
  const noAnswer=async(sel,answers)=>{
    const copy=await js(`(()=>{const root=${el(sel)};return [root.textContent,...[root,...root.querySelectorAll('*')].flatMap(e=>['aria-label','title','placeholder','alt'].map(a=>e.getAttribute(a)||''))].join(' ')})()`);
    for(const answer of answers)assert.ok(!copy.includes(answer),'Answer disclosed by '+sel);
  };
  const see=async(sel)=>{await wait(visible(sel));await js(`${el(sel)}.scrollIntoView({block:'nearest'})`);};
  const getReviews=()=>js(rows('reviews'));
  const expectHistory=n=>wait(`${history}.length===${n}`);

  await metrics(); await motion(false);
  await send('Browser.grantPermissions',{origin:site.origin,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
  await Promise.all([nextEvent(on,'Page.loadEventFired'),send('Page.navigate',{url:site.href})]);
  await wait(`${el('#wbDocsList')}?.children.length > 0 && document.readyState==='complete'`);
  await js('document.fonts.ready.then(()=>true)');
  await screen('workbench');
  assert.equal(await js('innerWidth'),width);
  await check(`!${el('#wbProgress')} && !${el('#screen-legacy')} && !${el('#wbDocsList [data-docid]')}`,'New visitor must not see invented progress/documents');
  assert.equal(await js(`${history}.length`),0);
  await wait(`${text('#wbStatDue')}==='0'`);
  await check(`document.querySelectorAll('#reviewPanel').length===1 && document.querySelectorAll('#debugBar').length===1`);
  await snap('workbench');await click('#themeToggle');await check(`document.documentElement.dataset.theme==='dark' && localStorage.getItem('memtrainer_theme')==='dark'`);await snap('dark');await click('#themeToggle');
  await click('#wbStart');await screen('setup',true);await check(`${el('#noteBody')}.hidden && ${el('#noteBody')}.inert`);await snap('prepare');
  await click('#tabBook');await key('ArrowRight','ArrowRight',39);await expectFocus('#tabOcr');
  await check(`${el('#tabOcr')}.getAttribute('aria-selected')==='true' && ${el('#panel-text')}.hidden && !${el('#panel-ocr')}.hidden`);

  // The same real picker/file handles both preview and the missing-token OCR branch. Never start inference.
  const image=join(dir,'observation.svg');
  await writeFile(image,'<svg xmlns="http://www.w3.org/2000/svg" width="180" height="64"><rect width="180" height="64" fill="white"/><text x="12" y="40" font-size="24">42 items</text></svg>');
  await send('Page.setInterceptFileChooserDialog',{enabled:true});
  for(const [button,expect] of [['#btnOcrFileInput','未识别'],['#btnUploadPick','Token']]){
    const [choice]=await Promise.all([nextEvent(on,'Page.fileChooserOpened'),click(button)]);
    assert.ok(choice.backendNodeId,'Expected a native file input chooser');
    await send('DOM.setFileInputFiles',{backendNodeId:choice.backendNodeId,files:[image]});
    await wait(`${text('#ocrState')}.includes(${q(expect)}) && ${el('#thumb')}.naturalWidth===180`);
  }
  await send('Page.setInterceptFileChooserDialog',{enabled:false});await snap('ocr');
  await click('#tabText');await paste('#srcText',workbook);await wait(`${el('#srcText')}.value===${q(workbook)}`);await fill('#textTitle',bookTitle);
  await click('#btnAddBook');await wait(`${books}.some(b=>b.title===${q(bookTitle)} && b.text===${q(workbook)})`);
  await click('#noteToggle');await check(`!${el('#noteBody')}.hidden && !${el('#noteBody')}.inert`);
  await check(`${el('#fontStyle')}.value==='sans'`);
  await focus('#chunk');await key('End','End',35);await wait(`${el('#chunk')}.value==='long'`);
  await check(`${text('#splitInfo')}.length>0 && ${text('#sourcePreview')}.includes('2004')`);
  await click('#noteToggle');await tab();await check(`!${el('#noteBody')}.contains(document.activeElement)`);
  await click('#goModelCfg');await screen('profile');await expectFocus('#modelSettings');
  await check(`${el('#hfToken')}.type==='password' && ${el('#groqKey')}.type==='password' && !${el('#hfToken')}.value && !${el('#groqKey')}.value`);
  // Check persistence only with inert local test markers, then clear before any screenshot, OCR or model operation.
  await fill('#hfToken','test-only-local-marker');await click('#rememberKeys');
  await check(`!!JSON.parse(localStorage.getItem('memtrainer_secrets::anon')||'{}').hfToken`);
  await click('#btnClearKeys');await check(`!${el('#hfToken')}.value && !${el('#groqKey')}.value && !localStorage.getItem('memtrainer_secrets::anon')`);
  const demo=await js(`${el('#demoMode')}.checked`);await click('#demoMode');await check(`${el('#demoMode')}.checked!==${demo} && ${text('#keyState')}.length>0`);await click('#demoMode');
  await see('#modelSettings');await snap('model');
  await click('#navWorkbench');await screen('workbench',true);
  await click('#wbSrcBook');await screen('setup');await check(`${el('#tabBook')}.getAttribute('aria-selected')==='true'`);await fill('#bookSearch',bookTitle);await check(`${text('#bookList')}.includes(${q(bookTitle)})`);
  await click('#navWorkbench');await click('#wbSrcPaste');await modal('#pasteVeil');await pressTab('#pasteVeil');await dialogEscape('#pasteVeil','#wbSrcPaste');
  await click('#wbSrcPaste');await modal('#pasteVeil');assert.match(await readText('#pasteChunk'),/140/);
  await fill('#pasteTitleInput',title);await paste('#pasteText',lesson);await wait(`${el('#pasteText')}.value===${q(lesson)}`);await snap('paste');
  await click('#pasteConfirm');await wait(`${text('#wbDocsList')}.includes(${q(title)}) && !${el('#pasteVeil')}.open`);
  const [doc]=await js(rows('documents'));assert.equal(doc.title,title);assert.equal(doc.segments.length,1);assert.deepEqual(doc.checkpoints.map(c=>c.answer),['1998','42']);
  report('来源 / OCR 预览与缺 Token / 配置 / 真实教材与练习册已区分');

  const stopVideo=await startRecording({...driver,out:join(shots,prefix+'-journey.mp4')});
  const holdFrame=()=>delay(700); // Leave each real decision readable in the short screencast.
  await holdFrame();
  await click('#wbDocsList [data-docid]');await reading(lesson);await snap('read');
  assert.equal(await readText('#toast'),'','Text entry/OCR notices must not follow the reader into a lesson');
  await holdFrame();
  const size=await js(`parseFloat(getComputedStyle(${el('#passage')}.firstElementChild).fontSize)`);
  assert.ok(size >= (mobile?20:21),`Reading text only ${size}px`);
  await recall();assert.equal(await js(`document.querySelectorAll(${q(blank)}).length`),2);
  await noAnswer('#passage',['1998','42']);await noAnswer('#kwTags',['1998','42']);
  await holdFrame();
  await click(first);await send('Input.imeSetComposition',{text:'19',selectionStart:2,selectionEnd:2});
  await enter();await check(`document.activeElement.matches(${q(first)}) && ${text('#stErr')}==='0' && ${text('#stTyped')}==='0'`,'IME candidate Enter must not commit, jump or count as a miss');
  await send('Input.insertText',{text:'1999'});await enter();await wait(`${text('#stErr')}==='1'`);
  await check(`${el(first)}.getAttribute('aria-invalid')==='true' && !${el(first)}.readOnly && !${el('#btnNext')}.disabled`);
  await click('#btnNext');await expectFocus(first);await noAnswer('#toast',['1998','42']);await noAnswer('#blankTip',['1998','42']);await snap('incorrect');
  await holdFrame();
  await click('#btnRead');await reading(lesson);await recall();await check(`${el(first)}.value==='1999' && ${el(first)}.getAttribute('aria-invalid')==='true' && ${text('#stErr')}==='1'`);
  await fill(first,'1998');await wait(`${el(first)}.readOnly`);await holdFrame();
  await fill(second,'４２');await expectReady();await snap('passed');await holdFrame();
  await click('#btnNext');await screen('report',true);await snap('report');await holdFrame();await stopVideo();
  await expectHistory(1);const [record]=await js(history);
  assert.deepEqual([record.title,record.completed,record.segmentsDone,record.segmentCount,record.totalBlanks,record.firstTryCorrect,record.retryCorrect,record.accuracy],[title,true,1,1,2,1,1,50]);
  assert.deepEqual(record.blanks.map(b=>[b.attempts,b.firstTry,b.hint]),[[2,false,false],[1,true,false]]);
  assert.match(await readText('#rFirst'),/1\s*\/\s*2/);assert.match(await readText('#rSeg'),/1\s*\/\s*1/);assert.equal(await readText('#rAcc'),'50%');assert.ok((await readText('#reportSource')).includes(title));assert.match(await readText('#rTime'),/\d+:\d{2}/);
  await wait(`${rows('reviews')}.then(r=>r.length===2)`);
  const scheduled=await getReviews();assert.ok(scheduled.every(r=>r.docId===doc.docId && r.interval===1 && r.nextReviewAt===r.learnedAt+day));
  report('1/1 段 · 首次正确 1/2 · 一次纠正 · 一条 completed · 两条真实次日复习');

  // Repeat must reopen this document, not the different text deliberately left in setup.
  await click('#btnAgain');await reading(lesson);await recall();
  const node=await backendId(first);
  await click('#themeToggle');await click('#themeToggle');
  await click('#pTocToggle');await modal('#pTocCol');await noAnswer('#pToc',['1998','42']);await pressTab('#pTocCol');await snap('contents');await dialogEscape('#pTocCol','#pTocToggle');
  await click('#pReviewToggle');await modal('#pReviewCol');await check(`${el('#pReviewCol')}.contains(${el('#reviewPanel')})`);await pressTab('#pReviewCol');await click('#pReviewClose');await expectFocus('#pReviewToggle');
  assert.equal(await backendId(first),node,'Theme/tools must not replace the inline input');
  const stopTrace=await startTrace({...driver,out:join(shots,prefix+'-input-trace.json')});
  const original=await backendId(first);
  await click(first);await send('Input.imeSetComposition',{text:'19',selectionStart:2,selectionEnd:2});
  await click('#themeToggle');await click('#themeToggle');await click('#pTocToggle');await modal('#pTocCol');
  await motion(true);await dialogEscape('#pTocCol','#pTocToggle');
  assert.equal(await backendId(first),original);assert.equal(await readText('#stErr'),'0');
  await stopTrace();
  await paste(first,lesson,true);await wait(`${el(first)}.value===${q(lesson)}`);await check(`${el(second)}.value==='' && ${el('#btnNext')}.getAttribute('aria-disabled')==='true'`,'Native paste stays inside a single blank and cannot bypass scoring');
  await fill(first,'19');await click('#btnReveal');await click('#btnReveal');await click('#btnReveal');await click('#btnReveal');await check(`${text('#hintLeft')}==='0'`);
  const typed=await js(`${el(first)}.value`),errors=await readText('#stErr');
  await click('#btnRead');await reading(lesson);await recall();assert.equal(await js(`${el(first)}.value`),typed);assert.equal(await readText('#hintLeft'),'0');assert.equal(await readText('#stErr'),errors);
  await click('#navWorkbench');await click('#navPractice');await screen('practice');assert.equal(await js(`${el(first)}.value`),typed);
  await click('#pTocToggle');await modal('#pTocCol');await check(`${el('#pTocCol')}.getAnimations({subtree:true}).every(a=>a.playState!=='running')`,'Reduced-motion dialog must settle immediately');await dialogEscape('#pTocCol','#pTocToggle');
  await confirm(false,()=>click('#btnQuit'));await screen('practice');assert.equal(await js(`${el(first)}.value`),typed);await expectHistory(1);
  await paste(first,'8',true);await wait(`${el(first)}.readOnly`); // Hinted suffix uses the ordinary scoring path, including native paste.
  await confirm(true,()=>click('#btnQuit'));await screen('setup');await expectHistory(2);
  const interrupted=await js(`${history}[0]`);assert.equal(interrupted.completed,false);assert.equal(interrupted.title,title);assert.equal(interrupted.blanks[0].hint,true);assert.equal(interrupted.blanks[0].firstTry,false);
  await click('#navWorkbench');await openDetails('#debugHostWb');await click('#wbShiftDay');await wait(`${text('#wbStatDue')}==='2' && ${visible('#wbReviewReveal')}`);
  await click('#wbReviewSkip');await click('#wbReviewSkip');await click('#wbReviewAgain');assert.equal(await readText('#wbStatDue'),'2');
  for(const [i,grade] of ['#wbReviewRemember','#wbReviewForget'].entries()){
    const body=await readText('#wbReviewBody');const missing=['1998','42'].filter(a=>!body.includes(a));assert.equal(missing.length,1,'Only the asked-for fact should be absent');
    await noAnswer('#wbReviewCard',missing);await check(`!${el('#wbReviewAnswer')} && !${el('#wbReviewRemember')}`);
    await see('#wbReviewCard');await snap('review-'+(i?'second':'question'));
    await click('#wbReviewReveal');await expectFocus('#wbReviewAnswer');assert.ok((await readText('#wbReviewAnswer')).includes(missing[0]));if(!i)await snap('review-answer');
    await click(grade);await wait(`${text('#wbStatDone')}==='${i+1}'`);
    await expectFocus('#wbReviewBody');
  }
  const graded=await getReviews();assert.deepEqual(graded.map(r=>r.interval).sort(),[1,2]);
  assert.ok(graded.every(r=>r.nextReviewAt===r.lastReviewedAt+r.interval*day && r.lastReviewedAt>=r.learnedAt+day));
  assert.ok(graded.some(r=>r.lastResult==='ok'&&r.correctCount===1&&r.interval===2));assert.ok(graded.some(r=>r.lastResult==='again'&&r.wrongCount===1&&r.interval===1));
  await resetView();await wait(`${text('#wbStatDone')}==='2' && ${text('#wbStatDue')}==='0'`);assert.deepEqual(await getReviews(),graded);
  report('再练同源 · 读练/IME/提示状态 · 退出取消/保存 · 复习跳过、揭示、2/1 天持久化');

  await click('#navProfile');await screen('profile',true);await check(`${visible('#pBody')} && !${visible('#btnLogout')}`);await snap('profile');
  const detail=`#historyList [data-detail="${record.id}"]`;
  await click(detail);await modal('#sessionDetail');await check(`${el('#detailTitle')}.value===${q(title)}`);await pressTab('#sessionDetail');await snap('history-dialog');await dialogEscape('#sessionDetail',detail);
  const renamed='中文长题名'.repeat(10);
  await click(detail);await fill('#detailTitle',renamed);await click('#btnRename');await wait(`${history}.find(r=>r.id===${q(record.id)}).title===${q(renamed)}`);
  await confirm(false,()=>click('#btnDeleteSession'));await modal('#sessionDetail');await expectHistory(2);await click('#detailClose');await expectFocus(detail);
  await resetView();await click('#navProfile');await check(`${text('#historyList')}.includes(${q(renamed)})`);await snap('long-title');
  await click('#profileSettings');await screen('setup');await check(`!${el('#noteBody')}.hidden`);await focus('#chunk');await key('Home','Home',36);await wait(`${el('#chunk')}.value==='short'`);
  await click('#optBig');await check(`document.documentElement.classList.contains('t-big')`);
  await click('#tabText');await fill('#textTitle',bookTitle);await fill('#srcText',workbook);await click('#btnStart');await reading(sentences[0]);
  await check(`parseFloat(getComputedStyle(${el('#passage')}.firstElementChild).fontSize)>=24`,'Large print must be at least 24px');await snap('large-print');
  if(mobile){
    await metrics(width,490);await check(`Math.abs(visualViewport.height-490)<2`);await see('#btnRecall');await snap('short-mobile');
    await recall();await click('#btnRead');await reading(sentences[0]);
    await send('Emulation.setPageScaleFactor',{pageScaleFactor:2});await check('visualViewport.scale===2');await snap('zoom-200');await send('Emulation.setPageScaleFactor',{pageScaleFactor:1});await metrics();
  }else{
    // Desktop 200% layout zoom: half the CSS viewport dimensions at double pixel density, same physical output.
    await metrics(width/2,height/2,2);await check(`innerWidth===${width/2} && devicePixelRatio===2`);await see('#btnRecall');await snap('zoom-200-reflow');await metrics();
  }
  await recall();await click('#pTocToggle');await modal('#pTocCol');await noAnswer('#pToc',['2004','84','2012','64']);
  await check(`${el('#pToc li:nth-child(2) button')}.getAttribute('aria-disabled')==='true'`);
  await click('#pToc li:nth-child(2) button');if(await js(`${el('#pTocCol')}.open`))await dialogEscape('#pTocCol','#pTocToggle');
  assert.match(await readText('#progLabel'),/1\s*\/\s*2/);await fill(first,'2004');await expectFocus(second);
  for(const type of ['rawKeyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:8});
  await expectFocus(first);await fill(second,'84');await expectReady();
  // Two genuine presses at the same coordinates; never call the advance function or click through the overlay.
  await see('#btnNext');const pt=await js(`(()=>{const r=${el('#btnNext')}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  for(const count of [1,2])for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,...pt,button:'left',clickCount:count});
  await wait(`${el('#quizVeil')}.classList.contains('on') && ${visible('#qFill')}`);assert.match(await readText('#progLabel'),/1\s*\/\s*2/);await pressTab('#quizVeil');await snap('quiz');
  await check(`getComputedStyle(${el('#passage')}).visibility==='hidden' && ${el('#mainContent')}.inert`,'The solved passage must not be readable behind the quiz');
  await fill('#qFill','0000');await click('#qSubmit');await check(`${el('#quizVeil')}.classList.contains('on') && !${visible('#qSkipBtn')}`);
  if(mobile){await click('#qSubmit');await click('#qSubmit');await wait(visible('#qSkipBtn'));await click('#qSkipBtn');}
  else{await fill('#qFill','2004');await click('#qSubmit');}
  await reading(sentences[1]);await recall();await fill(first,'2012');await fill(second,'64');await expectReady();await focus(second);await enter();await screen('report');await expectHistory(3);
  const custom=await js(`${history}[0]`);assert.equal(custom.completed,true);assert.equal(custom.quizResult,mobile?'skipped':'ok');assert.equal(custom.segmentCount,2);assert.equal(custom.segmentsDone,2);assert.equal(custom.title,bookTitle);
  assert.deepEqual(await getReviews(),graded);assert.equal((await js(rows('documents'))).length,1);
  await click('#btnAgain');await reading(sentences[0]);await recall();await fill(first,'20');
  await click('#navWorkbench');await confirm(false,()=>click('#wbDocsList [data-docid]'));await expectHistory(3);
  await click('#navPractice');await screen('practice');await check(`${el(first)}.value==='20'`);
  await click('#navWorkbench');await confirm(true,()=>click('#wbDocsList [data-docid]'));await reading(lesson);await expectHistory(4);
  await check(`${history}[0].title===${q(bookTitle)} && !${history}[0].completed`);
  await confirm(true,()=>click('#btnQuit'));await screen('setup');
  await click('#authChip');await screen('auth',true);await check(`${text('#authMode')}.length>0 && !${el('#authEmail')}.value && !${el('#authPwd')}.value`);await snap('account');
  await click('#btnSignin');await wait(`${visible('#authErr')} && ${text('#authErr')}.length>0`);await click('#btnSignup');await check(visible('#authPwd2'));await click('#btnSignup');await check(visible('#authErr'));await click('#btnSignin');await click('#btnForgot');await check(visible('#authErr'));
  if(await js(visible('#tabPhone'))){await click('#tabPhone');await check(visible('#authPhone'));await click('#tabEmail');}
  await click('#authBack');await screen('workbench');
  await click('#wbSrcBuilt');await screen('practice');await wait(visible('#btnRecall'));await check(`!${visible(blank)} && ${text('#passage')}.length>0`);
  assert.ok((await js(rows('documents'))).some(d=>d.source==='builtin'));
  assert.deepEqual(surprises,[],'Unexpected native dialog');
  report('练习册两段 / 真闯关 / 无新增教材复习 · 详情改名刷新、取消删除 · 账号表单、内置试用；未发送任何登录、短信、恢复、云同步或推理请求作为授权服务验证。');
}
