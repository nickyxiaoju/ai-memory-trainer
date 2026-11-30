/* ---------- M. 应用编排：事件绑定 + 启动 ------------------------------- */

/**
 * App 负责三件事：
 *   1. 顶栏登录态胶囊与两个主入口（开始学习 / 个人中心）。
 *   2. 账号回调之后的收尾：并入本机记录、拉云端资料、决定是否弹同步面板。
 *   3. 练习结束或中途退出时落一份数据：先本机，再尽力上传云端。
 */
const App = {
  formMode: 'signin',      // signin | signup，决定「注册」按钮要不要显示昵称与确认密码
  signedInUid: null,
  starting: false,
  textOrigin: '粘贴文本',

  /* ---------- 顶栏 ---------- */
  renderChip() {
    const chip = $('authChip');
    const signedIn = S.account.signedIn;
    const name = signedIn ? (S.account.nickname || S.account.email || '已登录') : '访客';
    const status = signedIn ? '查看个人中心' : '记录保存在此浏览器';
    chip.textContent = name;
    chip.setAttribute('aria-label', name + ' · ' + status);
    chip.classList.toggle('local', !signedIn);
    chip.title = name + ' · ' + status + (!AppConfig.enabled ? '。' + AppConfig.reason : '');
  },

  goPractice() {
    // 正在默写时回到默写，其余情况回到准备页：两个入口对应阶段划分
    go(S.inPractice ? 'practice' : 'setup');
  },

  async startOnce(action) {
    if (this.starting || advancing || document.querySelector('dialog[open], .veil.on')) return;
    this.starting = true;
    try {
      await action();
    } catch (err) {
      toast('无法开始学习：' + friendlyErr(err), 'err');
    } finally {
      this.starting = false;
    }
  },

  allowReplace() {
    if (!S.inPractice) return true;
    const quizOpen = $('quizVeil').classList.contains('on');
    if (advancing && !quizOpen) return false;
    if (!confirm('结束当前练习吗？已练进度会保存为一条「中途退出」记录。')) return false;
    const previousResult = S.quizResult;
    if (quizOpen && !S.quizResult) S.quizResult = 'skipped';
    if (!this.persist(false)) {
      S.quizResult = previousResult;
      return false;
    }
    if (quizOpen) closeQuizVeil('quit');
    clearInterval(S.timerId);
    S.inPractice = false;
    curSeg = null;
    activeBlank = null;
    advancing = false;
    return true;
  },

  restoreInputs() {
    loadCfg();
    const thumb = $('thumb');
    if (thumb.src.startsWith('blob:')) URL.revokeObjectURL(thumb.src);
    thumb.removeAttribute('src');
    thumb.hidden = true;
    $('ocrState').textContent = '未选择图片';
    $('imgFile').value = '';
    $('pasteText').value = $('pasteTitleInput').value = '';
    this.textOrigin = '粘贴文本';
    Book.select(null);
    $('bookSearch').value = '';
    Book.render('');
    InputTabs.restore();
    updateSplitInfo();
  },

  /* ---------- 账号回调 ---------- */
  async onAuthState(event, session) {
    if (event === 'SIGNED_OUT') {
      Auth.session = null;
      Auth.apply(null);
      this.signedInUid = null;
      Profile.closeDetail();
      Profile.closeSheet();
      this.restoreInputs();
      App.renderChip();
      // 只复位账号态：正在默写的段落、计时、进度全部保留，不打断练习
      if ($('screen-profile').classList.contains('on') || $('screen-auth').classList.contains('on')) go('workbench');
      return;
    }
    if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') { App.renderChip(); return; }
    // 首屏恢复的收尾工作统一交给 boot()，避免同一份资料被读两遍
    if (event === 'INITIAL_SESSION') { if (session) Auth.apply(session); App.renderChip(); return; }
    if (event === 'SIGNED_IN') {
      // SDK 只在事件里把会话递过来，账号态必须自己落盘：不调 apply 的话
      // afterSignIn 第一行就会因为 signedIn=false 直接 return，
      // 表现是「登录明明成功了，却什么都没发生」——顶栏仍是未登录。
      Auth.apply(session);
      App.renderChip();
      await App.afterSignIn(true);
    }
  },

  /** 登录成功后的收尾：并入本机记录 -> 读资料 -> 决定要不要弹同步面板 */
  async afterSignIn(interactive) {
    if (!S.account.signedIn || !Cloud.ready()) return;
    const uid = S.account.userId;
    if (this.signedInUid === uid) return;
    this.signedInUid = uid;
    Store.mergeAnonIntoSelf();
    this.restoreInputs();
    try {
      const p = await Cloud.loadProfile();
      if (S.account.userId !== uid) return;
      if (p.ok) {
        const localPrefs = Store.prefs();
        if (!Object.keys(localPrefs).length && p.data.prefs && Object.keys(p.data.prefs).length) {
          Store.applyPrefs(p.data.prefs);   // 这台设备第一次登录：沿用云端的练习偏好
          Store.savePrefs(Store.collectPrefs());
          refreshKeyState();
          updateSplitInfo();
        } else {
          const result = await Cloud.syncPrefs();
          if (!result.ok) toast('偏好未同步：' + result.error, 'warn');
        }
      } else if (p.error) {
        toast('资料读取失败：' + p.error, 'warn');
      }
      if (S.account.userId !== uid) return;
      App.renderChip();
      if (interactive && $('screen-auth').classList.contains('on')) go('profile');
      await Profile.refresh();
      if (S.account.userId === uid && History.pending().length && !Store.read(Store.key(Store.BASE_PROMPT), false)) {
        Profile.openSheet();
      }
    } catch (err) {
      if (S.account.userId === uid) toast('账号资料暂不可用：' + friendlyErr(err), 'warn');
    }
  },

  /* ---------- 练习结果落库：先本机（同步），再尽力上云（后台） ---------- */
  persist(completed) {
    let rec = null;
    try {
      rec = History.build(completed);
      if (!History.record(rec)) return null;
    } catch (e) {
      toast('本机记录保存失败：' + (e && e.message ? e.message : e), 'warn');
      return null;
    }
    if (Cloud.ready()) {
      // 报告页不能因为网络慢而卡住：云端写入放在后台，回来再提示结果
      const uid = S.account.userId;
      Cloud.saveSession(rec).then(r => {
        if (S.account.userId !== uid) return;
        if (r.ok) toast('本次记录已同步到你的账号');
        else toast('记录已存在本机，云端同步失败：' + r.error, 'warn');
        if ($('screen-profile').classList.contains('on')) Profile.refresh();
        Profile.renderSyncInfo();
      });
    }
    return rec;
  },

  /* ---------- 登录表单 ---------- */
  setFormMode(mode) {
    this.formMode = mode;
    const signup = mode === 'signup';
    $('nickRow').hidden = !signup;
    $('pwd2Row').hidden = !signup;
    $('btnSignin').textContent = signup ? '切换到登录' : '登录';
    $('btnSignup').textContent = signup ? '确认注册' : '注册新账号';
    $('authPwd').setAttribute('autocomplete', signup ? 'new-password' : 'current-password');
    $('authPwd').focus();
  },

  authError(msg) {
    const el = $('authErr');
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.className = 'tip warn';
    el.textContent = msg;
  },

  emailInput() { return $('authEmail').value.trim().toLowerCase(); },
  pwdInput() { return $('authPwd').value; },

  async doSignin() {
    this.authError('');
    if (!AppConfig.enabled) return this.authError('暂时无法登录：' + AppConfig.reason + '。仍可作为访客学习。');
    // 探测确认「表不存在」时才拦：这时登录能成功，但个人中心读不到任何东西，
    // 与其让人空登录，不如一句话说明白。'unknown'（探测还没回来/网络异常）不拦。
    if (AppConfig.tables === 'missing') return this.authError('数据表还没有创建：请先在 Supabase 控制台的 SQL Editor 执行 sql/001_init.sql，再登录。');
    const email = this.emailInput(), pwd = this.pwdInput();
    if (!Auth.validEmail(email)) return this.authError('请填写正确的邮箱地址');
    if (!pwd) return this.authError('请填写密码');
    const r = await Auth.signIn(email, pwd);
    if (!r.ok) return this.authError(r.error);
    $('authPwd').value = '';
    toast('登录成功');
  },

  async doSignup() {
    this.authError('');
    if (!AppConfig.enabled) return this.authError('暂时无法注册：' + AppConfig.reason + '。仍可作为访客学习。');
    if (AppConfig.tables === 'missing') return this.authError('数据表还没有创建：现在注册只会留下一个没有资料行的账号。请先在 Supabase 控制台的 SQL Editor 执行 sql/001_init.sql。');
    const email = this.emailInput(), pwd = this.pwdInput(), pwd2 = $('authPwd2').value;
    const nickname = $('authNickname').value.trim().slice(0, 24);
    if (!Auth.validEmail(email)) return this.authError('请填写正确的邮箱地址');
    if (!Auth.validPwd(pwd)) return this.authError('密码至少 8 位');
    if (pwd !== pwd2) return this.authError('两次输入的密码不一致');
    const r = await Auth.signUp(email, pwd, nickname);
    if (!r.ok) return this.authError(r.error);
    if (r.data && r.data.session) {
      toast('注册成功，已自动登录');
      $('authPwd').value = '';
    } else {
      this.authError('账号已创建，但需要先到邮箱点击确认邮件才能登录。' +
        '演示项目通常在 Authentication 里关闭邮箱确认，如果你不希望被邮件卡住，可让管理员关闭该项。');
      toast('确认邮件已发出', 'warn');
    }
  },

  async doForgot() {
    this.authError('');
    const email = this.emailInput();
    if (!AppConfig.enabled) return this.authError('无法发送重置邮件：' + AppConfig.reason + '。');
    if (!Auth.validEmail(email)) return this.authError('请先在上面的邮箱框填写要重置的邮箱');
    const r = await Auth.resetPassword(email);
    if (!r.ok) return this.authError(r.error);
    this.authError('');
    $('authErr').hidden = false;
    $('authErr').className = 'tip info';
    $('authErr').textContent = '重置请求已发出。请在同一台电脑、同一个浏览器里打开邮件中的链接；' +
      '如果收不到邮件，多半是 Supabase 还没配置自定义 SMTP（内置发信只投递给项目团队成员，且每小时约 2 封），' +
      '此时请让管理员在控制台 Authentication → Users 里手动重置。';
  },

  async doSaveNewPwd() {
    const p1 = $('newPwd').value, p2 = $('newPwd2').value;
    if (!Auth.validPwd(p1)) return toast('新密码至少 8 位', 'warn');
    if (p1 !== p2) return toast('两次输入的新密码不一致', 'warn');
    const r = await Auth.updatePassword(p1);
    if (!r.ok) return toast('修改失败：' + r.error, 'err');
    $('newPwd').value = ''; $('newPwd2').value = '';
    $('recoverCard').hidden = true;
    toast('新密码已生效');
  },

  /* ---------- 手机验证码（默认关闭） ---------- */
  renderAuthMode() {
    const phoneOn = AppConfig.enabled && AppConfig.phoneOtp;
    $('tabPhone').hidden = !phoneOn;
    const note = $('phoneNote');
    if (AppConfig.enabled && !AppConfig.phoneOtp) {
      note.hidden = false;
      note.className = 'muted small';
      note.textContent = '手机验证码登录未启用。它需要先在 Supabase 控制台 Authentication → Sign In / Providers ' +
        '启用 Phone provider，并在 Third-Auth Providers 绑定一家短信服务商；' +
        '验证码的发送与校验都由 Supabase 服务端完成，前端无法在本地验证短信。';
    } else {
      note.hidden = true;
    }
    const line = AppConfig.enabled
      ? '账号服务：已配置（' + AppConfig.url.replace(/^https:\/\//, '') + '）' +
        (AppConfig.reach === 'down' ? '，但当前连不上：' + (AppConfig.reachMsg || '未知原因')
          : AppConfig.tables === 'missing' ? '，但数据表还没有建：请先在 SQL Editor 执行 sql/001_init.sql，再注册登录'
          : AppConfig.tables === 'ok' ? '，数据表已就绪' : '')
      : '访客 · 记录保存在此浏览器。账号服务：' + (AppConfig.reason || '未配置') + '。';
    $('authMode').textContent = line;
    $('authMode').classList.toggle('warn', AppConfig.enabled && (AppConfig.reach === 'down' || AppConfig.tables === 'missing'));
  },

  setAuthTab(which) {
    const phone = which === 'phone';
    $('tabEmail').classList.toggle('on', !phone);
    $('tabEmail').setAttribute('aria-pressed', String(!phone));
    $('tabPhone').classList.toggle('on', phone);
    $('tabPhone').setAttribute('aria-pressed', String(phone));
    $('paneEmail').hidden = phone;
    $('panePhone').hidden = !phone;
  },

  async doSendOtp() {
    this.authError('');
    const phone = $('authPhone').value.replace(/[\s-]/g, '');
    if (!Auth.validPhone(phone)) return this.authError('手机号要带国家码，例如 +8613800000000');
    const r = await Auth.sendPhoneOtp(phone);
    if (!r.ok) return this.authError(r.error);
    this.authError('');
    $('authErr').hidden = false;
    $('authErr').className = 'tip info';
    $('authErr').textContent = '验证码已交给 Supabase 发送，请以实际收到的短信为准。';
    $('authOtp').focus();
  },

  async doVerifyOtp() {
    this.authError('');
    const phone = $('authPhone').value.replace(/[\s-]/g, '');
    const token = $('authOtp').value.trim();
    if (!Auth.validPhone(phone)) return this.authError('手机号要带国家码，例如 +8613800000000');
    if (!token) return this.authError('请填写收到的短信验证码');
    const r = await Auth.verifyPhoneOtp(phone, token);
    if (!r.ok) return this.authError(r.error);
    toast('手机验证码登录成功');
  },

  async doSignout() {
    const r = await Auth.signOut();
    if (!r.ok) toast('退出失败：' + r.error, 'warn');
    else toast('已退出登录，本机记录仍保留');
  },

  clearLocal() {
    if (!confirm('清除当前账号或访客分区的模型密钥与本机练习历史？教材、练习册、显示偏好和已同步的云端记录不会删除。')) return;
    Store.clearSecrets();
    History.clearAll();
    refreshKeyState();
    Profile.localRows = [];
    Profile.refresh();
    toast('本机密钥与记录已清除');
  }
};


/* ---------- 阶段 3：输入方式标签页 ------------------------------------ */
/**
 * 严格按 WAI-ARIA Tabs 做：选中标签 tabindex=0、其余 -1，所以 Tab 键只会停在标签行一处；
 * 左右键切换是「自动激活」，按下去就换页，不需要再补 Enter。
 * 面板切换只用 hidden 属性，不混 display 类：焦点与读屏行为都跟着原生语义走。
 */
const InputTabs = {
  tabs: [],
  select(i, focus, remember = true) {
    const n = this.tabs.length;
    if (!n) return;
    const k = ((i % n) + n) % n;
    this.tabs.forEach((t, j) => {
      const on = j === k;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      const panel = $(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = panel.inert = !on;
    });
    if (focus !== false) this.tabs[k].focus();
    // 练习册面板在「开始练习」之后可能多了新条目：每次切到它都重绘一遍，
    // 否则刚练过的内容要等下一次搜索输入才出现。
    if (this.tabs[k].id === 'tabBook') Book.render($('bookSearch').value);
    if (remember) Store.savePrefs({ inputTab: this.tabs[k].id });
  },
  /** OCR 出来的文字落在文本框里，识别成功后必须把那页翻到眼前，否则用户只看到「识别成功」却看不见内容 */
  showText() {
    const i = this.tabs.findIndex(t => t.getAttribute('aria-controls') === 'panel-text');
    if (i > -1) this.select(i, false);
  },
  init() {
    this.tabs = $$('#screen-setup [role="tab"]');
    if (!this.tabs.length) return;
    this.tabs.forEach((t, i) => {
      t.onclick = () => this.select(i);
      t.onkeydown = (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); this.select(i + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); this.select(i - 1); }
        else if (e.key === 'Home') { e.preventDefault(); this.select(0); }
        else if (e.key === 'End') { e.preventDefault(); this.select(this.tabs.length - 1); }
      };
    });
    this.restore();
  },
  restore() {
    const i = this.tabs.findIndex(t => t.id === Store.prefs().inputTab);
    this.select(Math.max(0, i), false, false);
  }
};

