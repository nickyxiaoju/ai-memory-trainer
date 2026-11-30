/* ---------- H. 启动练习 / 报告 / 朗读 ---------------------------------- */

async function startPractice() {
  const selected = Book.selectedText;
  const raw = (selected || $('srcText').value).trim();
  if (!raw) { toast('先选一篇练习册材料，或输入一段文字。', 'warn'); return; }
  const title = selected ? Book.selectedTitle : $('textTitle').value.trim();
  if (selected && Book.selectedBuiltTitle) {
    const builtTitle = Book.selectedBuiltTitle;
    return Workbench.openDoc(null, () => Workbench.resolveDocument(raw, builtTitle));
  }
  return startText(raw, title);
}

function startText(raw, title) {
  return App.startOnce(() => {
    const parts = splitSegments(raw);
    if (!parts.length) { toast('没有可分段的文本。', 'warn'); return; }
    const existing = !title && Store.book().find(item => item.text === raw);
    return beginPractice({ kind: 'text', text: raw, title: title || (existing && existing.title) || titleFromText(raw) }, parts);
  });
}

function repeatPractice() {
  const src = S.practiceSource;
  return src.kind === 'document' ? Workbench.openDoc(src.docId) : startText(src.text, src.title);
}

/** 两个入口在选材成功后才替换旧会话；教材保留检查点，专项练习沿用原闯关设置。 */
async function beginPractice(source, parts, checkpoints = []) {
  if (!App.allowReplace()) return;
  const isDoc = source.kind === 'document';
  S.demoMode = $('demoMode').checked;
  saveCfg();
  if (!isDoc) Store.addToBook(source.text, source.title);
  S.practiceSource = source;
  S.docId = isDoc ? source.docId : null;
  S.checkpoints = isDoc ? checkpoints : null;
  S.segments = parts.map((part, i) => {
    const id = isDoc ? (part.id || source.docId + '-s' + i) : null;
    const text = isDoc ? part.text : part;
    const own = isDoc ? checkpoints.filter(c => c.segmentId === id).map(c => c.answer) : [];
    return { id, text, chars: Array.from(text), keywords: own.length ? own : null,
      keywordSource: own.length ? '教材检查点' : '', blanks: [], prepared: false, hintsUsed: 0, done: false };
  });
  S.idx = 0;
  S.startedAt = Date.now();
  S.errTotal = S.hintUsed = S.quizTry = 0;
  S.checkpointAt = !isDoc && $('optQuiz').checked ? Math.max(1, Math.round(parts.length / 2)) : Infinity;
  S.quizDone = S.checkpointAt === Infinity;
  S.quizResult = null;
  S.inPractice = true;
  clearInterval(S.timerId);
  S.timerId = setInterval(() => { $('stTime').textContent = mmss(Date.now() - S.startedAt); }, 1000);
  $('stTime').textContent = '00:00';
  go('practice');
  await loadSegment(0);
}

function finish() {
  if (!S.inPractice || !S.segments.every(seg => seg.done)) return;
  clearInterval(S.timerId);
  S.inPractice = false;
  advancing = false;
  // 报告页与历史记录共用同一份数字，避免「屏幕上的正确率」与「存下来的正确率」不一致
  const rec = App.persist(true) || History.build(true);
  const acc = rec.accuracy;
  $('reportSource').textContent = rec.title;
  $('rFirst').textContent = rec.firstTryCorrect + ' / ' + rec.totalBlanks;
  $('rSeg').textContent = rec.segmentsDone + ' / ' + rec.segmentCount;
  $('rAcc').textContent = acc + '%';
  const bl = rec.totalBlanks | 0, firstOk = rec.firstTryCorrect | 0;
  const retry = rec.retryCorrect | 0, hinted = rec.hintedBlanks | 0;
  if (rec.accuracyKind === 'blank') {
    $('rAccNote').textContent = '共 ' + bl + ' 个空：首次写对 ' + firstOk + ' 个，修改后写对 '
      + retry + ' 个，用过提示 ' + hinted + ' 个。';
  } else {
    $('rAccNote').textContent = '本次没有可统计的空（文本里没挖出可填的实词），正确率暂按写对字数与错误次数计算。';
  }
  $('rTime').textContent = mmss(rec.durationMs);
  $('rHint').textContent = rec.hintUsed;
  $('rQuiz').textContent = rec.quizResult === 'ok' ? '已通过'
    : rec.quizResult === 'skipped' ? '已跳过'
    : rec.quizResult === 'none' ? '未遇到闯关' : '未通过';
  $('reportLead').textContent = '已完成本次练习。以下统计来自刚才的逐空作答。';
  const allKw = rec.keywords || [];
  $('rKws').innerHTML = allKw.length ? allKw.slice(0, 12).map(k => '<span class="kwtag">' + escapeHtml(k) + '</span>').join('')
                                      : '<span class="muted">本次未使用关键词挖空</span>';
  const advice = [];
  if (retry || hinted) advice.push('再练这份材料时，先回想刚才改过或用过提示的词。');
  if (S.practiceSource.kind === 'document') advice.push('在工作台查看教材检查点的复习日期，到期后可以逐项回想。');
  else advice.push('这份原文已收进专项练习册。下次可以从练习册选中它再练。');
  $('rAdvice').innerHTML = advice.map(a => '<li>' + escapeHtml(a) + '</li>').join('');
  go('report');
}

/** 适老化辅助：朗读本段（中文语音、慢速） */
function speak(text) {
  if (!('speechSynthesis' in window)) { toast('当前浏览器不支持语音朗读', 'warn'); return; }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN';
  u.rate = $('optBig').checked ? 0.75 : 0.95;
  u.pitch = 1;
  const v = window.speechSynthesis.getVoices().find(x => /zh|Chinese/i.test(x.lang));
  if (v) u.voice = v;
  window.speechSynthesis.speak(u);
}
