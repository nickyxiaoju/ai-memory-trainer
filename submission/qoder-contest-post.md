# 2026 Qoder 高校创造力大赛｜AI 沉浸式记忆训练助手：让读过的，真正留下

## 作品链接

[查看作品源码](https://github.com/nickyxiaoju/ai-memory-trainer/tree/feat/folio-quiet-design)

新版已在本机发布包走通，尚未在统一 Qoder Sites 站点发布并通过匿名验收，因此这里不列在线体验链接。想先体验，可在上述分支运行 `npm run build:web`，再运行 `node scripts/serve.mjs --port 5189 --host 127.0.0.1`，通过本地服务的 `/folio/` 打开。内置讲义无需登录，也无需配置 API Key。

## 1. 自我介绍

【待填写：你的昵称、院校或身份，以及一句真实的自我介绍。】

## 2. 我的作品是什么

这是一个面向教材与讲义阅读者的主动阅读工作台：把“看过了”变成原文中可核对的填空与理解检查，让阅读、练习和回看发生在同一条路径上。

它不会一上来把你带进复杂配置。打开示例，读一节原文，核对一句关键证据，通过后再由你决定继续，还是留在这一页回看。

![桌面欢迎页：打开示例讲义或进入资料库](https://raw.githubusercontent.com/nickyxiaoju/ai-memory-trainer/feat/folio-quiet-design/submission/assets/welcome-desktop.png)

图 1 · 本机发布包，1440×900。首次到访，还没有阅读记录。

![桌面阅读：章节目录、讲义原页与带来源的旁注](https://raw.githubusercontent.com/nickyxiaoju/ai-memory-trainer/feat/folio-quiet-design/submission/assets/reader-desktop.png)

图 2 · 本机发布包，1440×900。琥珀色标注把原句和右侧旁注连在一起。

## 3. 为什么做

阅读中的一个落差是：文字看起来很熟悉，合上之后，却未必能说清关键关系。

这个作品想解决的不是“怎样再生成一份摘要”，而是“怎样确认自己真的读进去了”。所以，练习留在原文里，旁注能回到证据；答错以后可以继续改，通过以后也不会突然把你带走。

这次界面选择了暖纸色、克制的陶土色和清楚的文字层次。希望设计帮助人把注意力留在内容上，而不是让装饰抢走阅读。

## 4. 怎么用

1. 进入主动阅读工作台，点击「打开示例讲义」；已有进度时会直接恢复阅读。
2. 阅读原页，或切换「重排」；点击琥珀色标注查看旁注，再点原文回链找到证据。
3. 点击「开始原位填空」，在原句中补词；第一页也可以「先说说理解」。答错可以继续修改。
4. 检查点通过后，自己选择继续下一节；读完最后一页，点击「完成阅读，查看总结」。
5. 在总结里回看概念与误答，再进入对应原文重练。刷新后，已保存的阅读进度仍在当前浏览器。

![手机视口练习：放大后的讲义原页上保留可编辑填空](https://raw.githubusercontent.com/nickyxiaoju/ai-memory-trainer/feat/folio-quiet-design/submission/assets/practice-mobile.png)

图 3 · 本机发布包，Chrome 模拟 390×844 手机视口。第二页放大到 160%，输入仍在原句中；不是真机软键盘截图。

![桌面总结：两处检查点的通过方式与首次误答](https://raw.githubusercontent.com/nickyxiaoju/ai-memory-trainer/feat/folio-quiet-design/submission/assets/summary-desktop.png)

图 4 · 本机发布包，1440×900。两处检查点均经原文填空核对，曾答错的第一页排在前面。

## 5. 用 Qoder 做出来的过程

【待填写：实际交给 Qoder 的任务与步骤。】

【待填写：你亲自修改、纠正或坚持保留的交互与设计取舍。】

【待补真实凭证：需求对话、生成/修改过程、你修改后的对照，以及 Qoder Sites 发布与公开访问设置截图。】

## 当前演示边界

本次静态阅读演示使用三页原创讲义和两个检查点，不接收文件导入。理解检查使用本地概念规则，不是通用大模型语义评分；阅读进度保存在当前浏览器，清除站点数据会丢失，也不会自动跨设备同步。