const NoteSheet = {
  set(open) {
    $('noteToggle').setAttribute('aria-expanded', String(open));
    $('noteBody').hidden = $('noteBody').inert = !open;
  },
  init() {
    this.set(false);
    $('noteToggle').onclick = () => this.set($('noteBody').hidden);
  }
};

/* ---------- 练习册 ------------------------------------------------ */
/**
 * 内置示例（SAMPLES）排前、本机练过的原文排后，搜索按标题与正文一起过滤。
 * 选中模型：点一条 = 选中（高亮保持，不跳页、不填文本框），再点同一条 = 取消；
 * startPractice 优先用选中的内容，文本框里新输入/OCR 出的内容会把选中清掉。
 * 列表每次搜索都整块重绘：条目少（≤63 条），重绘比重排 DOM 简单得多，
 * 也不会留下「改了一行就忘了同步另一行」的隐藏状态。
 */
const Book = {
  items: [],
  builtins: [
    { title: '岳阳楼记（名篇背诵）', text: SAMPLES.yyl, built: true },
    { title: '英语课文（单词拼写）', text: SAMPLES.en, built: true },
    { title: '长者认知训练（生活常识）', text: SAMPLES.old, built: true }
  ],
  selectedTitle: null,
  selectedText: null,
  selectedBuiltTitle: null,   // 选中的是「内置」条目时记下标题：startPractice 据此认出它其实是一本教材
  /** 选中/取消练习册条目：正文与内置标题一次写，不会出现一个更新、一个留在上一次的 */
  select(item) {
    this.selectedText = item ? item.text : null;
    this.selectedTitle = item ? item.title : null;
    this.selectedBuiltTitle = item && item.built ? item.title : null;
  },
  render(filter) {
    const q = (filter || '').trim().toLowerCase();
    const own = Store.book().map(e => ({ title: e.title, text: e.text, built: false }));
    this.items = this.builtins.concat(own);
    const shown = [];
    this.items.forEach((e, i) => {
      if (!q || (e.title + '\n' + e.text).toLowerCase().indexOf(q) > -1) shown.push(i);
    });
    $('bookCount').textContent = shown.length + ' 条';
    if (!shown.length) {
      $('bookList').innerHTML = '<p class="muted small">没有匹配的条目。</p>';
      return;
    }
    $('bookList').innerHTML = shown.map(i => {
      const e = this.items[i];
      const prev = e.text.replace(/\s+/g, ' ').slice(0,60);
      const on = e.text === this.selectedText && e.title === this.selectedTitle && e.built === !!this.selectedBuiltTitle;
      return '<button type="button" class="book-item' + (on ? ' on' : '') + '" data-i="' + i + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="book-tag">' + (e.built ? '内置' : '本机') + '</span>' +
        '<span class="book-title">' + escapeHtml(e.title) + '</span>' +
        '<span class="book-prev">' + escapeHtml(prev) + '</span>' +
        '</button>';
    }).join('');
    $$('#bookList .book-item').forEach(btn => btn.onclick = () => {
      const e = this.items[Number(btn.dataset.i)];
      if (!e) return;
      const wasOn = btn.getAttribute('aria-pressed') === 'true';
      this.select(wasOn ? null : e);
      for (const row of $$('#bookList .book-item')) {
        const selected = !wasOn && row === btn;
        row.classList.toggle('on', selected);
        row.setAttribute('aria-pressed', String(selected));
      }
      updateSplitInfo();
    });
  },
  init() {
    const search = $('bookSearch');
    if (!search) return;
    search.addEventListener('input', () => this.render(search.value));
    this.render('');
  }
};

