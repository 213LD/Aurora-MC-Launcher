'use strict';
/**
 * 日志按时间戳 / 事件分块：鼠标悬停整块点亮、划选文字不误触发复制、单击整块复制、多选勾选批量复制 / 脱敏导出。
 * 日志中心与服务端控制台共用；在 Node 单元测试环境下也可直接 require 测试分组规则。
 */
(function () {
  // 明确新开一块的行：带时间戳前缀、[Aurora]、控制台发送的命令行、分段线
  const EXPLICIT_START_RE = /^(?:\s*\[(?:\d{4}-\d{2}-\d{2}[T ])?\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?:\s|\])|\s*\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}:\d{2}|\[Aurora\]|> |(?:----|====|\*\*\*\*)\s)/;
  // 紧跟在上一条事件后面的续行：缩进堆栈（at ...）、Caused by / Suppressed / ... N more、Java 异常类名开头
  const CONTINUATION_RE = /^(?:\s+\S|Caused by:|Suppressed:|\.{3}\s+\d+\s+more\b|[\w$.]+(?:Exception|Error|Throwable)\b(?::|\s|$))/;

  /** 判断某一行是否属于上一个日志块的续行（异常堆栈、Caused by 等归到同一块里） */
  function isBlockContinuation(text, prevBlock) {
    if (!prevBlock || !prevBlock.lines || !prevBlock.lines.length || prevBlock.lines.length >= 200) return false;
    const s = String(text || '');
    if (!s.trim()) return false;
    if (EXPLICIT_START_RE.test(s)) return false;
    return CONTINUATION_RE.test(s);
  }

  /** 把按行排列的日志拆成块：[{ lines: [...] }] */
  function groupLines(lines) {
    const out = [];
    for (const l of lines || []) {
      const prev = out[out.length - 1];
      if (isBlockContinuation(l && l.text, prev)) prev.lines.push(l);
      else out.push({ lines: [l] });
    }
    return out;
  }

  /** 按行切分长文本用于在线翻译（控制每段长度不超过接口上限） */
  function splitChunksForTranslate(text, maxChars = 3800) {
    const src = String(text || '');
    if (!src) return [];
    if (src.length <= maxChars) return [src];
    const chunks = [];
    let cur = '';
    for (const line of src.split(/\r?\n/)) {
      if (line.length > maxChars) {
        if (cur) { chunks.push(cur); cur = ''; }
        for (let i = 0; i < line.length; i += maxChars) chunks.push(line.slice(i, i + maxChars));
        continue;
      }
      const next = cur ? `${cur}\n${line}` : line;
      if (next.length > maxChars) {
        chunks.push(cur);
        cur = line;
      } else {
        cur = next;
      }
    }
    if (cur) chunks.push(cur);
    return chunks;
  }

  let activeSelPop = null;
  function clearSelPop() {
    if (activeSelPop) {
      activeSelPop.remove();
      activeSelPop = null;
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('mousedown', (e) => { // pitfall-ok：模块顶层初始化时只注册一次，收起划选浮窗
      if (activeSelPop && e.target && e.target.closest && e.target.closest('.log-sel-pop')) return;
      clearSelPop();
    });
  }

  async function translateLongText(raw, { shouldStop } = {}) {
    const chunks = splitChunksForTranslate(raw, 3800);
    if (!chunks.length) return { text: '', engine: '' };
    const out = [];
    let engine = '';
    for (const chunk of chunks) {
      if (shouldStop && shouldStop()) return { text: out.join('\n'), engine, aborted: true };
      const r = await A.api('servers:translate', chunk, 'zh-CN');
      if (r && r.engine) engine = r.engine;
      out.push((r && r.text) || chunk);
    }
    return { text: out.join('\n'), engine };
  }

  /** 打开日志翻译弹窗：支持划选/多选分块对照查看、一键复制与外部翻译网站兜底 */
  function openTranslateModal(items, { title = '日志翻译' } = {}) {
    const { h, icon, api } = A;
    const list = (items || []).filter((it) => it && String(it.raw || '').trim());
    if (!list.length) {
      A.toast({ level: 'warn', text: '没有可翻译的日志内容' });
      return;
    }
    let mode = 'pair'; // pair | tr
    let closed = false;
    let loading = true;
    let errMsg = '';
    let doneCount = 0;
    let engineName = '';
    const translated = list.map((it) => ({ raw: it.raw, tr: '', error: '' }));

    const headInfo = h('div.log-tr-head');
    const contentBox = h('div.log-tr-body');
    const body = h('div.log-tr-modal', headInfo, contentBox);

    const allTranslatedText = () => translated.filter((x) => x.tr).map((x) => x.tr).join('\n\n');

    function renderBody() {
      const modeSeg = A.seg(
        [{ value: 'pair', label: '对照原文' }, { value: 'tr', label: '仅看译文' }],
        mode,
        (v) => { mode = v; renderBody(); },
      );
      A.mount(headInfo,
        h('span.faint', { style: { fontSize: '12.5px' } },
          loading
            ? `正在翻译（${doneCount}/${list.length} 块）…`
            : errMsg
              ? `翻译未完成：${errMsg}`
              : `共 ${list.length} 块${engineName ? ` · 引擎：${engineName}` : ''}`),
        h('div.spacer'),
        modeSeg);
      A.mount(contentBox, translated.map((it, idx) => h('div.log-tr-item',
        list.length > 1 ? h('div.faint.log-tr-idx', `第 ${idx + 1} 块`) : null,
        mode === 'pair' ? h('pre.log-tr-raw', { 'data-no-tr': '' }, it.raw) : null,
        it.error
          ? h('div.err', it.error)
          : it.tr
            ? h('div.log-tr-text', it.tr)
            : h('div.row.gap-s.faint', { style: { fontSize: '12.5px', padding: '6px 0' } }, h('span.spinner.xs'), h('span', '翻译中…')))));
    }

    const m = A.modal({
      title,
      icon: 'globe',
      size: 'lg',
      body,
      onClose: () => { closed = true; },
      actions: [
        { label: '翻译设置', kind: 'ghost', left: true, icon: 'settings', onClick: () => { A.go('settings', { focus: 'translate' }); } },
        {
          label: '其他翻译', kind: 'ghost', left: true, icon: 'external',
          onClick: async (e) => {
            const sample = list.map((x) => x.raw).join('\n').slice(0, 1500);
            A.copy(sample);
            const sites = await api('servers:translateSites', sample, 'zh-CN').catch(() => []); // pitfall-ok：失败时不弹出菜单
            if (sites.length) A.menu(e.currentTarget, sites.map((s) => ({ label: s.name, icon: 'external', onClick: () => api('shell:external', s.url) })));
            return false;
          },
        },
        {
          label: '复制译文', kind: '', icon: 'copy',
          onClick: () => {
            const txt = allTranslatedText();
            if (!txt) { A.toast({ level: 'warn', text: '还没有译文可复制' }); return false; }
            A.copy(txt);
            return false;
          },
        },
        { label: '关闭', kind: 'primary' },
      ],
    });
    renderBody();

    (async () => {
      for (let i = 0; i < translated.length; i++) {
        if (closed) return;
        try {
          const res = await translateLongText(translated[i].raw, { shouldStop: () => closed });
          if (closed || res.aborted) return;
          translated[i].tr = res.text;
          if (res.engine) engineName = res.engine;
          doneCount++;
        } catch (e) {
          if (closed) return;
          const msg = (e && e.message) || String(e || '翻译失败');
          translated[i].error = msg;
          errMsg = msg;
          break;
        }
        renderBody();
      }
      loading = false;
      if (!closed) renderBody();
    })();
    return m;
  }

  function create({ container, renderLine, onChange, title = '日志翻译' } = {}) {
    const { h, icon, api } = A;
    let blocks = []; // [{ id, lines, el, chk, mainEl, linesEl, trHost, trBtn, trText, trEngine, trShown, trError, trBusy, copyTimer }]
    let nextId = 1;
    let multi = false;
    let lastToggledIdx = -1;
    const selected = new Set();
    let downPos = null;
    let popTimer = null;

    container.classList.add('log-blocks-host');

    const syncSelectedVisual = (b) => {
      const on = selected.has(b.id);
      b.el.classList.toggle('is-selected', on);
      b.chk.setAttribute('aria-checked', on ? 'true' : 'false');
    };

    const flashCopied = (b) => {
      b.el.classList.add('copied');
      if (b.copyTimer) clearTimeout(b.copyTimer);
      b.copyTimer = setTimeout(() => {
        b.el.classList.remove('copied');
        b.copyTimer = null;
      }, 650);
    };

    const renderBlockTr = (b) => {
      b.el.classList.toggle('has-tr', !!(b.trText && b.trShown));
      b.trBtn.classList.toggle('on', !!(b.trText && b.trShown));
      b.trBtn.disabled = !!b.trBusy;
      b.trBtn.dataset.tip = b.trBusy ? '正在翻译…' : (b.trText && b.trShown ? '收起译文' : (b.trText ? '展开译文' : '翻译这一块'));
      if (!b.trBusy && (!b.trShown || (!b.trText && !b.trError))) {
        A.clear(b.trHost);
        b.trHost.hidden = true;
        return;
      }
      b.trHost.hidden = false;
      if (b.trBusy) {
        A.mount(b.trHost, h('div.log-block-tr-msg.faint', h('span.spinner.xs'), h('span', '正在翻译这一块…')));
        return;
      }
      if (b.trError) {
        A.mount(b.trHost,
          h('div.log-block-tr-head',
            h('span.log-block-tr-err', `翻译失败：${b.trError}`),
            h('button.btn.sm.ghost', { type: 'button', onclick: () => A.go('settings', { focus: 'translate' }) }, '翻译设置'),
            h('button.btn.sm.ghost', { type: 'button', onclick: () => { b.trError = ''; b.trShown = false; renderBlockTr(b); } }, '关闭')));
        return;
      }
      A.mount(b.trHost,
        h('div.log-block-tr-head',
          h('span.faint', b.trEngine ? `译文（${b.trEngine}）` : '译文'),
          h('div.spacer'),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => A.copy(b.trText) }, icon('copy', 12), '复制译文'),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => { b.trShown = false; renderBlockTr(b); } }, '收起')),
        h('div.log-block-tr-txt', b.trText));
    };

    const toggleBlockTranslate = async (b) => {
      if (b.trBusy) return;
      clearSelPop();
      if (b.trText) {
        b.trShown = !b.trShown;
        renderBlockTr(b);
        return;
      }
      const raw = b.lines.map((l) => l.text).join('\n').trim();
      if (!raw) return;
      b.trBusy = true;
      b.trError = '';
      b.trShown = true;
      renderBlockTr(b);
      try {
        const res = await translateLongText(raw);
        if (!b.el.isConnected) return;
        b.trText = res.text || raw;
        b.trEngine = res.engine || '';
      } catch (e) {
        if (!b.el.isConnected) return;
        b.trError = (e && e.message) || String(e || '翻译失败');
      } finally {
        b.trBusy = false;
        if (b.el.isConnected) renderBlockTr(b);
      }
    };

    const makeBlockEl = (lines) => {
      const id = nextId++;
      const chk = h('span.log-block-chk', {
        role: 'checkbox',
        'aria-checked': 'false',
        'aria-label': '勾选这条日志',
        tabindex: multi ? '0' : '-1',
      });
      const linesEl = h('div.log-block-lines');
      for (const l of lines) {
        const node = renderLine(l);
        if (node) linesEl.appendChild(node);
      }
      const trHost = h('div.log-block-tr', { hidden: true });
      const mainEl = h('div.log-block-main', linesEl, trHost);
      const trBtn = h('button.btn.sm.icon.ghost.log-block-tr-btn', {
        type: 'button',
        'data-net': '',
        'data-tip': '翻译这一块',
        'aria-label': '翻译这一块日志',
        onmousedown: (e) => e.stopPropagation(),
        onclick: (e) => {
          e.stopPropagation();
          const b = blocks.find((x) => x.id === id);
          if (b) toggleBlockTranslate(b);
        },
      }, icon('globe', 13));
      const el = h('div.log-block', { 'data-block-id': String(id) }, chk, mainEl, trBtn);
      return {
        id, lines: [...lines], el, chk, mainEl, linesEl, trHost, trBtn,
        trText: '', trEngine: '', trShown: false, trError: '', trBusy: false, copyTimer: null,
      };
    };

    const getDraggedText = () => {
      if (typeof window === 'undefined' || !window.getSelection) return '';
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
      const range = sel.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) return '';
      return String(sel.toString() || '').trim();
    };

    const showSelectionPopover = () => {
      clearSelPop();
      if (!container.isConnected) return;
      const txt = getDraggedText();
      if (!txt) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return;
      const pop = h('div.log-sel-pop',
        h('button.btn.sm.primary', {
          type: 'button',
          'data-net': '',
          onmousedown: (e) => e.preventDefault(),
          onclick: () => {
            clearSelPop();
            openTranslateModal([{ raw: txt }], { title });
          },
        }, icon('globe', 13), '翻译选中'),
        h('button.btn.sm.ghost', {
          type: 'button',
          onmousedown: (e) => e.preventDefault(),
          onclick: () => { A.copy(txt); clearSelPop(); },
        }, icon('copy', 13), '复制'));
      document.body.appendChild(pop);
      const pr = pop.getBoundingClientRect();
      let top = rect.top - pr.height - 8;
      if (top < 8) top = rect.bottom + 8;
      top = Math.max(8, Math.min(top, window.innerHeight - pr.height - 8));
      const left = Math.max(8, Math.min(rect.left + rect.width / 2 - pr.width / 2, window.innerWidth - pr.width - 8));
      pop.style.top = `${top}px`;
      pop.style.left = `${left}px`;
      activeSelPop = pop;
    };

    const scheduleSelectionPop = () => {
      clearTimeout(popTimer);
      popTimer = setTimeout(showSelectionPopover, 10);
    };

    container.addEventListener('scroll', clearSelPop, { passive: true });
    container.addEventListener('mouseup', scheduleSelectionPop);
    container.addEventListener('keyup', (e) => {
      if (e.shiftKey || (e.ctrlKey && e.key.toLowerCase() === 'a')) scheduleSelectionPop();
    });

    const toggleAt = (idx, shiftKey) => {
      const target = blocks[idx];
      if (!target) return;
      const want = !selected.has(target.id);
      if (shiftKey && lastToggledIdx >= 0 && lastToggledIdx < blocks.length) {
        const from = Math.min(lastToggledIdx, idx);
        const to = Math.max(lastToggledIdx, idx);
        for (let k = from; k <= to; k++) {
          const bk = blocks[k];
          if (want) selected.add(bk.id);
          else selected.delete(bk.id);
          syncSelectedVisual(bk);
        }
      } else {
        if (want) selected.add(target.id);
        else selected.delete(target.id);
        syncSelectedVisual(target);
      }
      lastToggledIdx = idx;
      if (onChange) onChange();
    };

    container.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) { downPos = null; return; }
      downPos = { x: e.clientX, y: e.clientY };
    });

    container.addEventListener('click', (e) => {
      if (e.button !== 0 || e.detail > 1) return;
      if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, .log-block-tr, .log-block-tr-btn')) return;
      const blockEl = e.target && e.target.closest && e.target.closest('.log-block');
      if (!blockEl) return;
      if (downPos && Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) return;
      const sel = window.getSelection && window.getSelection();
      if (sel && !sel.isCollapsed && String(sel).length > 0) return;

      const idx = blocks.findIndex((b) => b.el === blockEl);
      if (idx < 0) return;
      const b = blocks[idx];
      if (multi) {
        if (e.shiftKey && sel) sel.removeAllRanges();
        toggleAt(idx, e.shiftKey);
        return;
      }
      const txt = b.lines.map((l) => l.text).join('\n');
      A.copy(txt);
      flashCopied(b);
    });

    container.addEventListener('keydown', (e) => {
      if (!multi || (e.key !== 'Enter' && e.key !== ' ')) return;
      const chkEl = e.target && e.target.closest && e.target.closest('.log-block-chk');
      if (!chkEl) return;
      const blockEl = chkEl.closest('.log-block');
      const idx = blocks.findIndex((b) => b.el === blockEl);
      if (idx < 0) return;
      e.preventDefault();
      toggleAt(idx, e.shiftKey);
    });

    const setLines = (lines, { headerNode = null, emptyNode = null } = {}) => {
      clearSelPop();
      blocks = [];
      selected.clear();
      lastToggledIdx = -1;
      const frag = document.createDocumentFragment();
      if (headerNode) frag.appendChild(headerNode);
      const grouped = groupLines(lines);
      if (!grouped.length && emptyNode) frag.appendChild(emptyNode);
      for (const g of grouped) {
        const b = makeBlockEl(g.lines);
        blocks.push(b);
        frag.appendChild(b.el);
      }
      A.clear(container);
      container.appendChild(frag);
      container.classList.toggle('is-multi', multi);
      if (onChange) onChange();
    };

    const append = (newLines, maxLines = 6000) => {
      if (!newLines || !newLines.length) return;
      const empty = container.querySelector('.log-empty, .lc-empty');
      if (empty) empty.remove();
      const frag = document.createDocumentFragment();
      let changed = false;
      for (const l of newLines) {
        const prev = blocks[blocks.length - 1];
        if (prev && isBlockContinuation(l && l.text, prev)) {
          prev.lines.push(l);
          const node = renderLine(l);
          if (node) prev.linesEl.appendChild(node);
          changed = true;
        } else {
          const b = makeBlockEl([l]);
          blocks.push(b);
          frag.appendChild(b.el);
          changed = true;
        }
      }
      if (frag.childNodes.length) container.appendChild(frag);
      if (maxLines > 0) {
        let total = blocks.reduce((acc, b) => acc + b.lines.length, 0);
        while (total > maxLines && blocks.length > 1) {
          const old = blocks.shift();
          total -= old.lines.length;
          if (old.copyTimer) clearTimeout(old.copyTimer);
          old.el.remove();
          selected.delete(old.id);
          lastToggledIdx = -1;
        }
      }
      if (changed && onChange) onChange();
    };

    const setMulti = (v) => {
      const next = !!v;
      if (next === multi) return;
      multi = next;
      container.classList.toggle('is-multi', multi);
      if (!multi) {
        selected.clear();
        lastToggledIdx = -1;
      }
      for (const b of blocks) {
        b.chk.tabIndex = multi ? 0 : -1;
        syncSelectedVisual(b);
      }
      if (onChange) onChange();
    };

    const selectAll = () => {
      for (const b of blocks) {
        selected.add(b.id);
        syncSelectedVisual(b);
      }
      if (onChange) onChange();
    };

    const clearSelection = () => {
      selected.clear();
      lastToggledIdx = -1;
      for (const b of blocks) syncSelectedVisual(b);
      if (onChange) onChange();
    };

    const selectedBlocks = () => blocks.filter((b) => selected.has(b.id));
    const selectedText = () => selectedBlocks().map((b) => b.lines.map((l) => l.text).join('\n')).join('\n');

    const copySelected = () => {
      const txt = selectedText();
      if (!txt) return;
      A.copy(txt);
    };

    const exportSelected = async (defaultName) => {
      const txt = selectedText();
      if (!txt) return null;
      try {
        const p = await api('logs:exportText', txt, defaultName || `aurora-log-${Date.now()}.log`);
        if (p) A.toast({ level: 'ok', text: '已导出选中的日志（已自动隐藏登录令牌）' });
        return p;
      } catch (e) {
        A.errorToast('导出失败', e);
        return null;
      }
    };

    const translateSelected = () => {
      const picked = selectedBlocks().map((b) => ({ raw: b.lines.map((l) => l.text).join('\n') }));
      if (!picked.length) return;
      openTranslateModal(picked, { title });
    };

    const translateBlocksWhere = (pred, modalTitle, limit = 25) => {
      const matched = (pred ? blocks.filter(pred) : blocks).slice(-limit);
      if (!matched.length) {
        A.toast({ level: 'info', text: '当前日志里没有符合条件的内容' });
        return;
      }
      openTranslateModal(matched.map((b) => ({ raw: b.lines.map((l) => l.text).join('\n') })), { title: modalTitle || title });
    };

    return {
      setLines,
      append,
      setMulti,
      isMulti: () => multi,
      selectAll,
      clearSelection,
      selectedCount: () => selectedBlocks().length,
      blockCount: () => blocks.length,
      selectedText,
      getDraggedText,
      copySelected,
      exportSelected,
      translateSelected,
      translateBlocksWhere,
    };
  }

  /** 工具栏翻译入口：优先翻译鼠标划选或已多选日志块，否则提供分块多选/按警告错误/最近日志菜单 */
  function translateButton(ctrl, { title = '日志翻译', onMultiOpen } = {}) {
    const { h, icon } = A;
    const isErrOrWarnBlock = (b) => b.lines.some((l) => {
      const lv = String((l && l.level) || '').toUpperCase();
      if (lv === 'ERROR' || lv === 'FATAL' || lv === 'WARN' || lv === 'WARNING' || lv === 'SEVERE') return true;
      return /\b(?:WARN|WARNING|ERROR|FATAL|SEVERE|Exception|Error)\b/.test(String((l && l.text) || ''));
    });
    return h('button.btn.sm.ghost', {
      type: 'button',
      'data-net': '',
      'data-tip': '翻译日志：支持鼠标划选翻译、单块右侧翻译或分块多选批量翻译',
      onmousedown: (e) => e.preventDefault(),
      onclick: (e) => {
        if (!ctrl) return;
        const dragged = ctrl.getDraggedText();
        if (dragged) {
          clearSelPop();
          openTranslateModal([{ raw: dragged }], { title });
          return;
        }
        if (ctrl.isMulti() && ctrl.selectedCount() > 0) {
          ctrl.translateSelected();
          return;
        }
        A.menu(e.currentTarget, [
          {
            label: '分块多选并翻译',
            sub: '先勾选需要的日志块，再点顶部「翻译所选」',
            icon: 'check',
            onClick: () => {
              ctrl.setMulti(true);
              if (onMultiOpen) onMultiOpen();
            },
          },
          {
            label: '翻译错误与警告日志',
            sub: '提取当前日志里的 WARN / ERROR 块（最多最近 25 块）',
            icon: 'alert',
            onClick: () => ctrl.translateBlocksWhere(isErrOrWarnBlock, `${title} · 错误与警告`),
          },
          {
            label: '翻译最近 25 块日志',
            icon: 'globe',
            onClick: () => ctrl.translateBlocksWhere(null, `${title} · 最近日志`),
          },
          { sep: true },
          {
            label: '翻译服务设置',
            sub: '谷歌、小牛、火山、阿里云、讯飞、百度、Azure、DeepL',
            icon: 'settings',
            onClick: () => A.go('settings', { focus: 'translate' }),
          },
        ]);
      },
    }, icon('globe', 14), '翻译');
  }

  /** 多选操作条：已选计数、全选/清空、一键复制、一键翻译、一键导出、退出多选 */
  function selectionBar(ctrl, { getExportName, onExit } = {}) {
    const { h, icon } = A;
    if (!ctrl || !ctrl.isMulti()) return null;
    const total = ctrl.blockCount();
    const n = ctrl.selectedCount();
    const allSelected = total > 0 && n === total;
    return h('div.log-sel-bar',
      h('span.log-sel-count', `已选 ${n} / ${total} 块`),
      h('span.faint.log-sel-tip', '单击块勾选（支持 Shift 连选），鼠标划选或点右侧图标可翻译'),
      h('div.spacer'),
      h('button.btn.sm.ghost', {
        type: 'button',
        disabled: !total,
        onclick: () => (allSelected ? ctrl.clearSelection() : ctrl.selectAll()),
      }, allSelected ? '取消全选' : '全选'),
      n > 0 ? h('button.btn.sm.ghost', { type: 'button', onclick: () => ctrl.clearSelection() }, '清空') : null,
      h('button.btn.sm.primary', {
        type: 'button',
        disabled: !n,
        onclick: () => ctrl.copySelected(),
      }, icon('copy', 14), '复制所选'),
      h('button.btn.sm', {
        type: 'button',
        'data-net': '',
        disabled: !n,
        onclick: () => ctrl.translateSelected(),
      }, icon('globe', 14), '翻译所选'),
      h('button.btn.sm', {
        type: 'button',
        disabled: !n,
        onclick: () => ctrl.exportSelected(getExportName ? getExportName() : undefined),
      }, icon('upload', 14), '导出所选'),
      h('button.btn.sm.ghost', {
        type: 'button',
        onclick: () => {
          ctrl.setMulti(false);
          if (onExit) onExit();
        },
      }, '完成'));
  }

  const exported = { isBlockContinuation, groupLines, splitChunksForTranslate, openTranslateModal, translateButton, create, selectionBar };
  if (typeof A !== 'undefined') A.logBlocks = exported;
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
})();
