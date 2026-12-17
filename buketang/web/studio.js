/* 课堂工作台的视图、来源核对与逐字稿工具。 */
const Studio = (() => {
  let selected = 'materials', lastLesson = '', lastRevision = '', hadTranscript = false;
  let sourceUrl, sourceRequest, hits = [], position = 0, searchTimer;
  const mobile = matchMedia('(max-width: 760px)');
  const sections = {result: '#result', transcript: '#transcript', materials: '#materialsPanel'};

  function address(id) {
    try {
      const url = new URL(location.href);
      if (id) url.searchParams.set('lesson', id);
      else url.searchParams.delete('lesson');
      url.searchParams.delete('mode');
      history.replaceState(null, '', url);
    } catch (_) { /* local-only browser mode */ }
  }

  function remember(key, value) {
    try { localStorage.setItem('bt.' + key, value); } catch (_) { /* private window */ }
  }
  function read(key) {
    try { return localStorage.getItem('bt.' + key) || ''; } catch (_) { return ''; }
  }
  function collapsed() {
    try { const keys = JSON.parse(read('collapsed')); return new Set(Array.isArray(keys) ? keys : []); }
    catch (_) { return new Set(); }
  }
  function menu(show) {
    const open = show && mobile.matches;
    $('.app').classList.toggle('nav-open', open);
    $('#btnMenu').setAttribute('aria-expanded', String(open));
    $('#sideNav').inert = mobile.matches && !open;
    $('.main').inert = $('.mobile-bar').inert = open;
    if (open) $('#btnCloseNav').focus();
    else if (mobile.matches && $('#sideNav').contains(document.activeElement)) $('#btnMenu').focus();
  }
  function closeMenu() { menu(false); }

  function stopPlayback() {
    $$('audio').forEach(a => a.pause());
    $$('#transcriptBody .playing').forEach(el => el.classList.remove('playing'));
    $('#clipPlayer').replaceChildren();
    $('#clipPlayer').classList.add('hidden');
  }

  function play(slot, lesson, clip) {
    stopPlayback();
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    const label = document.createElement('span');
    label.textContent = (clip.estimated ? '估算位置 · ' : '') + (clip.name || '课堂录音') + ' · ' + fmtDur(clip.offset);
    const close = document.createElement('button');
    close.className = 'icon-btn'; close.textContent = '✕'; close.setAttribute('aria-label', '收起播放器');
    close.onclick = () => { audio.pause(); slot.replaceChildren(); slot.classList.add('hidden'); };
    slot.replaceChildren(label, audio, close);
    slot.classList.remove('hidden');
    audio.onerror = () => { label.textContent = '无法回放，请确认录音仍在且浏览器支持该格式。'; };
    audio.src = `/api/lessons/${encodeURIComponent(lesson)}/audios/${encodeURIComponent(clip.audio_id)}/file`;
    audio.currentTime = clip.offset;
    audio.play().catch(() => {
      if (!audio.error && audio.isConnected) label.textContent += ' · 点击播放继续';
    });
  }

  function closeSource() {
    sourceRequest?.abort();
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    sourceUrl = '';
    $('#sourceBody').replaceChildren();
  }
  async function source(lesson, page, label) {
    const modal = $('#sourceDialog'), body = $('#sourceBody');
    closeSource();
    $('#sourceTitle').textContent = label || '讲义原页 · P' + page;
    if (!modal.open) modal.showModal();
    const req = new AbortController();
    sourceRequest = req;
    body.textContent = '正在读取讲义…';
    try {
      const response = await fetch(`/api/lessons/${encodeURIComponent(lesson)}/source/${page}`, {signal: req.signal});
      if (response.ok && response.headers.get('Content-Type')?.startsWith('image/')) {
        const blob = await response.blob();
        if (req.signal.aborted) return;
        const image = new Image();
        image.alt = $('#sourceTitle').textContent;
        image.src = sourceUrl = URL.createObjectURL(blob);
        body.replaceChildren(image);
      } else {
        const data = await response.json();
        if (req.signal.aborted) return;
        body.textContent = data.ok ? data.text || '此页没有可提取的文字。' : data.error || '无法读取原页。';
      }
    } catch (_) {
      if (!req.signal.aborted) body.textContent = '无法读取原页，请检查文件与本地服务。';
    }
  }

  function reading(enable) {
    document.body.classList.toggle('reading', enable);
    $('#btnRead').textContent = enable ? '退出专注' : '专注阅读';
    $('#btnRead').setAttribute('aria-pressed', String(enable));
  }

  function chapterIndex() {
    const body = $('#resultBody');
    const index = $('#headingIndex');
    const headings = $$('h2,h3,h4', body);
    index.replaceChildren(new Option('章节导航', ''));
    headings.forEach((h, i) => {
      const label = h.textContent.replace(/[★☆]+/g, '').trim();
      index.add(new Option((h.tagName === 'H2' ? '' : '　') + label, String(i)));
    });
    index.disabled = !headings.length;
    index.onchange = () => {
      if (index.value === '') return;
      headings[Number(index.value)]?.scrollIntoView({block:'start'});
      index.value = '';
    };
    const historical = !!$('#revisionSelect').value;
    $('#revisionHint').classList.toggle('hidden', !historical);
    if (historical || state.lesson?.stale) {
      for (const a of $$('a[href*="/source/"]', body)) {
        a.replaceWith(document.createTextNode(a.textContent + '（旧稿页码）'));
      }
    }
  }

  function preflight(l) {
    const cfg = state.config || {}, asr = cfg.asr_info || {};
    const audio = !!l.audios.length, mat = !!l.materials.length;
    const parsing = l.materials.some(m => m.status === 'pending');
    const failed = l.materials.some(m => m.status === 'failed');
    const busy = RUNNING.includes(l.status);
    const noAudio = audio && !l.has_transcript && !asr.ready;
    const missingTool = audio && !l.has_transcript && state.health?.ffmpeg === false;
    let next;
    if (busy) next = '处理中，可以先查看已有内容';
    else if (!mat && !audio) next = '先导入讲义或录音，两者任选其一';
    else if (parsing) next = '正在读取讲义，解析完即可继续';
    else if (failed) next = '讲义解析失败，请重试、移除或替换文件';
    else if (missingTool) next = '缺少 FFmpeg 或 ffprobe，请安装后重启程序';
    else if (noAudio) next = '请先选择可用的语音识别引擎';
    else if (!cfg.llm_ready) next = audio ? '可以仅转录；生成指导需配置文本模型' : '生成指导需先配置文本模型';
    else if (audio && mat) next = '结合讲义和录音生成复习指导';
    else if (audio) next = '仅用录音生成，建议回听核对专业术语';
    else next = '仅用讲义生成，不推断老师口头强调的内容';
    $('#nextStep').textContent = next;
    const chars = l.transcript_chars + l.materials.reduce((n, m) => n + (m.chars || 0), 0);
    $('#inputScale').textContent = chars ? `现有文本约 ${chars.toLocaleString('zh-CN')} 字符，长材料分段处理。` : '';
    const route = [];
    if (audio) {
      const provider = PROVIDER_LABEL[asr.provider] || asr.provider || '当前引擎';
      const local = ['sensevoice', 'local'].includes(asr.provider);
      route.push(`转录：${provider}${local ? '，在本机识别' : '，需向服务商发送录音'}。`);
    }
    route.push(!cfg.llm_ready ? '生成指导会把材料文本交给你选择的模型。' :
      cfg.llm_is_local ? '分析：材料文本发送到本地模型端点。' : '分析：材料文本和启用的课程记忆会发送到所选模型服务，可能产生费用。');
    $('#dataRoute').textContent = route.join(' ');
    const blocked = busy || parsing || failed || (!audio && !mat) || missingTool;
    $('#btnRun').disabled = $('#btnStaleRun').disabled = blocked;
    $('#btnRun').title = blocked ? next : '';
    $('#btnRun span').textContent = busy ? '处理中…' : !cfg.llm_ready || noAudio ? '配置后分析' : l.guides.length ? '重新分析' : '生成复习指导';
    $('#btnTranscribe').disabled = busy || !audio || missingTool;
    $('#btnPreprocess').disabled = busy || !audio || !l.has_transcript;
    $('#btnExport').disabled = busy || !l.analysis;
    $('#btnFormulaEvidence').disabled = busy || !mat || parsing;
    $('#btnAddImage').disabled = busy || !l.points;
    $('#btnOrder').disabled = $('#laterMemory').disabled = busy;
    for (const drop of $$('.drop')) drop.setAttribute('aria-disabled', String(busy));
    $$('.fi-act.del, [data-retry]').forEach(b => { b.disabled = busy; });
  }

  function panel(key, expand = true) {
    if (key !== selected) {
      stopPlayback();
      if (selected === 'transcript') {
        state.transcriptRequest++;
        if (state.transcriptText == null) $('#transcriptBody').classList.add('hidden');
      }
      if (key !== 'result') reading(false);
    }
    selected = key;
    for (const [k, id] of Object.entries(sections)) $(id).hidden = key !== k;
    $$('.work-tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.panel === key)));
    if (key === 'transcript' && expand && ($('#transcriptBody').classList.contains('hidden') || state.transcriptText == null)) {
      loadTranscriptView(state.transcriptView || 'raw');
    }
  }

  function enter(l) {
    const changed = lastLesson !== l.id;
    const hasResult = l.guides.length > 0;
    if (changed) {
      reading(false);
      lastLesson = l.id;
      remember('lastLesson', l.id);
      $('#advancedTools').open = false;
      $('#imageCaption').value = $('#imageUrl').value = $('#formulaPages').value = '';
      $('#transcriptSearch').value = '';
      $('.main').scrollTop = 0;
      selected = hasResult ? 'result' : l.has_transcript ? 'transcript' : 'materials';
    } else if (hasResult && lastRevision !== l.current_revision) selected = 'result';
    else if (!hadTranscript && l.has_transcript && !hasResult) selected = 'transcript';
    if (selected === 'result' && !hasResult || selected === 'transcript' && !l.has_transcript) selected = 'materials';
    lastRevision = l.current_revision;
    hadTranscript = l.has_transcript;
    $('#tabGuide').disabled = !hasResult;
    $('#tabGuide').title = hasResult ? '' : '在课堂材料中生成指导';
    $('#tabTranscript').disabled = !l.has_transcript;
    $('#tabTranscript').title = l.has_transcript ? '' : '导入录音并转录后可查看';
    panel(selected, selected === 'transcript' && (changed || state.transcriptText == null));
    preflight(l);
    Study.refresh();
  }

  function reset() {
    lastLesson = '';
    reading(false);
    stopPlayback();
    state.transcriptRequest++;
    state.transcriptFor = '';
    state.transcriptView = 'raw';
    state.transcriptText = null;
    state.transcriptRows = [];
    $('#transcriptBody').classList.add('hidden');
    $('#transcriptBody').replaceChildren();
    $('#transcriptFind').classList.add('hidden');
    $('#btnTranscript').setAttribute('aria-expanded','false');
    hits = [];
    clearTimeout(searchTimer);
  }

  function jump(step, scroll = true) {
    hits[position]?.classList.remove('selected-hit');
    position = hits.length ? (position + step + hits.length) % hits.length : 0;
    const hit = hits[position];
    $('#matchCount').textContent = !$('#transcriptSearch').value.trim() ? '' : hit ? `${position + 1} / ${hits.length}` : '没有匹配';
    $('#prevMatch').disabled = $('#nextMatch').disabled = !hit;
    if (hit) {
      hit.classList.add('selected-hit');
      if (scroll) hit.scrollIntoView({block: 'center'});
    }
  }

  function find() {
    clearTimeout(searchTimer);
    hits = []; position = 0;
    const q = $('#transcriptSearch').value.trim();
    const pattern = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
    for (const el of $$('#transcriptBody .t-copy')) {
      const text = el.textContent;
      if (!pattern) {
        if (el.firstElementChild) el.textContent = text;
        continue;
      }
      let at = 0;
      const frag = document.createDocumentFragment();
      for (const match of text.matchAll(pattern)) {
        const mark = document.createElement('mark');
        mark.textContent = match[0];
        hits.push(mark);
        frag.append(text.slice(at, match.index), mark);
        at = match.index + match[0].length;
      }
      if (at) {
        frag.append(text.slice(at));
        el.replaceChildren(frag);
      } else if (el.firstElementChild) el.textContent = text;
    }
    jump(0, !!q);
  }

  function segment(l, item, view, i) {
    const file = l.audios.find(a => a.id === item.audio_id);
    const seek = file && Number.isFinite(item.local_start) && item.local_start >= 0 && item.local_start < file.duration;
    const time = fmtDur(item.start) + (item.estimated_time ? ' 估算' : '');
    const value = view === 'raw' ? item.text : (item.edited_text ?? item.text);
    const tag = seek ? `<button class="t-ts seek" data-seek="${i}" title="从这句回听 · ${esc(file.filename)}">▷ ${time}</button>` :
      `<span class="t-ts">${time}</span>`;
    return `<div class="t-line" data-segment="${esc(item.id)}">${tag}
      <span class="t-txt"><span class="t-copy">${esc(value)}</span><small class="t-reason">${esc(item.reason || '')}</small></span>
      <span class="segment-actions"><button class="btn btn-line btn-sm" data-segment-toggle="${esc(item.id)}" data-keep="${!item.keep}">${item.keep ? '从净化稿剔除' : '恢复'}</button>
      <button class="btn btn-line btn-sm" data-segment-edit="${esc(item.id)}">修订文字</button></span></div>`;
  }

  function bind() {
    mobile.addEventListener('change', closeMenu);
    $('#btnMenu').onclick = () => menu(true);
    $('#navCover').onclick = $('#btnCloseNav').onclick = closeMenu;
    closeMenu();
    $('#btnCourseLesson').onclick = () => openNewModal('lesson', state.course?.id || '');
    $('#btnRetryConnection').onclick = async () => {
      state.health = await api('/api/health');
      await loadConfig();
      await loadAll();
    };
    $('#btnPrepare').onclick = openDrawer;
    $('#btnRead').onclick = () => reading(!document.body.classList.contains('reading'));
    $('#btnPrint').onclick = () => window.print();
    $$('.work-tabs button').forEach(b => { b.onclick = () => panel(b.dataset.panel); });
    $('#transcriptSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(find, 160); };
    $('#transcriptSearch').onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) jump(e.shiftKey ? -1 : 1);
    };
    $('#prevMatch').onclick = () => jump(-1);
    $('#nextMatch').onclick = () => jump(1);
    $('#transcriptBody').addEventListener('click', e => {
      const seek = e.target.closest('[data-seek]');
      if (!seek) return;
      const row = state.transcriptRows[Number(seek.dataset.seek)];
      play($('#clipPlayer'), state.lesson.id, {
        audio_id: row.audio_id, offset: row.local_start, estimated: row.estimated_time,
        name: state.lesson.audios.find(a => a.id === row.audio_id)?.filename
      });
      $$('#transcriptBody .playing').forEach(el => el.classList.remove('playing'));
      seek.closest('.t-line').classList.add('playing');
    });
    $('#closeSource').onclick = () => $('#sourceDialog').close();
    $('#sourceDialog').onclose = closeSource;
    document.addEventListener('click', e => {
      const link = e.target.closest('#resultBody a');
      if (!link) return;
      const ref = link.getAttribute('href').match(/^\/api\/lessons\/([^/]+)\/source\/(\d+)$/);
      if (ref) { e.preventDefault(); source(decodeURIComponent(ref[1]), ref[2]); }
    });
    document.addEventListener('keydown', e => {
      if (e.isComposing || $('dialog[open]')) return;
      const overlay = $('.modal.open:not(#newModal)') || $('#newModal.open') || $('#drawer.open') || $('.nav-open #sideNav');
      if (e.key === 'Tab' && overlay) {
        const focusable = $$('button,input,select,textarea,a[href],[tabindex="0"]', overlay)
          .filter(el => !el.disabled && el.getClientRects().length);
        const first = focusable[0], last = focusable.at(-1);
        if (first && (!overlay.contains(e.target) || (e.shiftKey ? e.target === first : e.target === last))) {
          e.preventDefault(); (e.shiftKey ? last : first).focus();
        }
      }
      if (e.key === 'Escape') {
        if (overlay?.querySelector('[data-act="no"]')) {
          e.stopImmediatePropagation(); overlay.querySelector('[data-act="no"]').click();
        } else if ($('.nav-open') && !$('#search').value) closeMenu();
        else if (!overlay) reading(false);
      }
      if (['Enter',' '].includes(e.key) && e.target.matches('[role="button"]:not(button)')) {
        e.preventDefault(); e.target.click();
      }
    }, true);
  }
  return {bind, address, remember, read, collapsed, closeMenu, menu, preflight, enter, reset, panel,
    chapterIndex, stopPlayback, play, source, find, segment};
})();
