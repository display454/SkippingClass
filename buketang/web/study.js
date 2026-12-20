/* 自测只使用本机已生成的要点和手写内容，不再要求模型出题或评分。 */
const Study = (() => {
  const filters = {
    ready: ['今日待练', p => p.ready], again: ['再练', p => p.grade === 'again'],
    starred: ['收藏', p => p.starred], all: ['全部', () => true],
  };
  const examples = [
    ['CRC 校验通过，能证明传输一定没有出错吗？', '不能。余数为 0 只表示**没有检出差错**。如果差错多项式恰好是生成多项式的倍数，就有可能漏检。'],
    ['以太网交换机如何学习转发表？', '交换机从收到的帧的**源 MAC 地址**和**入端口**学习映射关系。决定下一步转发时，查询的是目的 MAC 地址。'],
    ['为什么经典共享式以太网要规定最短帧长？', '为了在最远两站发生冲突时，发送方仍处于发送状态，能够检测到冲突。最短发送时间不小于最坏情况下的往返传播时间 $2\\tau$。全双工交换式以太网不使用 CSMA/CD。'],
  ];

  let scope, lessonId, cards, queue, cursor, filter, demo, revealed, saving, ticket = 0;
  const current = () => queue[cursor];
  const dialog = () => $('#studyDialog');
  const area = () => $('#studyCard');
  const foot = () => $('#studyFoot');
  const feedback = message => {
    const box = $('#studyError');
    box.textContent = message;
    if (message) box.scrollIntoView({block: 'nearest'});
  };
  const action = (id, label, theme = 'line') =>
    `<button type="button" data-study="${id}" class="btn btn-${theme}">${label}</button>`;
  const matching = key => cards.filter(c => filters[key][1](c.progress));
  const issue = (number, label) => `<div class="folio-kicker"><span aria-hidden="true">${number}</span> ${label}</div>`;
  const marginNote = (html = '') => html && `<small class="folio-shortcut">${html}</small>`;
  function setStage(stage) {
    dialog().dataset.stage = stage;
  }
  function queueLine(label) {
    $('#studyFilter').innerHTML = `<div class="folio-index-label"><span aria-hidden="true">§</span> ${label}</div>`;
  }
  function updateCounts(forLesson, counts) {
    for (const item of [...state.lessons, state.lesson]) {
      if (item?.id === forLesson) item.reviews = counts;
    }
    refresh();
  }

  function refresh() {
    const total = (ls, key) => ls.reduce((sum, l) => sum + (l.reviews?.[key] || 0), 0);
    $('#dailyCount').textContent = String(total(state.lessons, 'ready'));
    const lesson = state.view === 'lesson' && state.lesson;
    if (!lesson && !(state.view === 'course' && state.course)) return;
    const box = $(lesson ? '#lessonRecall' : '#courseRecall');
    const rows = lesson ? [lesson] : lessonsOf(state.course.id);
    const n = total(rows, 'total'), ready = total(rows, 'ready'), again = total(rows, 'again');
    const corrupt = rows.some(l => l.review_error);
    const title = !n ? (lesson ? '不等生成，自己出题' : '整门课一起练') :
      (ready ? `今天待练 ${ready} 张` : '今天的卡片已练完');
    const detail = !n ? (lesson ? '先写一张问答卡，不需要密钥。' : '生成考点或在课堂里手写卡片后即可练习。') :
      `共 ${n} 张 · ${again} 张要再练 · ${total(rows, 'starred')} 张收藏`;
    box.innerHTML = `<div class="recall-text"><strong>${title}</strong><span>${detail}</span></div>
      ${n ? `<progress max="${n}" value="${n - ready}" aria-label="当前无需复习的卡片"></progress>` : ''}
      <div class="recall-actions">
      ${lesson ? action('write', '写一张卡', n ? 'line' : 'solid') : ''}
      ${n ? action('open', lesson ? '课堂自测' : '整门自测', 'solid') : ''}</div>
      ${corrupt ? '<p class="study-error">自测记录无法读取。请检查备份，原记录不会被覆盖。</p>' : ''}`;
  }

  async function open(kind, write = false) {
    if (dialog().open) return;
    const mine = ++ticket;
    demo = kind === 'demo';
    lessonId = kind === 'lesson' ? state.lesson.id : '';
    scope = lessonId ? '?lesson=' + encodeURIComponent(lessonId) :
      kind === 'course' ? '?course=' + encodeURIComponent(state.course.id) : '';
    $('#deckName').textContent = demo ? '计算机网络 · 示例' :
      (lessonId ? state.lesson.name : kind === 'course' ? state.course.name : '今日复习');
    $('#deckKind').textContent = demo ? '体验模式 · 退出后不保存' : '本地自测 · 不调用模型';
    saving = false;
    cards = []; queue = []; cursor = 0;
    $('#studyExport').hidden = true;
    $('#studyFilter').replaceChildren();
    setStage('loading');
    queueLine('练习手帖');
    area().innerHTML = `${issue('00', '准备')}<p class="folio-loading" role="status">正在整理卡片…</p>`;
    foot().replaceChildren();
    feedback('');
    Studio.stopPlayback();
    dialog().showModal();
    if (demo) {
      cards = examples.map(([question, answer], i) => ({
        id: String(i), question, answer, name: '计算机网络', type: '示例',
        progress: { ready: true, grade: '', starred: false, note: '' },
      }));
    } else {
      const data = await api('/api/review' + scope);
      if (ticket !== mine || !dialog().open) return;
      if (!data.ok) {
        setStage('error');
        area().innerHTML = `${issue('!', '打开失败')}<h3 tabindex="-1">暂时无法打开卡片</h3>`;
        feedback(data.error);
        foot().innerHTML = action('close', '关闭');
        return;
      }
      cards = data.cards;
    }
    if (write) return compose();
    begin('ready');
  }

  function renderFilters() {
    $('#studyExport').hidden = demo || !cards.length;
    $('#studyExport').disabled = !matching(filter).length;
    $('#studyExport').title = '导出当前筛选的题目、答案和已保存的笔记，纯文本格式';
    queueLine('练习范围');
    $('#studyFilter').insertAdjacentHTML('beforeend', `<div class="folio-filter-list" role="group" aria-label="筛选自测题目">${Object.keys(filters).map(key =>
      `<button type="button" data-filter="${key}" aria-pressed="${key === filter}"><span>${filters[key][0]}</span><b>${matching(key).length}</b></button>`
    ).join('')}</div>` + (lessonId ? action('write', '写一张卡', 'ghost') : ''));
  }

  function exportSheet() {
    const list = matching(filter);
    if (!list.length) return feedback('当前筛选没有卡片，换个范围再导出。');
    if (dirty()) return feedback('请先保存笔记，再导出练习单。');
    const title = $('#deckName').textContent;
    const lines = [title + ' · ' + filters[filter][0] + '练习单',
      '先回答前半部分，再对照后面的答案。模型整理的内容请以课程原文为准。', '', '一、先回忆', ''];
    list.forEach((c,i) => lines.push(`${i+1}. ${c.question}（${c.name}）`, '', ''));
    lines.push('二、参考答案与笔记', '');
    list.forEach((c,i) => {
      lines.push(`${i+1}. ${c.question}`, c.answer || '');
      if (c.stale) lines.push('注意：这是材料更新前的内容。');
      for (const f of c.formulas || []) lines.push(f.latex, f.explanation || '', f.conditions || '');
      for (const t of c.tables || []) {
        lines.push(t.caption || '', (t.columns || []).join(' | '));
        for (const row of t.rows || []) lines.push(row.join(' | '));
      }
      if (c.hint) lines.push('考法提示：' + c.hint);
      for (const p of c.pages || []) lines.push(`来源：${p.name} 第 ${p.local ?? p.page} 页`);
      if (c.clip) lines.push(`回听：${c.clip.name} ${fmtDur(c.clip.offset)}${c.clip.estimated ? '（估算）' : ''}`);
      if (c.progress.note) lines.push('笔记：' + c.progress.note);
      lines.push('');
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], {type:'text/plain;charset=utf-8'}));
    a.download = '不听课-' + filters[filter][0] + '-练习单.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  function begin(key) {
    filter = key;
    cursor = 0;
    queue = matching(key);
    if (key === 'ready') {
      // Prioritise a previous miss; break ties by the oldest due date.
      const priority = p => p.grade === 'again' ? 0 : p.due ? 1 : 2;
      queue.sort((a, b) => priority(a.progress) - priority(b.progress)
        || (a.progress.due || '').localeCompare(b.progress.due || ''));
    }
    renderCard();
  }

  function startPage() {
    Studio.stopPlayback();
    feedback('');
    revealed = false;
    $('.study-main').scrollTop = 0;
  }

  function renderCard() {
    startPage();
    renderFilters();
    const c = current();
    if (!c) {
      const miss = queue.filter(x => x.progress.grade === 'again').length;
      const next = cards.map(x => x.progress.due).filter(Boolean).sort()[0];
      let title, detail;
      if (queue.length) {
        title = '这一轮完成了';
        detail = `练了 ${queue.length} 张 · 记住 ${queue.length - miss} 张 · ${miss} 张需要再练`;
      } else if (!cards.length) {
        title = '还没有卡片';
        detail = '进入一堂课写一张问答卡，或从讲义、录音生成复习指导。每个有内容的考点都会变成自测卡。';
      } else if (filter === 'ready') {
        title = '今天的卡片已练完';
        detail = '仍可以切换到「全部」，随时提前温习。';
      } else {
        title = filter === 'again' ? '没有需要再练的卡片' : '还没有收藏';
        detail = '切换到「全部」查看所有卡片。';
      }
      setStage(queue.length ? 'complete' : 'empty');
      area().innerHTML = `<div class="deck-complete">${issue(queue.length ? '✓' : '—', queue.length ? '本轮小结' : '练习记录')}
        <h3 tabindex="-1">${title}</h3><p>${detail}</p>
        ${!demo && next && !matching('ready').length ? `<p class="folio-next">下次复习：${esc(next)}</p>` : ''}</div>`;
      foot().innerHTML = action('close', '完成') +
        (matching('again').length ? action('retry', '再练没记住的', 'solid') :
          cards.length ? action('all', '练习全部', 'solid') : lessonId ? action('write', '写一张卡', 'solid') : action('demo', '试做示例卡', 'solid'));
    } else {
      setStage('recall');
      area().innerHTML = `<div class="card-track">
        <span class="folio-page-number" aria-label="第 ${cursor + 1} 题，共 ${queue.length} 题">${cursor + 1} / ${queue.length}</span>
        <progress value="${cursor + 1}" max="${queue.length}" aria-label="本轮题目位置"></progress>
        <button class="star-card" data-study="star" aria-pressed="${c.progress.starred}">${c.progress.starred ? '★ 已收藏' : '☆ 收藏'}</button>
        </div><div class="card-origin"><p>${esc(c.name)} <span aria-hidden="true">·</span> ${esc(c.type)}</p>
        ${c.manual ? `<span class="folio-card-edit">${action('edit', '编辑', 'ghost')}${action('remove', '删除手写卡', 'ghost')}</span>` : ''}</div>
        ${c.stale ? '<p class="card-warn">材料已更新。这是上次的复习稿，请重新分析后核对来源。</p>' : ''}
        ${issue('01', '先回想')}
        <h3 tabindex="-1">${esc(c.question)}</h3>
        <div id="answer"><p class="card-prompt">${c.manual || demo ? '先试着回答，再翻开核对。' : '试着说出它的含义、适用条件，并举个例子。'}</p>
        <label class="folio-field" for="scratch">回忆草稿 <small>选填 · 不保存</small></label>
        <textarea id="scratch" rows="3" maxlength="4000" placeholder="写下关键词，或先在心里作答。"></textarea></div>`;
      foot().innerHTML = marginNote('<kbd>空格</kbd> 查看答案') + action('reveal', '查看答案', 'solid');
    }
    $('h3', area()).focus({preventScroll: true});
  }

  function evidence(c) {
    const formulas = (c.formulas || []).map(f => `<div class="answer-formula">
      ${RichText.render('$$\n' + f.latex + '\n$$')}<p>${esc(f.explanation)} ${esc(f.conditions)}</p>
      ${f.needs_review ? '<small>公式待核对，请以原讲义为准。</small>' : ''}</div>`).join('');
    const tables = (c.tables || []).map(t => `<div class="answer-table"><table>
      <caption>${esc(t.caption)}</caption>
      <thead><tr>${(t.columns || []).map(col => `<th>${esc(col)}</th>`).join('')}</tr></thead>
      <tbody>${(t.rows || []).map(row => `<tr>${row.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>`).join('');
    const pages = (c.pages || []).map((p,i) =>
      `<button class="btn btn-line btn-sm" data-source-page="${i}">${esc(p.name)} · 第 ${esc(p.local ?? p.page)} 页</button>`).join('');
    const clip = c.clip ? action('clip', `回听附近原声 ${esc(c.clip.timestamp)}${c.clip.estimated ? '（估算）' : ''}`) : '';
    return formulas + tables + (c.hint ? `<p><strong>考法提示：</strong>${esc(c.hint)}</p>` : '') +
      (pages || clip ? `<div class="card-sources"><span>核对来源</span>${pages}${clip}</div><div id="cardClip"></div>` : '');
  }

  function reveal() {
    if (revealed || !current()) return;
    const c = current(), draft = $('#scratch').value.trim();
    revealed = true;
    setStage('answer');
    $('#answer').innerHTML = `${draft ? `<div class="draft"><strong>你的回答</strong><p>${esc(draft)}</p></div>` : ''}
      <div class="answer-key">${issue('02', '对照核对')}<strong>${c.manual || demo ? '参考答案' : '复习稿要点 · 请对照原文'}</strong>
      <div class="prose">${RichText.render(c.answer)}${evidence(c)}</div></div>
      ${demo ? '' : `<div class="folio-notes"><label class="folio-field" for="cardNote">记下易错点 <small>存到本机</small></label>
      <textarea id="cardNote" rows="2" maxlength="2000" placeholder="哪一步还需要想一遍？随本次自评保存，也可以单独保存。">${esc(c.progress.note)}</textarea>
      ${action('save-note', '保存笔记', 'ghost')}<span id="noteState" role="status"></span></div>`}`;
    foot().innerHTML = marginNote('<kbd>1</kbd> 再练 <kbd>2</kbd> 记住') + action('again', '没记住，再练') + action('known', '记住了', 'solid');
    const key = $('.answer-key');
    key.tabIndex = -1;
    key.focus({preventScroll: true});
    key.scrollIntoView({block: 'nearest'});
  }

  function compose(edit = false) {
    startPage();
    $('#studyExport').hidden = true;
    setStage('compose');
    queueLine('课堂手记');
    area().innerHTML = `${issue('＋', '自拟题目')}<h3>${edit ? '编辑手写卡' : '写一张卡'}</h3>
      <p class="card-prompt">${edit ? '修改内容会将卡片重新排入今日待练，保留收藏与笔记。' : '把一个想真正弄懂的知识点，写成一道只问一件事的题。'}</p>
      <label class="folio-field" for="cardQuestion">题目 <small>180 字以内</small></label>
      <textarea rows="2" maxlength="180" id="cardQuestion" placeholder="例如：为什么最短帧长与传播时延有关？"></textarea>
      <label class="folio-field" for="cardAnswer">参考答案 <small>支持 Markdown 与公式</small></label>
      <textarea rows="6" maxlength="4000" id="cardAnswer" placeholder="写下自己的解释。"></textarea>`;
    if (edit) {
      $('#cardQuestion').value = current().question;
      $('#cardAnswer').value = current().answer;
    }
    foot().innerHTML = action('cancel', '取消') + action(edit ? 'update' : 'add', '保存并自测', 'solid');
    $('#cardQuestion').focus();
  }

  function dirty() {
    if ($('#cardQuestion')) {
      const original = $('[data-study="update"]') ? current() : null;
      return $('#cardQuestion').value !== (original?.question || '') || $('#cardAnswer').value !== (original?.answer || '');
    }
    const note = $('#cardNote');
    return note && note.value.trim() !== current().progress.note;
  }

  function canLeave() {
    return !saving && (!dirty() || confirm('修改尚未保存，确定放弃吗？'));
  }

  async function persist(method, fields) {
    const c = current(), create = method === 'POST';
    const id = create ? lessonId : c.lesson;
    saving = true;
    dialog().setAttribute('aria-busy','true');
    feedback('');
    const body = create ? fields : { ...fields, version: c.progress.version };
    const result = await api(`/api/lessons/${encodeURIComponent(id)}/review` +
      (create ? '' : '/' + encodeURIComponent(c.id)), {
      method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
    });
    saving = false;
    dialog().removeAttribute('aria-busy');
    if (!result.ok) { feedback(result.error || '保存失败，请重试'); return false; }
    updateCounts(id, result.counts);
    if (create) {
      const added = {
        id: result.id, question: fields.question, answer: fields.answer, lesson: id,
        name: $('#deckName').textContent, type: '手写卡', manual: true,
        progress: { ready: true, grade: '', starred: false, note: '', version: '' },
      };
      cards.unshift(added);
      filter = 'ready'; queue = [added]; cursor = 0;
    } else if (method === 'DELETE') {
      cards = cards.filter(item => item !== c);
      queue = queue.filter(item => item !== c);
    } else c.progress = result.progress;
    return true;
  }

  async function act(key) {
    if (saving) return;
    if (key === 'close') { if (canLeave()) dialog().close(); return; }
    if (key === 'cancel') { if (canLeave()) begin('ready'); return; }
    if (key === 'demo') { dialog().close(); await open('demo'); return; }
    if (key === 'all' || key === 'retry') return begin(key === 'retry' ? 'again' : 'all');
    if (key === 'write') { if (canLeave()) compose(); return; }
    if (key === 'edit') { if (current()?.manual && canLeave()) compose(true); return; }
    if (key === 'add' || key === 'update') {
      const question = $('#cardQuestion').value.trim(), answer = $('#cardAnswer').value.trim();
      if (!question || !answer) return feedback('请写下问题和参考答案。');
      if (key === 'update') {
        if (await persist('PATCH', {question, answer})) {
          Object.assign(current(), {question, answer});
          queue = [current()]; cursor = 0; filter = 'all';
          renderCard();
        }
      } else if (await persist('POST', {question, answer})) renderCard();
      return;
    }
    const c = current();
    if (!c) return;
    if (key === 'remove' && c.manual && confirm('删除这张手写卡及其笔记、进度？此操作无法撤销。')) {
      if (await persist('DELETE', {})) renderCard();
      return;
    }
    if (key === 'reveal') return reveal();
    if (key === 'clip' && c.clip) return Studio.play($('#cardClip'), c.lesson, c.clip);
    if (key === 'star') {
      const starred = !c.progress.starred;
      if (demo) c.progress.starred = starred;
      else if (!(await persist('PATCH', {starred}))) return;
      const star = $('.star-card');
      star.setAttribute('aria-pressed', String(starred));
      star.textContent = starred ? '★ 已收藏' : '☆ 收藏';
      renderFilters();
      return;
    }
    if (!revealed) return;
    const note = $('#cardNote')?.value.trim() || '';
    if (key === 'save-note') {
      if (await persist('PATCH',{note})) {
        $('#noteState').textContent = '笔记已保存';
        $('#cardNote').oninput = () => { $('#noteState').textContent = ''; };
      }
      return;
    }
    if (key !== 'again' && key !== 'known') return;
    if (demo) Object.assign(c.progress, {grade: key, ready: key === 'again'});
    else if (!(await persist('PATCH', {note, grade: key}))) return;
    cursor++;
    renderCard();
  }

  function bind() {
    $('#studyExport').onclick = exportSheet;
    $('#btnTryCards').onclick = () => open('demo');
    $('#btnDaily').onclick = $('#mobileStudy').onclick = () => { Studio.closeMenu(); open('all'); };
    for (const box of $$('.recall-strip')) {
      box.onclick = event => {
        const b = event.target.closest('[data-study]');
        if (b) open(state.view, b.dataset.study === 'write');
      };
    }
    $('#closeStudy').onclick = () => act('close');
    window.addEventListener('beforeunload', e => {
      if (!dialog().open || (!saving && !dirty())) return;
      e.preventDefault();
      e.returnValue = true;
    });
    dialog().oncancel = e => { if (!canLeave()) e.preventDefault(); };
    dialog().onclose = () => {
      if (dialog().open) return;
      ticket++;
      area().querySelectorAll('audio').forEach(a => a.pause());
      area().replaceChildren();
    };
    dialog().onclick = e => {
      const button = e.target.closest('button');
      if (!button || saving) return;
      const {filter: f, study, sourcePage} = button.dataset;
      if (f && canLeave()) begin(f);
      if (study) act(study);
      if (sourcePage != null) {
        const c = current(), page = c.pages[Number(sourcePage)];
        Studio.source(c.lesson, page.page, page.name + ' · 第 ' + (page.local ?? page.page) + ' 页');
      }
    };
    dialog().onkeydown = e => {
      if (e.isComposing || e.repeat || e.ctrlKey || e.altKey || e.metaKey ||
        e.target.closest('input, textarea, select, audio, button, a') || $('#cardQuestion')) return;
      if (e.code === 'Space' && !revealed && current()) {
        e.preventDefault(); act('reveal');
      } else if (revealed && ['1', '2'].includes(e.key)) {
        e.preventDefault(); act(e.key === '1' ? 'again' : 'known');
      }
    };
  }
  return {bind, refresh, open};
})();
