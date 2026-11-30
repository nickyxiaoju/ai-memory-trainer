/* ---------- 段落阅读、回想与推进 --------------------------------------- */
const HINT_BUDGET = 3;

let curSeg = null;        // 当前段落对象
let activeBlank = null;   // 当前聚焦的空：提示与 Enter 都以它为锚点
let advancing = false;    // 载入/闯关进行中：拦住连点与 Enter 抢跑

let recalling = false;
let lastEditedBlank = null;

/* 目录只开放完成段与第一段未完成的内容，不把答案当作未解锁项的摘要。 */
function renderToc() {
  const box = $('pToc');
  if (!box) return;
  const segs = S.segments || [];
  const done = segs.filter(s => s.done).length;
  const frontier = segs.findIndex(seg => !seg.done);
  const sub = $('pTocSub');
  if (sub) sub.textContent = '共 ' + segs.length + ' 段 · 已完成 ' + done;

  box.innerHTML = '';
  segs.forEach((seg, i) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    const current = i === S.idx;
    const locked = !seg.done && i !== frontier && !current;
    btn.className = 'p3-toc-btn' + (current ? ' is-current' : '') + (seg.done ? ' is-done' : '') + (locked ? ' is-locked' : '');
    if (current) btn.setAttribute('aria-current', 'step');
    if (locked) btn.setAttribute('aria-disabled', 'true');

    const mark = document.createElement('span');
    mark.className = 'p3-toc-mark';
    mark.textContent = seg.done ? '✓' : String(i + 1);

    const txt = document.createElement('span');
    txt.className = 'p3-toc-txt';
    txt.textContent = '第 ' + (i + 1) + ' 段 · ' + (current ? '当前段落' : locked ? '未解锁' : seg.done ? '已完成' : '待继续');
    if (seg.done && !current) txt.textContent += '　' + Array.from(seg.text).slice(0, 16).join('');

    btn.appendChild(mark);
    btn.appendChild(txt);
    btn.onclick = () => jumpToSegment(i);
    li.appendChild(btn);
    box.appendChild(li);
  });
}

async function jumpToSegment(i) {
  const segs = S.segments;
  if (uiBlocked() || !segs[i]) return;
  if (i === S.idx) { P3.close(); return; }
  if (curSeg.blanks.some(b => b.composing)) {
    toast('先确认当前输入法候选，再切换段落。', 'warn');
    return;
  }
  if (!segs[i].done && i !== segs.findIndex(seg => !seg.done)) {
    toast('第 ' + (i + 1) + ' 段尚未解锁，先完成前面的段落。', 'warn');
    return;
  }
  P3.close();
  await loadSegment(i);
}

const P3 = {
  init() {
    $('btnRecall').onclick = () => setRecall(true);
    $('btnRead').onclick = () => setRecall(false);
    for (const prefix of ['pToc', 'pReview']) {
      const panel = $(prefix + 'Col');
      const trigger = $(prefix + 'Toggle');
      const close = $(prefix + 'Close');
      trigger.onclick = () => {
        if (uiBlocked() || this.isOpen()) return;
        openPanel(panel, close, () => trigger);
        trigger.setAttribute('aria-expanded', 'true');
      };
      close.onclick = () => this.close();
      panel.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation(); });
      panel.addEventListener('cancel', e => { e.preventDefault(); this.close(); });
      panel.addEventListener('click', e => {
        if (e.target !== panel) return;
        const r = panel.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) this.close();
      });
    }
  },

  isOpen() { return $('pTocCol').open || $('pReviewCol').open; },

  close() {
    const prefix = $('pTocCol').open ? 'pToc' : $('pReviewCol').open ? 'pReview' : null;
    if (!prefix) return;
    const panel = $(prefix + 'Col');
    $(prefix + 'Toggle').setAttribute('aria-expanded', 'false');
    closePanel(panel);
  }
};

/* ---------- 空位的归一与判定 ------------------------------------------ */

/**
 * 输入归一：NFKC 把全角字母数字与全角空格折成半角，各类空白（含 NBSP、零宽）并成一个空格。
 * 这一步只影响显示宽度与「剩余部分」的切分，判定本身还要过 judgeFill，
 * 所以标点写全角还是半角、空格多打一个都永远不会成为过不去的理由。
 */
