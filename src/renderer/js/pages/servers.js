'use strict';
/* 服务端（腐竹版）页：内容在 js/serverui.js（列表、新建、详情、控制台……），这里只是页面的壳 */
(function () {
  const { h, $ } = A;
  let root;

  function build() {
    root = $('#page-servers');
    A.mount(root, h('div.page-inner',
      h('div.page-head', h('div', h('h1', '服务端'), h('p', '按游戏配置一键生成对应的服务端，开给朋友玩。开着的时候，朋友也能在「一键联机」里用房间码进来'))),
      A.serverUi.render()));
  }

  function init() {
    A.serverUi.init();
    build();
  }

  A.pages.servers = { init, show: () => { build(); A.serverUi.refresh(); }, title: '服务端' };
})();