// The optional Chinese webfont stylesheet is requested only for a saved or explicit hand preference.
const Fonts = {
  state: 'idle',
  apply() {
    const hand = $('fontStyle').value === 'hand';
    document.documentElement.classList.toggle('hand-text', hand);
    if (hand && this.state === 'idle') {
      this.state = 'loading';
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/style.min.css';
      link.onload = () => { this.state = 'available'; this.apply(); };
      link.onerror = () => { this.state = 'failed'; this.apply(); };
      document.head.append(link);
    } else if (hand && this.state === 'available' && document.fonts) {
      this.state = 'loading';
      document.fonts.load('1em "LXGW WenKai"', '记')
        .then(f => { this.state = f.length ? 'ready' : 'failed'; }, () => { this.state = 'failed'; })
        .then(() => this.apply());
    }
    $('fontState').textContent = !hand ? '训练正文使用系统黑体。' :
      this.state === 'failed' ? '手写字体未能加载，正文将使用系统字体。' :
      this.state === 'loading' ? '正在加载手写字体；不影响学习。' : '仅训练正文使用手写体；缺少的字形使用系统字体。';
  }
};

/* ---------- 工作台 ------------------------------------------------ */
const Workbench = {
  docs: [],  // 当前教材列表

  async init() {
    // UI 绑定不依赖 IndexedDB：即使 DB 打不开，四个卡片与粘贴弹窗也必须能点，
    // 否则会把「生成教材」的入口一起拖没（init 的 await 链一抛错，后面的绑定就不执行了）。
    this.bindPasteModal();
    await this.loadDocs();
    this.renderDocs();
    await this.refreshReview();
  },

  /** 从 IndexedDB 加载教材列表 */
  async loadDocs() {
    try {
      this.loadError = '';
      this.docs = await DB.listDocuments();
      // 按创建时间倒序
      this.docs.sort((a, b) => b.createdAt - a.createdAt);
    } catch (e) {
      this.loadError = '教材列表读取失败：' + friendlyErr(e);
      this.docs = [];
    }
  },

  /** 左栏：渲染我的教材列表 */
  renderDocs() {
    const box = $('wbDocsList');
    if (!box) return;
    if (!this.docs.length) {
      box.innerHTML = '<p class="muted small">' + escapeHtml(this.loadError || '还没有教材。粘贴一段文字生成教材，或试用内置讲义。') + '</p>';
      return;
    }
    box.innerHTML = this.docs.map(doc => {
      const segCount = doc.segments ? doc.segments.length : 0;
      const date = new Date(doc.createdAt).toLocaleDateString('zh-CN');
      return `<button type="button" class="wb-doc-item" data-docid="${escapeHtml(doc.docId)}">
        <span class="wb-doc-title">${escapeHtml(doc.title)}</span>
        <span class="wb-doc-meta">${segCount} 段 · ${date} · ${doc.source === 'builtin' ? '内置讲义' : '自建教材'}</span>
      </button>`;
    }).join('');
    // 绑定点击事件
    box.querySelectorAll('.wb-doc-item').forEach(btn => {
      btn.onclick = () => this.openDoc(btn.dataset.docid);
    });
  },

  /**
   * 把一段原文落到一本真教材上，返回 docId：已有就用已有的，没有就按同一套规则生成。
   * 内置讲义第一次从练习册进来时走这里——没有 docId，onSegmentDone 在源头就 return，
   * 「完成检查点」写得再对也排不进复习计划，这就是内置与自定义表现不一致的地方。
   */
  async resolveDocument(raw, title) {
    if (!this.docs.length) await this.loadDocs();
    let hit = this.docs.find(d => d.source === 'builtin' && d.title === title);
    if (hit) return hit.docId;
    hit = await this.generateDocument(raw, title || String(raw).trim().slice(0, 10), 'builtin');
    await DB.saveDocument(hit);
    await this.loadDocs();
    this.renderDocs();
    return hit.docId;
  },

  /** 打开教材进入学习 */
  openDoc(docId, resolveId) {
    return App.startOnce(async () => {
      let doc, checkpoints;
      showVeil('正在打开教材…', '读取教材与检查点。');
      try {
        const id = resolveId ? await resolveId() : docId;
        doc = await DB.getDocument(id);
        if (!doc || !Array.isArray(doc.segments) || !doc.segments.length) {
          throw new Error('教材数据为空或已损坏，请重新生成。');
        }
        checkpoints = await Review.ensureCheckpoints(doc);
      } finally {
        hideVeil();
      }
      await beginPractice({ kind: 'document', docId: doc.docId, title: doc.title }, doc.segments, checkpoints);
    });
  },


  /** 右栏：复习今日（阶段 3 接艾宾浩斯队列） */
  async refreshReview() {
    if (typeof Review === 'undefined') return;
    try {
      await Review.refresh();
      $('wbReviewEmpty').firstElementChild.hidden = false;
    } catch (e) {
      // 队列读不出来时退回空态，不能让右栏停在上一批数据上，也不能卡住工作台
      $('wbReviewCard').hidden = true;
      $('wbReviewStats').hidden = true;
      const empty = $('wbReviewEmpty');
      empty.hidden = false;
      empty.firstElementChild.hidden = true;
      $('wbReviewEmptyHint').textContent = '复习队列读取失败：' + friendlyErr(e);
    }
  },

  /** 绑定粘贴文本浮层 */
  bindPasteModal() {
    const veil = $('pasteVeil');
    if (!veil) return;
    const textarea = $('pasteText');
    const info = $('pasteInfo');
    const titleInput = $('pasteTitleInput');

    const close = () => closePanel(veil);
    veil.oncancel = e => { e.preventDefault(); close(); };
    $('wbSrcPaste').onclick = () => {
      $('pasteChunk').textContent = chunkLabel();
      info.textContent = '已输入 ' + textarea.value.length + ' 字';
      openPanel(veil, textarea, () => $('wbSrcPaste'));
    };

    // 实时字数统计
    textarea.oninput = () => {
      info.textContent = '已输入 ' + textarea.value.length + ' 字';
    };

    $('pasteCancel').onclick = close;

    // 确认生成
    $('pasteConfirm').onclick = async () => {
      const text = textarea.value.trim();
      if (text.length < 20) {
        info.textContent = text ? '文字太短，请至少输入 20 字。' : '请先粘贴文字。';
        textarea.focus();
        return;
      }
      const title = titleInput.value.trim() || text.trim().slice(0, 10);

      close();
      showVeil('正在生成教材…', '正在按' + chunkLabel() + '分段。');
      try {
        const doc = await this.generateDocument(text, title, 'paste');
        await DB.saveDocument(doc);
        await this.loadDocs();
        this.renderDocs();
        textarea.value = titleInput.value = '';
        toast('教材已生成：' + doc.segments.length + ' 段，可在教材列表开始学习');
      } catch (e) {
        toast('生成失败：' + friendlyErr(e), 'err');
      } finally {
        hideVeil();
      }
    };

    $('wbSrcBuilt').onclick = () => this.openDoc(null, async () => {
      let first;
      for (const item of Book.builtins) {
        const id = await this.resolveDocument(item.text, item.title);
        if (!first) first = id;
      }
      return first;
    });

    for (const [button, tab] of [['wbSrcBook', 'tabBook'], ['wbSrcOcr', 'tabOcr']]) {
      $(button).onclick = () => {
        go('setup');
        InputTabs.select(InputTabs.tabs.indexOf($(tab)));
      };
    }

    [['wbShiftDay', () => Review.shiftOneDay()], ['wbClockReset', () => Review.resetClock()]].forEach(pair => {
      const btn = $(pair[0]);
      if (!btn) return;
      btn.onclick = async () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        btn.setAttribute('aria-disabled', 'true');
        try {
          await pair[1]();
        } catch (e) {
          toast('调试时钟操作失败：' + (e && e.message ? e.message : e), 'err');
        } finally {
          btn.removeAttribute('aria-disabled');
        }
      };
    });
  },

  /**
   * 生成教材：切段
   * 复用现有 splitSegments() 逻辑，关键词提取交给练习流程的 loadSegment()
   */
  async generateDocument(text, title, source) {
    const docId = 'doc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const segments = splitSegments(text);
    
    if (!segments.length) throw new Error('文本太短，无法分段');
    
    const segObjs = segments.map((segText, i) => ({
      id: docId + '_seg_' + i,
      text: segText,
      order: i
    }));

    // 阶段 3：检查点与段落一起落库，复习队列才不用每次练习时重新推导
    const doc = {
      docId: docId,
      title: title,
      source: source,  // 'paste' | 'builtin' | 'ocr'
      segments: segObjs,
      checkpoints: [],
      createdAt: Date.now()
    };
    doc.checkpoints = Review.buildCheckpoints(doc);
    return doc;
  }
};

