'use strict';
/*
 * 「推荐」「默认」「精选」的标记。我们没有收任何 Mod / 插件作者、服务器腐竹的赞助：
 * - A.recBadge(理由)：推荐标签，鼠标停上去显示为什么推荐（读屏也读得到）
 * - A.noSponsor()：推荐列表底下的一行声明，点「怎么挑的」看挑选的办法
 * 设置 → 关于里也有一句（A.SPONSOR_TEXT）
 */
(function () {
  const { h, icon } = A;

  const SPONSOR_TEXT = '没有收任何 Mod / 插件作者、服务器腐竹的赞助。启动器里标「推荐」「精选」「默认」的，只看下载量、还在不在更新、和你选的版本合不合';
  const HOW = [
    '下载量：Modrinth、Hangar 等网站上的下载次数，用的人多，出了问题也好找答案',
    '还在不在更新：作者最近还在修 bug、跟新版本的优先',
    '合不合：支持你选的游戏版本和加载器，和其他推荐的东西不冲突',
    '没有人付钱让我们推荐。推荐的只是默认勾上，都可以换掉或者不要',
  ];

  /** 推荐标签：reason 是一句话的理由 */
  function recBadge(reason, label = '推荐', kind = 'accent') {
    return h('span', { class: `badge ${kind} rec-badge`, 'data-tip': `为什么${label}：${reason}`, 'aria-label': `${label}：${reason}` }, label);
  }

  /** 推荐列表底下的声明；what：推荐的是什么（「推荐的服务端」「默认勾上的 Mod」……） */
  function noSponsor(what = '这里的推荐') {
    const how = h('button.no-sponsor-how', { type: 'button', onclick: (e) => {
      e.stopPropagation();
      A.popover(how, h('div.no-sponsor-pop', h('b', '推荐是怎么挑的'), h('ul', HOW.map((x) => h('li', x)))), { width: 340 });
    } }, '怎么挑的');
    return h('div.no-sponsor', icon('info', 13), h('span', `${what}没有收任何作者或腐竹的赞助，只看下载量、还在不在更新、和这个版本合不合。`, how));
  }

  Object.assign(A, { recBadge, noSponsor, SPONSOR_TEXT });
})();
