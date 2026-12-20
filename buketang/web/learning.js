/* Course connections, locally imported exams, and supplemental note figures. */
const CourseLearning = (() => {
  const make = (tag, label, className) => {
    const el = document.createElement(tag);
    if (label) el.textContent = label;
    if (className) el.className = className;
    return el;
  };
  const button = (label, fn, parent) => {
    const b = make('button', label, 'btn btn-line btn-sm');
    b.type = 'button';
    b.onclick = fn;
    parent.append(b);
    return b;
  };
  const hint = (msg, parent) => parent.append(make('p', msg, 'hint'));
  const panel = (parent, label, detail) => {
    const area = make('details', '', 'learning-panel');
    area.append(make('summary', label));
    const body = make('div', '', 'learning-body');
    if (detail) hint(detail, body);
    area.append(body);
    parent.append(area);
    return {area, body};
  };
  const cards = (parent, rows, showLesson) => {
    if (!rows.length) return hint('目前没有可核对的跨课堂关联。先为同一课程的两堂课生成复习指导。', parent);
    const list = make('div', '', 'learning-grid');
    for (const row of rows) {
      const cell = make('details', '', 'learning-entry');
      cell.append(make('summary', row.term + ' · ' + row.relation + ' · ' + row.lesson_count + ' 堂课'));
      for (const e of row.evidence) {
        const p = make('div', '', 'learning-evidence');
        p.append(make('strong', e.lesson_name));
        p.append(make('p', e.detail));
        addSources(p, e);
        if (showLesson || state.lesson?.id !== e.lesson_id) button('打开课堂', () => openLesson(e.lesson_id), p);
        cell.append(p);
      }
      list.append(cell);
    }
    parent.append(list);
  };
  const addSources = (p, e, lessonId = e.lesson_id) => {
    const actions = make('div', '', 'learning-controls');
    for (const source of e.pages || []) {
      const label = (source.name || '讲义') + ' · 第 ' + (source.local ?? source.page) + ' 页';
      button(label, () => Studio.source(lessonId, source.page, label), actions);
    }
    if (e.clip) {
      const slot = make('div');
      button('回听 ' + e.clip.timestamp + (e.clip.estimated ? '（估算）' : ''), () => Studio.play(slot, lessonId, e.clip), actions);
      p.append(actions, slot);
    } else if (actions.childElementCount) p.append(actions);
    else hint('出处：课堂指导；暂无可定位的原页或录音。', p);
  };
  const labelRef = e => (e.year ? e.year + ' · ' : '') + e.paper_title + ' · ' +
    (e.section ? e.section + ' · ' : '') + e.number + (e.page ? '（第 ' + e.page + ' 页）' : '');
  const evidence = (topic, parent, courseId) => {
    const detail = make('details', '', 'learning-entry');
    detail.append(make('summary', topic.term + ' · ' + topic.paper_count + ' 份卷 / ' + topic.question_count + ' 题'));
    for (const item of topic.evidence) {
      const block = make('div', '', 'learning-evidence');
      block.append(make('strong', labelRef(item)), make('p', item.excerpt));
      if (courseId) {
        const full = make('p');
        button('查看原题', async () => {
          const url = '/api/courses/' + encodeURIComponent(courseId) + '/papers/' +
            encodeURIComponent(item.paper_id) + '/questions/' + encodeURIComponent(item.question_id);
          const d = await api(url);
          full.textContent = d.ok ? d.question.text : d.error;
        }, block);
        block.append(full);
      }
      detail.append(block);
    }
    parent.append(detail);
    return detail;
  };
  const fail = (body, data) => hint(data.error || '暂时无法读取，请稍后重试。', body);
  const loadOnceOpen = (area, fn) => {
    let loaded = false;
    area.addEventListener('toggle', () => {
      if (area.open && !loaded) {
        loaded = true;
        Promise.resolve(fn()).catch(() => {
          loaded = false;
          area.append(make('p', '加载失败，请关闭再打开。', 'hint'));
        });
      }
    });
  };
  const bound = {course: '', lesson: ''};
  function course(c) {
    const host = document.getElementById('courseLearning');
    if (!host || bound.course === c.id && host.childElementCount) return;
    bound.course = c.id;
    host.replaceChildren();
    const link = panel(host, '跨课堂知识关联', '基于同名考点和文字提及，不把关联猜成先修关系。');
    const exam = panel(host, '往年真题与考点', '试卷只在本机分析。仅统计明确匹配的已知考点，不预测出题概率。');
    const path = '/api/courses/' + encodeURIComponent(c.id);
    let cached;
    const pull = (force) => force || !cached ? (cached = api(path + '/learning')) : cached;
    loadOnceOpen(link.area, async () => {
      const d = await pull();
      if (!link.body.isConnected) return;
      if (!d.ok) return fail(link.body, d);
      cards(link.body, d.connections, true);
    });
    const form = make('form', '', 'learning-inputs');
    const files = make('input');
    files.type = 'file'; files.accept = '.txt,.md,.markdown,.pdf,.docx'; files.required = true;
    files.setAttribute('aria-label', '选择一份往年真题');
    const year = make('input'); year.type = 'number'; year.min = 1900; year.max = 2100;
    year.placeholder = '年份（可选）'; year.setAttribute('aria-label', '真题年份');
    const title = make('input'); title.maxLength = 120; title.placeholder = '卷名（可选）';
    title.setAttribute('aria-label', '真题名称');
    const submit = make('button', '导入并分析', 'btn btn-solid btn-sm'); submit.type = 'submit';
    form.append(files, year, title, submit);
    const status = make('p', '', 'hint'); status.setAttribute('role', 'status');
    const report = make('div');
    exam.body.append(form, status, report);
    const draw = async (force) => {
      const d = await pull(force);
      if (!report.isConnected) return;
      report.replaceChildren();
      if (!d.ok) return fail(report, d);
      for (const p of d.papers) {
        const line = make('div', '', 'learning-controls');
        line.append(make('span', (p.year ? p.year + ' · ' : '') + p.title + ' · ' + p.question_count + ' 题'));
        const remove = button('移除', async () => {
          if (!await confirmDialog('移除这份试卷？', '不影响课堂资料和已加入自测的卡片。', '移除')) return;
          remove.disabled = true;
          const out = await api(path + '/papers/' + encodeURIComponent(p.id), {method:'DELETE'});
          status.textContent = out.ok ? '已移除试卷；已加入的自测卡仍保留。' : out.error;
          if (out.ok) await draw(true);
          else remove.disabled = false;
        }, line);
        report.append(line);
      }
      const x = d.report;
      if (!d.papers.length) return hint('支持 TXT、Markdown、文字 PDF、DOCX；扫描件需先做 OCR。', report);
      hint('已统计 ' + x.paper_count + ' 份 / ' + x.question_count + ' 题，' + x.matched_question_count +
        ' 题命中已知考点；未匹配的题不计入考点。点开可核对真题位置。', report);
      if (!x.topics.length) return hint('尚未匹配。先生成课堂指导，或核对试卷中的术语。', report);
      for (const topic of x.topics.slice(0, 24)) evidence(topic, report, c.id);
    };
    loadOnceOpen(exam.area, () => draw());
    form.onsubmit = async e => {
      e.preventDefault();
      if (!files.files[0]) return;
      const data = new FormData();
      data.append('file', files.files[0]); if (year.value) data.append('year',year.value);
      if (title.value.trim()) data.append('title',title.value.trim());
      status.textContent = '正在本机提取与分析…'; submit.disabled = true;
      const d = await api(path + '/papers', {method:'POST',body:data});
      if (!form.isConnected) return;
      submit.disabled = false;
      status.textContent = d.ok ? '已导入 ' + d.title + '（' + d.count + ' 题）' : d.error;
      if (d.ok) { form.reset(); await draw(true); }
    };
  }
  function lesson(l) {
    const host = document.getElementById('lessonLearning');
    if (!host) return;
    const version = l.id + ':' + l.current_revision + ':' + l.stale;
    if (bound.lesson === version && host.childElementCount) return;
    bound.lesson = version;
    host.replaceChildren();
    const link = panel(host, '关联课堂与真题补注', '自动补注独立于原指导，不会重写原文或覆盖既有卡片。');
    const visual = panel(host, '图解与外部配图', '图解单独保存。外部资源需明确加载；流程图可离线查看。');
    const path = '/api/lessons/' + encodeURIComponent(l.id) + '/learning';
    let cached;
    const get = () => cached || (cached = api(path));
    loadOnceOpen(link.area, async () => {
      const d = await get();
      if (!link.body.isConnected) return;
      if (!d.ok) return fail(link.body, d);
      cards(link.body, d.connections, false);
      link.body.append(make('h4', '真题考点补注'));
      if (!d.topics.length) hint(d.paper_count ? '本课堂暂无真题文字命中。' : '可以先到课程页导入往年真题。', link.body);
      for (const topic of d.topics) {
        const item = evidence(topic, link.body, l.course_id);
        const note = make('div', '', 'learning-evidence');
        note.append(make('strong', '本课复习要点'), make('p', topic.answer));
        addSources(note, topic, l.id);
        const save = button('加入自测卡', async () => {
          save.disabled = true;
          const out = await api(path + '/card', {method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({term:topic.term})});
          if (!save.isConnected) return;
          if (out.ok) {
            save.textContent = out.existing ? '已经加入自测' : '已加入自测';
            if (state.lesson?.id === l.id) { state.lesson.reviews = out.counts; Study.refresh(); }
          } else { toast(out.error, 'err'); save.disabled = false; }
        }, note);
        item.append(note);
      }
    });
    loadOnceOpen(visual.area, async () => {
      const d = await get();
      if (!visual.body.isConnected) return;
      if (!d.ok) return fail(visual.body, d);
      let version = d.visual_version;
      const slot = make('div');
      visual.body.append(slot);
      LearningVisuals.mount(slot, {items:d.visuals, onChange: async items => {
        const out = await api(path + '/visuals', {method:'PUT', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({version,items})});
        if (!out.ok) throw new Error(out.error || '图解未保存，请重试。');
        version = out.version;
      }});
    });
  }
  return {course, lesson, reset: type => { bound[type] = ''; }};
})();