/* ---------- 事件绑定 -------------------------------------------------- */
function bind() {
  // 顶栏三个主入口 + 登录态胶囊
  $('navWorkbench').onclick = () => go('workbench');
  $('navPractice').onclick = () => App.goPractice();
  $('navProfile').onclick = () => go('profile');
  $('authChip').onclick = () => {
    if (S.account.signedIn) go('profile'); else { go('auth'); App.renderAuthMode(); }
  };

  $('wbStart').onclick = () => App.goPractice();
  $('goModelCfg').onclick = e => {
    e.preventDefault();
    go('profile');
    $('modelSettings').focus();
  };
  $('profileSettings').onclick = () => {
    go('setup');
    NoteSheet.set(true);
    $('noteToggle').focus();
  };

  // 配置
  ['hfToken', 'groqKey', 'ocrModel', 'groqModel', 'chunk'].forEach(id => $(id).addEventListener('change', () => { saveCfg(); refreshKeyState(); updateSplitInfo(); }));
  ['optCloze', 'optQuiz', 'optBig', 'optSpeak', 'fontStyle'].forEach(id => $(id).addEventListener('change', () => {
    saveCfg();
    if (id === 'fontStyle') Fonts.apply();
    if (id === 'optBig') document.documentElement.classList.toggle('t-big', $('optBig').checked);
  }));
  $('demoMode').addEventListener('change', () => { S.demoMode = $('demoMode').checked; refreshKeyState(); saveCfg(); });
  $('rememberKeys').addEventListener('change', () => {
    if (!$('rememberKeys').checked) { Store.clearSecrets(); refreshKeyState(); toast('已从本机清除密钥，输入框也已清空'); }
    else saveCfg();
  });
  $('btnClearKeys').onclick = () => { Store.clearSecrets(); refreshKeyState(); toast('密钥已清除（只影响本机）'); };
  $('backHome').onclick = () => go(S.inPractice ? 'practice' : 'workbench');
  $('textTitle').addEventListener('input', updateSplitInfo);
  $('srcText').addEventListener('input', e => {
    if (e.inputType === 'insertFromPaste' || !$('srcText').value.trim()) App.textOrigin = '粘贴文本';
    if (typeof Book !== 'undefined' && Book.selectedText !== null) {
      Book.select(null);
      Book.render($('bookSearch').value);   // 高亮要跟着取消，不能只在内存里清
    }
    updateSplitInfo();
  });

  // 示例
  $$('[data-sample]').forEach(btn => btn.onclick = () => {
    const k = btn.dataset.sample;
    $('srcText').value = k === 'clear' ? '' : SAMPLES[k];
    App.textOrigin = k === 'clear' ? '粘贴文本' : '内置示例';
    if (typeof Book !== 'undefined') { Book.select(null); Book.render($('bookSearch').value); }
    updateSplitInfo();
  });

  // 粘贴文本 → 加入练习册（带标题）
  $('btnAddBook').onclick = () => {
    const text = $('srcText').value.trim();
    if (!text) { toast('先粘贴或输入一段文字，再加入练习册', 'warn'); return; }
    const title = $('textTitle').value.trim();
    if (!Store.addToBook(text, title || undefined)) return;
    Book.render($('bookSearch').value);
    toast(title ? '已加入练习册：' + title : '已加入练习册（标题取正文首行）');
  };

  // 图片 OCR
  $('btnUploadPick').onclick = () => { $('imgFile').dataset.ocr = '1'; $('imgFile').click(); };
  $('btnOcrFileInput').onclick = () => { $('imgFile').dataset.ocr = '0'; $('imgFile').click(); };
  $('imgFile').addEventListener('change', async (e) => {
    const input = e.target;
    const f = input.files && input.files[0];
    if (!f) return;
    if ($('thumb').src.startsWith('blob:')) URL.revokeObjectURL($('thumb').src);
    $('thumb').src = URL.createObjectURL(f);
    $('thumb').hidden = false;
    $('ocrState').textContent = '已选择：' + f.name;
    if (input.dataset.ocr === '0') {
      $('ocrState').textContent = '已选择：' + f.name + '（未识别）';
      input.value = '';
      return;
    }
    const token = $('hfToken').value.trim();
    if (!token) {
      $('ocrState').textContent = '已选择：' + f.name + '（缺少 Token，未识别）';
      toast('未填写 Hugging Face Token，无法在线识别。可切到「粘贴文本」标签页直接贴入内容。', 'warn');
      input.value = '';
      return;
    }
    const uid = S.account.userId;
    let recognized = false;
    showVeil('正在识别图片中的文字…', '首次调用可能需要模型冷启动，最长约 1 分钟。');
    try {
      const txt = await hfOcr(f, token, $('ocrModel').value.trim(), $('ocrEngine').value);
      if (uid !== S.account.userId) return;
      const tidy = tidyOcrText(txt);
      if (!tidy) throw new Error('未识别到文字，请换一张清晰图片。');
      App.textOrigin = '拍照识字 · 可编辑文本';
      $('srcText').value = $('srcText').value.trim() ? $('srcText').value.trim() + '\n' + tidy : tidy;
      Book.select(null);
      Book.render($('bookSearch').value);
      InputTabs.showText();
      $('ocrState').textContent = '识别成功：' + tidy.length + ' 字';
      updateSplitInfo();
      recognized = true;
      toast('已识别 ' + tidy.length + ' 个字，已切到「粘贴文本」页，请检查是否准确');
    } catch (err) {
      if (uid !== S.account.userId) return;
      $('ocrState').textContent = '识别失败：' + friendlyErr(err);
      toast('识别失败，可重试或切到「粘贴文本」手动输入。', 'err');
    } finally {
      hideVeil();
      input.value = '';
      if (recognized && !$('screen-setup').hidden) $('srcText').focus();
    }
  });

  // 练习：空位是逐个渲染出来自己挂监听的，这里只管三个按钮
  $('btnStart').onclick = () => startPractice();
  // 「下一段」不再用原生 disabled：那种按钮不派发 click，点了就是真没反应。
  // 现在永远可点，未就绪时由 advanceSegment 报出是哪几个空、并把焦点挪过去。
  $('btnNext').onclick = () => advanceSegment();
  $('btnReveal').onclick = () => hintOnce();
  $('btnSpeak').onclick = () => curSeg && speak(curSeg.text);
  $('btnQuit').onclick = () => {
    if (S.inPractice && !App.starting && App.allowReplace()) go('setup');
  };

  // 报告
  $('btnAgain').onclick = () => repeatPractice();
  $('btnNewText').onclick = () => go('setup');
  $('btnHome2').onclick = () => go('workbench');

  // 账号页
  $('tabEmail').onclick = () => App.setAuthTab('email');
  $('tabPhone').onclick = () => App.setAuthTab('phone');
  $('btnSignin').onclick = () => { if (App.formMode === 'signup') App.setFormMode('signin'); else App.doSignin(); };
  $('btnSignup').onclick = () => { if (App.formMode === 'signup') App.doSignup(); else App.setFormMode('signup'); };
  $('btnForgot').onclick = () => App.doForgot();
  $('btnSendOtp').onclick = () => App.doSendOtp();
  $('btnVerifyOtp').onclick = () => App.doVerifyOtp();
  $('authBack').onclick = () => go('workbench');
  const submitEmailForm = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (App.formMode === 'signup') App.doSignup(); else App.doSignin();
  };
  $('authEmail').addEventListener('keydown', submitEmailForm);
  $('authPwd').addEventListener('keydown', submitEmailForm);
  $('authPwd2').addEventListener('keydown', submitEmailForm);
  $('authOtp').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); App.doVerifyOtp(); } });
  $('btnSavePwd').onclick = () => App.doSaveNewPwd();
  $('btnSkipRecover').onclick = () => { $('recoverCard').hidden = true; try { localStorage.removeItem(Auth.PENDING_RESET); } catch (e) {} };

  // 个人中心
  $('pGoAuth').onclick = () => { go('auth'); App.renderAuthMode(); };
  $('pGoLearn').onclick = () => App.goPractice();
  $('pAvatar').addEventListener('change', () => { S.account.avatarKey = $('pAvatar').value; Profile.renderAvatar(); });
  $('btnSaveProfile').onclick = () => Profile.saveProfile();
  $('btnSyncLocal').onclick = () => Profile.openSheet();
  $('btnRename').onclick = () => Profile.renameDetail();
  $('btnDeleteSession').onclick = () => Profile.deleteDetail();
  $('detailClose').onclick = () => Profile.closeDetail();
  $('detailTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); Profile.renameDetail(); } });
  $('btnLogout').onclick = () => App.doSignout();
  $('btnClearLocal').onclick = () => App.clearLocal();

  // 本机记录同步面板
  $('btnMigrateYes').onclick = () => Profile.syncNow();
  $('sessionDetail').oncancel = e => { e.preventDefault(); Profile.closeDetail(); };
  $('migrateVeil').oncancel = e => { e.preventDefault(); if (!Cloud.migrating) Profile.closeSheet(); };
  $('btnMigrateNo').onclick = () => {
    Store.write(Store.key(Store.BASE_PROMPT), true);   // 记下来，下次登录不再重复弹窗；个人中心里随时能手动同步
    Profile.closeSheet();
    toast('已跳过同步，记录继续留在本机；需要时可在个人中心点「把本机记录传到云端」', 'warn');
  };

  InputTabs.init();
  NoteSheet.init();
  P3.init();
  // Escape in a native dialog is handled by that dialog, never by the practice shortcut.
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !document.querySelector('dialog[open]') &&
        !$('veil').classList.contains('on') && !$('screen-practice').hidden) {
      e.preventDefault();
      $('btnQuit').click();
    }
  });
  // 闯关浮层是模态的：Tab 圈在浮层内，关掉之后焦点由 closeQuizVeil 还回来
  $('quizVeil').addEventListener('keydown', (e) => { if (e.key === 'Tab') trapTab(e, $('quizVeil')); });
  $('qSubmit').onclick = submitQuiz;
  $('qSkipBtn').onclick = skipQuiz;
}

