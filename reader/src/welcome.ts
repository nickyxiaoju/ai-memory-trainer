import type { ReadingDoc } from './types';
import { icon } from './ui.ts';

const quantity = (n: number) => '零一两三四五六七八九'[n] ?? String(n);

export function WelcomePage(doc: ReadingDoc, staticDemo: boolean): string {
  const gates = doc.sections.reduce((count, section) => count + (section.checkpoint ? 1 : 0), 0);
  return `<main id="main" class="welcome-page" tabindex="-1" aria-labelledby="welcome-title">
    <div class="welcome-inner"><div class="welcome-hero">
      <div class="welcome-copy"><p class="welcome-kicker">AI 沉浸式记忆训练助手 / 主动阅读</p>
        <h1 id="welcome-title">读过的，<br><em>真正留下。</em></h1>
        <p class="welcome-deck">给正在读教材与讲义的你：读一节原文，核对一句关键证据，再继续。</p>
        <div class="welcome-actions"><button type="button" class="primary welcome-primary" data-act="open" data-id="${escapeHtml(doc.id)}">打开示例讲义 ${icon('arrow', 17)}</button>
          <button type="button" class="welcome-library" data-act="library">我的资料库</button></div>
        <p class="welcome-meta">${quantity(doc.sections.length)}页原创讲义 · ${quantity(gates)}个检查点 · 无需登录</p>
      </div>
      <div class="welcome-papers" aria-hidden="true"><div class="welcome-sheet sheet-back"></div><div class="welcome-sheet sheet-middle"></div>
        <div class="welcome-sheet sheet-front"><i class="paper-ribbon"></i><div class="paper-heading"></div>
          <div class="paper-paragraph"><i></i><i></i><i></i></div><div class="paper-evidence"></div><div class="paper-paragraph"><i></i><i></i></div></div>
      </div></div>
      <ol class="welcome-steps" aria-label="主动阅读的三个步骤">
        <li><span aria-hidden="true">01</span><div><h2>读原文</h2><p>保留原页，也能切换重排</p></div></li>
        <li><span aria-hidden="true">02</span><div><h2>核对理解</h2><p>在原句填空，或先说说理解</p></div></li>
        <li><span aria-hidden="true">03</span><div><h2>带着证据复习</h2><p>回到来源，重新练习易错处</p></div></li>
      </ol>
      <footer class="welcome-foot"><p>${staticDemo ? '在线版体验内置讲义；导入自己的资料需运行本机版。' : '本机版可从资料库导入 PDF、DOCX、PPTX 与 UTF-8 TXT。'}</p><p>示例使用本地规则核对，不调用云端 AI。进度保存在此浏览器。</p></footer>
    </div></main>`;
}