function normBlank(v) {
  return String(v == null ? '' : v)
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 空位期望文本的字数（按码位算，emoji 代理对不会算成两个字） */
function blankLen(b) { return Array.from(String(b.expected)).length; }

/** 加权宽度：汉字一个字约 1em，拉丁字母约 0.62em，混排按字符累加 */
function blankEm(s) {
  let em = 0;
  Array.from(String(s)).forEach(c => { em += c.charCodeAt(0) <= 0x2FF ? 0.62 : 1.05; });
  return em;
}

/**
 * 空位宽度取「剩余待填」与「已打进来的字」里更宽的那个，并封顶在 24em。
 * 只按关键词定宽会把打多的字裁成半个笔画（「这里故意写错」只显示「这里故」），
 * 用户看不见自己写了什么，就改不错——所以宽度必须跟着内容长。
 */
function sizeBlank(b) {
  if (!b.el) return;
  const cut = Math.max(0, Math.min(b.hintChars || 0, blankLen(b)));
  const rest = Array.from(String(b.expected)).slice(cut).join('');
  const em = Math.max(blankEm(rest), blankEm(normBlank(b.el.value)));
  b.el.style.width = Math.min(24, Math.max(2.4, em + 0.7)).toFixed(2) + 'em';
}

/**
 * 单个空的判定。整词命中算对；给过提示之后，只补「提示前缀之外的剩余」也算对，
 * 否则用户对着「洞庭」的提示只敢打「湖」，反而被红叉拦回去——那也是一种人为死锁。
 */
function blankAccepts(b, value) {
  const v = normBlank(value);
  if (!v) return false;
  if (judgeFill(v, b.expected)) return true;
  const total = blankLen(b);
  const cut = Math.max(0, Math.min(b.hintChars || 0, total - 1));
  if (!cut) return false;
  return judgeFill(v, Array.from(String(b.expected)).slice(cut).join(''));
}

/* ---------- 渲染 ------------------------------------------------------ */

function detachBlanks(seg) {
  if (seg) for (const b of seg.blanks) b.el = b.hintEl = b.statusEl = null;
}

function setRecall(next) {
  if (uiBlocked() || P3.isOpen() || !curSeg || !curSeg.prepared || recalling === next) return;
  if (curSeg.blanks.some(b => b.composing)) return;
  recalling = next;
  if (next && window.speechSynthesis) window.speechSynthesis.cancel();
  renderPassage();
  if (next) {
    const b = (activeBlank && activeBlank.state !== 'ok') ? activeBlank : nextOpenBlank(null);
    if (b) focusBlank(b); else $('btnNext').focus();
  } else {
    $('practiceTitle').focus();
  }
}

function renderPassage() {
  const seg = curSeg;
  const box = $('passage');
  const line = document.createElement('div');
  line.className = 't-line is-current';
  detachBlanks(seg);
  if (!recalling) {
    line.textContent = seg.text;
  } else {
    let pos = 0;
    for (const b of seg.blanks) {
      if (b.start > pos) line.append(seg.chars.slice(pos, b.start).join(''));
      line.append(makeBlankSlot(b));
      pos = b.end;
    }
    if (pos < seg.chars.length) line.append(seg.chars.slice(pos).join(''));
  }
  box.replaceChildren(line);
  $('practiceTitle').textContent = recalling ? '段落回想' : '阅读原文';
  $('practicePhase').textContent = recalling ? '第 2 步 / 回想'
    : seg.prepared ? '第 1 步 / 阅读' : '第 1 步 / 阅读 · 正在准备回想';
  $('btnRecall').hidden = recalling;
  $('btnRead').hidden = $('recallControls').hidden = !recalling;
  $('btnSpeak').hidden = recalling;
  $('btnRecall').disabled = !seg.prepared;
  $('kwTags').textContent = !seg.prepared ? '正在准备回想题…' : '本段 ' + seg.blanks.length + ' 个空';
  $('aiState').textContent = !seg.prepared ? '正在挑选关键词…' : '关键词来源：' + seg.keywordSource;
  $('progLabel').textContent = '第 ' + (S.idx + 1) + ' / ' + S.segments.length + ' 段';
  const done = S.segments.filter(s => s.done).length;
  const bar = $('progBar');
  bar.style.transform = 'scaleX(' + done / S.segments.length + ')';
  bar.parentElement.setAttribute('aria-valuemax', S.segments.length);
  bar.parentElement.setAttribute('aria-valuenow', done);
  updateHintCounter();
  updateStats();
  if (recalling) updateSegTip();
  renderToc();
}

/** 一个空位 = 只读提示前缀 + 行内输入框；提示 progressively 长出来，输入框同步变窄 */
function makeBlankSlot(b) {
  const slot = document.createElement('span');
  slot.className = 't-slot';

  const hint = document.createElement('span');
  hint.className = 't-hint';
  hint.hidden = true;
  b.hintEl = hint;

  const inp = document.createElement('input');
  inp.className = 't-blank is-empty';
  inp.type = 'text';
  inp.autocomplete = 'off';
  inp.autocapitalize = 'off';
  inp.setAttribute('spellcheck', 'false');
  inp.setAttribute('inputmode', 'text');
  // aria-label 只报位置和字数，绝不念出关键词：念出来就是把答案读给了读屏用户
  inp.setAttribute('aria-label', '第 ' + (b.segIdx + 1) + ' 段第 ' + (b.idx + 1) + ' 空，需填 ' + blankLen(b) + ' 个字');

  inp.value = b.typed || '';
  onCommittedInput(inp, () => {
    if (b.el !== inp || !recalling || !S.inPractice) return;
    // Tab 穿过别的空去打开工具不算尝试；确实开始回答另一个空时才结算上一个。
    if (lastEditedBlank !== b) commitBlank(lastEditedBlank);
    lastEditedBlank = b;
    rejudgeBlank(b);
  }, composing => { if (b.el === inp) b.composing = composing; });
  inp.addEventListener('focus', () => { activeBlank = b; });
  inp.addEventListener('keydown', (e) => onBlankKey(e, b));

  const status = document.createElement('span');
  status.className = 't-status';
  status.setAttribute('aria-hidden', 'true');
  slot.append(hint, inp, status);
  b.el = inp;
  b.statusEl = status;
  paintHint(b);
  paintBlank(b);
  return slot;
}

/* ---------- 判定、上色与尝试计数 -------------------------------------- */

/**
 * 实时判定：只改这一个空的类名，不重排整段（低端机连续打字不卡）。
 * silent=true 用于批量复核（切段、下一段前），不触发自动跳格与播报。
 */
function rejudgeBlank(b, silent) {
  if (!b.el || b.composing) return;
  const was = b.state;
  b.typed = b.el.value;
  b.state = !normBlank(b.typed) ? 'empty' : blankAccepts(b, b.typed) ? 'ok' : 'bad';
  if (b.state === 'ok') commitBlank(b);
  paintBlank(b);
  sizeBlank(b);
  if (!silent) {
    if (b.state === 'ok' && was !== 'ok') { UI.pass(b.statusEl); autoNext(b); }
    updateStats();
    updateSegTip();
  }
}

/** 写对后置为只读而不是禁用：内容还在、Tab 仍能停上来，但不会被事后误改 */
function paintBlank(b) {
  const el = b.el;
  if (!el) return;
  el.classList.remove('is-ok', 'is-bad', 'is-empty');
  el.classList.add('is-' + b.state);
  el.readOnly = (b.state === 'ok');
  el.setAttribute('aria-invalid', b.state === 'bad' ? 'true' : 'false');
  b.statusEl.textContent = b.state === 'ok' ? '✓' : b.state === 'bad' ? '×' : '';
}

/**
 * 提交、开始填写另一个空或直接填对时才结算一次；对同一写法重复按键不重复计分。
 * 切回原文、改主题、查看工具、输入法选词都不当作提交。
 */
function commitBlank(b) {
  if (!b || !b.el || b.composing) return;
  const v = normBlank(b.el.value);
  if (!v) return;
  if (b.lastCommit === v) return;
  b.lastCommit = v;
  b.attempts++;
  const ok = blankAccepts(b, b.el.value);
  if (b.attempts === 1) b.firstTry = ok && !b.hinted;
  if (!ok) S.errTotal++;
}

/* ---------- 跳转与推进 ------------------------------------------------ */

function focusBlank(b, block) {
  if (!b || !b.el) return;
  b.el.focus({ preventScroll: true });
  b.el.scrollIntoView({ block: block || 'nearest' });
}

/** 从 from 之后找第一个还没写对的空（环形找，允许从中间接着填） */
function nextOpenBlank(from) {
  const list = (curSeg && curSeg.blanks) || [];
  if (!list.length) return null;
  const i = from ? list.indexOf(from) : -1;
  for (let k = 1; k <= list.length; k++) {
    const b = list[((i + k) % list.length + list.length) % list.length];
    if (b.state !== 'ok') return b;
  }
  return null;
}

function prevBlankOf(from) {
  const list = (curSeg && curSeg.blanks) || [];
  const i = list.indexOf(from);
  if (i <= 0) return null;
  return list[i - 1];
}

/** 写完一个空自动跳到下一个没写对的；本段写完则留在原地，等 Enter 或点下一段 */
function autoNext(b) {
  if (document.activeElement !== b.el) return;
  const nxt = nextOpenBlank(b);
  if (nxt) focusBlank(nxt, 'nearest');
}

async function onBlankKey(e, b) {
  if (e.key !== 'Enter') return;
  if (e.isComposing || b.composing || e.keyCode === 229) return;   // 输入法确认候选的回车不算跳格
  e.preventDefault();
  if (e.repeat || uiBlocked() || P3.isOpen()) return;
  if (e.shiftKey) { const p = prevBlankOf(b); if (p) focusBlank(p); else tip('这是本段第一个空。', 'info'); return; }
  commitBlank(b);
  rejudgeBlank(b, true);
  if (!segReady()) {
    const next = nextOpenBlank(b);
    if (next) focusBlank(next);
    updateStats();
    updateSegTip();
    return;
  }
  await advanceSegment();
}

/** 段落完成条件：只看用户可直接编辑的空。空段落视为已完成（段里确实没东西可填）。 */
function segReady() {
  if (!curSeg) return false;
  return curSeg.blanks.every(b => b.state === 'ok');
}

/** 遮罩/载入/闯关进行中：Enter 与按钮此时一律不推进，否则会出现「答题时段落已经翻页」 */
function uiBlocked() {
  return !S.inPractice || advancing || $('veil').classList.contains('on')
    || $('quizVeil').classList.contains('on') || $('migrateVeil').open;
}

/** 进入下一段（含 50% 闯关拦截）：按钮与 Enter 共用这一个入口，不可能触发两次 */
async function advanceSegment() {
  if (!recalling || !curSeg || uiBlocked() || P3.isOpen() || curSeg.blanks.some(b => b.composing)) return;
  for (const b of curSeg.blanks) { rejudgeBlank(b, true); commitBlank(b); }
  updateStats();
  if (!segReady()) {
    const open = curSeg.blanks.filter(b => b.state !== 'ok');
    focusBlank(open[0]);
    tip('还有 ' + open.length + ' 个空未写对，已定位到第 ' + (open[0].idx + 1) + ' 空。', 'warn');
    return;
  }
  const seg = curSeg;
  advancing = true;
  if (!seg.done) {
    seg.done = true;
    Review.onSegmentDone(S.idx).then(n => { if (n) Workbench.refreshReview(); });
  }
  if (S.idx === S.segments.length - 1) { finish(); return; }
  if (!S.quizDone && S.idx + 1 >= S.checkpointAt) {
    S.quizDone = true;
    const result = await runCheckpointQuiz();
    if (result === 'quit' || !S.inPractice || curSeg !== seg) return;
  }
  await loadSegment(S.idx + 1);
}

/** 真正的换段从阅读开始。再次访问用同一组 blank，异步结果只属于发起它的段落。 */
async function loadSegment(i) {
  const seg = S.segments[i];
  detachBlanks(curSeg);
  S.idx = i;
  curSeg = seg;
  activeBlank = lastEditedBlank = null;
  recalling = false;
  advancing = true;
  renderPassage();
  Review.revealed = false;
  Review.render();
  if ($('screen-practice').classList.contains('on')) {
    $('practiceTitle').focus();
    if ($('optSpeak').checked) speak(seg.text);
  }
  if (!seg.prepared) {
    if (!seg.keywords) {
      let result;
      try { result = await aiKeywords(seg.text); }
      catch (e) {
        if (!S.inPractice || curSeg !== seg) return;
        result = { keywords: localKeywords(seg.text), source: '本机算法' };
        toast('已使用本机算法：' + friendlyErr(e), 'warn');
      }
      if (!S.inPractice || curSeg !== seg) return;
      seg.keywords = result.keywords;
      seg.keywordSource = result.source;
    }
    seg.blanks = $('optCloze').checked ? buildBlanks(seg.text, seg.keywords, i) : [];
    if (!seg.blanks.length) seg.blanks = rangesToBlanks(clauseRanges(seg.text), seg.text, i);
    seg.prepared = true;
    $('practicePhase').textContent = '第 1 步 / 阅读';
    $('aiState').textContent = '关键词来源：' + seg.keywordSource;
    $('kwTags').textContent = '本段 ' + seg.blanks.length + ' 个空';
    $('btnRecall').disabled = false;
  }
  advancing = false;
}

/* ---------- 提示（逐字给前缀，不再整段显形） -------------------------- */

function hintOnce() {
  if (!recalling || !curSeg || uiBlocked() || P3.isOpen() || curSeg.blanks.some(b => b.composing)) return;
  const list = curSeg.blanks;
  if (!list.length) { toast('这一段没有需要填的空', 'warn'); return; }
  const b = (activeBlank && activeBlank.state !== 'ok') ? activeBlank : nextOpenBlank(null);
  if (!b) { toast('这一段已经全部写对，直接下一段', 'warn'); return; }
  if (curSeg.hintsUsed >= HINT_BUDGET) { toast('这一段的 ' + HINT_BUDGET + ' 次提示都用完了，剩下的空先自己回想一遍', 'warn'); return; }
  const total = blankLen(b);
  if (b.hintChars >= total - 1) {
    toast('这个空已经提示到最后一个字之前，再给就抄答案了', 'warn');
    return;
  }
  curSeg.hintsUsed++;
  S.hintUsed++;                       // 全局累计，报告的「提示次数」用它
  b.hintChars++;
  b.hinted = true;
  paintHint(b);
  updateHintCounter();
  focusBlank(b, 'nearest');
  const shown = Array.from(String(b.expected)).slice(0, b.hintChars).join('');
  tip('提示：这个空开头是「' + shown + '」，后面的 ' + (blankLen(b) - b.hintChars) + ' 个字请自己补全；只补剩余部分也算对。', 'warn');
}

/** 提示前缀挂在空的左边，输入框随之变窄；补剩余部分也判对，见 blankAccepts */
function paintHint(b) {
  const total = blankLen(b);
  const cut = Math.max(0, Math.min(b.hintChars || 0, total));
  if (b.hintEl) {
    b.hintEl.textContent = cut > 0 ? Array.from(String(b.expected)).slice(0, cut).join('') : '';
    b.hintEl.hidden = cut <= 0;
  }
  if (b.el) {
    b.el.classList.toggle('t-blank--hinted', cut > 0);
    sizeBlank(b);
  }
}

function updateHintCounter() {
  $('hintLeft').textContent = Math.max(0, HINT_BUDGET - ((curSeg && curSeg.hintsUsed) || 0));
}

/* ---------- 底部提示条与统计 ------------------------------------------ */

function tip(msg, kind) {
  const el = $('blankTip');
  if (!el) return;
  el.className = 'tip ' + (kind || 'info');
  if (el.textContent !== msg) el.textContent = msg;
}

/**
 * 底部提示条：#blankTip 本身就是 aria-live=polite 区域，
 * 所以状态变化直接写进它就够了，不再另设一个隐藏播报区（两处同时播报会念两遍）。
 */
function updateSegTip() {
  if (!curSeg) return;
  const open = curSeg.blanks.filter(b => b.state !== 'ok');
  const action = S.idx === S.segments.length - 1 ? '查看报告' : '下一段';
  if (!open.length) { tip((curSeg.blanks.length ? '本段全部写对。' : '本段没有待填的空。') + '点击「' + action + '」继续。', 'good'); return; }
  const bad = open.filter(b => b.state === 'bad').length;
  if (bad) { tip('还有 ' + bad + ' 个空需修改，可直接改写标有 × 的空。', 'warn'); return; }
  tip('还有 ' + open.length + ' 个空待填写。', 'info');
}

function updateStats() {
  if (!curSeg) return;
  const ok = curSeg.blanks.filter(b => b.state === 'ok').length;
  $('stTyped').textContent = ok;
  $('stErr').textContent = S.errTotal;
  const ready = recalling && segReady();
  $('btnNext').textContent = S.idx === S.segments.length - 1 ? '查看报告' : '下一段';
  // aria-disabled 而不是原生 disabled：原生 disabled 的按钮不派发 click，
  // 旧版「点了没反应也没提示」就是这么来的。现在点下去永远有反馈。
  $('btnNext').setAttribute('aria-disabled', ready ? 'false' : 'true');
  $('btnNext').classList.toggle('is-ready', ready);
}