function chunkLabel() {
  const range = CHUNK_TARGET[$('chunk').value] || CHUNK_TARGET.mid;
  return '每段约 ' + range.join('–') + ' 字';
}

function updateSplitInfo() {
  const raw = (Book.selectedText || $('srcText').value).trim();
  const title = Book.selectedTitle || $('textTitle').value.trim();
  const source = Book.selectedText ? (Book.selectedBuiltTitle ? '内置讲义' : '专项练习册') : App.textOrigin;
  $('sourceCaption').textContent = raw ? [source, title].filter(Boolean).join(' · ') : '尚未选择内容';
  $('sourcePreview').textContent = raw ? raw.slice(0, 140) + (raw.length > 140 ? '…' : '') : '选一篇练习册内容、粘贴原文，或从照片中识别文字。';
  const existing = Book.selectedBuiltTitle && Workbench.docs.find(d => d.source === 'builtin' && d.title === title);
  $('splitInfo').textContent = existing ? '已保存的教材 · ' + existing.segments.length + ' 段（沿用原分段）'
    : chunkLabel() + (raw ? ' · ' + raw.length + ' 字，共 ' + splitSegments(raw).length + ' 段' : '');
}

/* ---------- 启动 ------------------------------------------------------ */
(async function boot() {
  UI.init();
  AppConfig.load();
  Auth.init();
  Cloud.init();
  loadCfg();
  updateSplitInfo();
  bind();
  Book.init();
  Workbench.init();
  refreshKeyState();
  App.renderAuthMode();
  App.renderChip();
  // 地址通不通、表建没建，只影响一行提示，所以放在后台跑，不阻塞首屏与算法
  AppConfig.check().then(() => { App.renderChip(); App.renderAuthMode(); });

  let session = null;
  try {
    session = await Auth.restore();
    if (!session) { Store.setAccount(null); App.renderChip(); }
  } catch (e) {
    // 恢复失败绝不能拖垮算法演示：退回本地模式，页面照常可用
    AppConfig.enabled = false;
    Auth.enabled = false;
    AppConfig.reason = '账号服务初始化失败（' + (e && e.message ? e.message : e) + '）';
    App.renderChip();
    App.renderAuthMode();
  }

  // restore() 里记下的事实（换设备点邮件链接失败、账号已不存在…）必须让用户看到，
  // 只存在变量里等于没说。
  if (Auth.note) { toast(Auth.note, 'warn'); Auth.note = ''; }

  // 邮件重置链接落地：会话已换到手且本机存着重置标记，就请用户设置新密码
  let pending = '';
  try { pending = localStorage.getItem(Auth.PENDING_RESET) || ''; } catch (e) {}
  if (session && pending === '1') {
    $('recoverCard').hidden = false;
    go('auth');
    toast('身份已验证，请设置新密码');
    await App.afterSignIn(false);
  } else if (session) {
    await App.afterSignIn(false);
  }

  // 预加载语音列表（部分浏览器需异步才有结果）
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
})();
