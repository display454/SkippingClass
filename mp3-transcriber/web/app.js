/* 语音转录工坊 —— 前端交互 */

const state = {
  config: null,
  catalog: [],
  provider: 'volc',
  jobs: [],
  cards: new Map(),
  previewTab: 'rendered',
  previewContent: '',
  previewData: null,
  previewRequest: null,
  matchIndex: -1,
  playerAvailable: false,
  currentCue: null,
  activeLayer: null,
  opener: null,
  uploading: false,
  connecting: false,
  ffmpeg: null,
  polling: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ---------------- 工具 ---------------- */

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let toastTimer = null;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('err', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3400);
}

const FMT_LABEL = { md: 'Markdown', docx: 'Word', txt: '文本' };

const DL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0 4-4m-4 4-4-4"/><path d="M5 19h14"/></svg>';

/* 复制到剪贴板：把转录稿直接粘进笔记/文档，比下载再打开快 */
function copyText(text) {
  const fallback = () => {
    const opener = document.activeElement;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (opener?.isConnected) opener.focus();
    return ok;
  };

  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true).catch(fallback);
  }
  return Promise.resolve(fallback());
}

/* ---------------- 引擎 ---------------- */

async function loadCatalog() {
  const r = await fetch('/api/providers');
  state.catalog = await r.json();
  return state.catalog;
}

function renderEngines(readyMap) {
  const box = $('#engineList');
  box.innerHTML = state.catalog.map(p => {
    const ready = readyMap ? !!readyMap[p.id] : true;
    return `
      <button type="button" class="engine-card ${p.id === state.provider ? 'active' : ''}" data-id="${p.id}"
              aria-pressed="${p.id === state.provider}">
        <div class="ec-top">
          <span class="ec-name">${esc(p.name)}</span>
          <i class="ec-dot ${ready ? 'ok' : ''}"></i>
        </div>
        <p class="ec-sum">${esc(p.summary)}</p>
        <div class="ec-tags">
          <span>${p.supports_timestamps ? '带时间戳' : '无时间戳'}</span>
          <span>单段 ≤ ${p.max_segment_minutes} 分</span>
        </div>
      </button>`;
  }).join('');

  $$('.engine-card', box).forEach(card => {
    card.onclick = () => {
      state.provider = card.dataset.id;
      $$('.engine-card', box).forEach(c => {
        c.classList.toggle('active', c === card);
        c.setAttribute('aria-pressed', String(c === card));
      });
      applyEnginePanels();
    };
  });
}

function applyEnginePanels() {
  $$('.engine-config').forEach(block => {
    block.classList.toggle('hidden', block.dataset.engine !== state.provider);
  });
  const spec = state.catalog.find(p => p.id === state.provider);
  const active = state.config?.provider || state.provider;
  $('#dzEngine').textContent = state.catalog.find(p => p.id === active)?.name || active;

  if (spec) {
    const userSeg = Number($('#segmentMinutes').value);
    const real = Math.min(userSeg, spec.max_segment_minutes);
    $('#segmentValue').textContent = real < userSeg
      ? `${real} 分钟（受引擎限制）` : `${userSeg} 分钟`;
  }
}

/* ---------------- 健康与配置 ---------------- */

async function loadHealth() {
  try {
    const r = await fetch('/api/health');
    const d = await r.json();
    state.ffmpeg = d.ffmpeg;
    const chip = $('#chipEngine');
    if (d.ffmpeg) {
      chip.textContent = 'FFmpeg 就绪';
      chip.className = 'chip ok';
    } else {
      chip.textContent = '缺少 FFmpeg';
      chip.className = 'chip err';
      chip.title = d.warning || '';
    }
  } catch (e) {
    $('#chipEngine').textContent = '服务未连接';
    $('#chipEngine').className = 'chip err';
  }
}

async function loadConfig() {
  const r = await fetch('/api/config');
  const cfg = await r.json();
  state.config = cfg;
  state.provider = cfg.provider || 'volc';
  applyConfigToForm(cfg);
  updateStatusChips(cfg);
  return cfg;
}

function updateStatusChips(cfg) {
  const chipKey = $('#chipKey');
  if (cfg.mock) {
    chipKey.textContent = '演示模式';
    chipKey.className = 'chip warn';
  } else if (cfg.ready) {
    chipKey.textContent = '引擎就绪';
    chipKey.className = 'chip ok';
  } else {
    chipKey.textContent = '引擎未就绪';
    chipKey.className = 'chip err';
  }

  const local = ['sensevoice', 'local'].includes(cfg.provider);
  $('#pipelineNotice').textContent = cfg.mock ? ' · 演示模式不会识别真实内容'
    : local ? ' · 配置完成后在本机识别' : ' · 使用配置的识别服务，录音将发送给该服务';
  $('#setupNote').classList.toggle('hidden', !!cfg.ready || !!cfg.mock);
  $('#setupNote span').textContent = local ? '当前本地引擎尚未就绪，请检查模型和依赖。'
    : '当前识别引擎尚未就绪，请先配置服务或开启演示模式。';
}

function applyConfigToForm(cfg) {
  const P = cfg.providers || {};

  // 火山
  const v = P.volc || {};
  setSegValue('#authMode', v.auth_mode || 'api_key');
  setSegValue('#volcMode', v.mode || 'standard');
  toggleAuthFields(v.auth_mode || 'api_key');
  updateModeTip((v.mode || 'standard') === 'flash');
  $('#modelVersion').value = (v.resource_id || '').includes('seedasr') ? '20' : '10';
  $('#volcApiKey').value = '';
  $('#volcApiKey').placeholder = v.has_api_key ? '已配置（留空不修改）' : '粘贴控制台的 API Key';
  $('#volcAppId').value = '';
  $('#volcAppId').placeholder = v.has_app_id ? '已配置（留空不修改）' : '例如 1234567890';
  $('#volcAccessKey').value = '';
  $('#volcAccessKey').placeholder = v.has_access_key ? '已配置（留空不修改）' : '旧版控制台的 Access Token';
  $('#enableItn').checked = !!v.enable_itn;
  $('#enablePunc').checked = !!v.enable_punc;
  $('#enableDdc').checked = !!v.enable_ddc;
  $('#enableSpeaker').checked = !!v.enable_speaker_info;

  // OpenAI 兼容
  const o = P.openai || {};
  $('#oaiApiKey').value = '';
  $('#oaiApiKey').placeholder = o.has_api_key ? '已配置（留空不修改）' : 'sk-...';
  $('#oaiBaseUrl').value = o.base_url || 'https://api.openai.com/v1';
  $('#oaiModel').value = o.model || 'whisper-1';
  $('#oaiPrompt').value = o.prompt || '';

  // 百炼
  const d = P.dashscope || {};
  $('#dsApiKey').value = '';
  $('#dsApiKey').placeholder = d.has_api_key ? '已配置（留空不修改）' : 'sk-...';
  $('#dsBaseUrl').value = d.base_url || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  $('#dsModel').value = d.model || 'qwen3-asr-flash';

  // 本地
  const l = P.local || {};
  $('#localModel').value = l.model || 'small';
  $('#localDevice').value = l.device || 'cpu';
  $('#localVad').checked = l.vad !== false;

  // 本地 SenseVoice
  const sv = P.sensevoice || {};
  $('#svThreads').value = sv.threads || 0;
  $('#svItn').checked = sv.enable_itn !== false;
  refreshSenseVoice(cfg.ready_map && cfg.ready_map.sensevoice);

  // 通用
  $('#language').value = cfg.language || '';
  $('#segmentMinutes').value = cfg.segment_minutes || 20;
  $('#includeTimeline').checked = !!cfg.include_timeline;
  $('#mockMode').checked = !!cfg.mock;
  const outs = cfg.outputs || ['md', 'docx'];
  $('#outMd').checked = outs.includes('md');
  $('#outDocx').checked = outs.includes('docx');
  $('#outTxt').checked = outs.includes('txt');

  renderEngines(cfg.ready_map);
  applyEnginePanels();
}

function setSegValue(sel, value) {
  $$(`${sel} button`).forEach(b => b.classList.toggle('active', b.dataset.value === value));
}
function segValue(sel) {
  const b = $(`${sel} button.active`);
  return b ? b.dataset.value : null;
}
function toggleAuthFields(mode) {
  const apiKey = mode === 'api_key';
  $('#fieldApiKey').classList.toggle('hidden', !apiKey);
  $('#fieldLegacy').classList.toggle('hidden', apiKey);
}
function updateModeTip(isFlash) {
  $('#modeTip').textContent = isFlash
    ? '极速版一次请求直接返回，单段不超过 2 小时 / 100MB，适合快速出结果。'
    : '标准版支持 5 小时长音频，异步提交后轮询结果，稳定但稍慢。';
}
function computeResource(mode, ver) {
  if (mode === 'flash') return ver === '20' ? 'volc.seedasr.auc_turbo' : 'volc.bigasr.auc_turbo';
  return ver === '20' ? 'volc.seedasr.auc' : 'volc.bigasr.auc';
}

async function saveConfig() {
  const outputs = [];
  if ($('#outMd').checked) outputs.push('md');
  if ($('#outDocx').checked) outputs.push('docx');
  if ($('#outTxt').checked) outputs.push('txt');
  if (!outputs.length) { toast('至少要选择一种导出格式', true); return; }

  const volc = {
    auth_mode: segValue('#authMode'),
    mode: segValue('#volcMode'),
    resource_id: computeResource(segValue('#volcMode'), $('#modelVersion').value),
    enable_itn: $('#enableItn').checked,
    enable_punc: $('#enablePunc').checked,
    enable_ddc: $('#enableDdc').checked,
    enable_speaker_info: $('#enableSpeaker').checked,
    app_id: $('#volcAppId').value.trim(),
  };
  if ($('#volcApiKey').value.trim()) volc.api_key = $('#volcApiKey').value.trim();
  if ($('#volcAccessKey').value.trim()) volc.access_key = $('#volcAccessKey').value.trim();

  const openai = {
    base_url: $('#oaiBaseUrl').value.trim(),
    model: $('#oaiModel').value.trim() || 'whisper-1',
    prompt: $('#oaiPrompt').value.trim(),
  };
  if ($('#oaiApiKey').value.trim()) openai.api_key = $('#oaiApiKey').value.trim();

  const dashscope = {
    base_url: $('#dsBaseUrl').value.trim(),
    model: $('#dsModel').value.trim() || 'qwen3-asr-flash',
  };
  if ($('#dsApiKey').value.trim()) dashscope.api_key = $('#dsApiKey').value.trim();

  const local = {
    model: $('#localModel').value,
    device: $('#localDevice').value,
    vad: $('#localVad').checked,
  };

  const sensevoice = {
    threads: Number($('#svThreads').value) || 0,
    enable_itn: $('#svItn').checked,
  };

  const payload = {
    provider: state.provider,
    language: $('#language').value,
    segment_minutes: Number($('#segmentMinutes').value),
    include_timeline: $('#includeTimeline').checked,
    outputs: outputs,
    mock: $('#mockMode').checked,
    providers: { volc, openai, dashscope, local, sensevoice },
  };

  const button = $('#btnSave');
  button.disabled = true;
  try {
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) { toast(d.error || '保存失败', true); return; }
    state.config = d.config;
    state.provider = d.config.provider;
    applyConfigToForm(d.config);
    updateStatusChips(d.config);
    toast('设置已保存');
    closeDrawer();
  } catch {
    toast('无法连接本地服务，设置未保存', true);
  } finally {
    button.disabled = false;
  }
}

/* ---------------- 上传 ---------------- */

function uploadFeedback(summary, rejected = [], isError = false) {
  const box = $('#uploadFeedback');
  box.textContent = summary;
  box.classList.toggle('is-error', isError);
  if (rejected.length) {
    const list = document.createElement('ul');
    for (const item of rejected) {
      const line = document.createElement('li');
      line.textContent = `${item.name || '未命名文件'}：${item.reason}`;
      list.append(line);
    }
    box.append(list);
  }
  box.classList.remove('hidden');
}

async function uploadFiles(files) {
  if (!files || !files.length) return;
  if (state.uploading) { toast('上一批文件正在导入，请稍候'); return; }
  if (state.ffmpeg === false) {
    uploadFeedback('未检测到 FFmpeg，安装后重启应用再导入。', [], true);
    return;
  }
  if (state.config && !state.config.ready && !state.config.mock) {
    uploadFeedback('请先在设置里配置识别引擎，或启用演示模式。文件尚未导入。', [], true);
    return;
  }

  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  state.uploading = true;
  const button = $('#btnPickFile');
  button.disabled = true;
  const bar = $('#dzProgress');
  const setProgress = percent => { bar.firstElementChild.style.width = `${percent}%`; };
  uploadFeedback(`正在导入 ${files.length} 个文件…`);
  bar.classList.add('show');
  setProgress(0);

  try {
    // 上传进度需要 XHR，shared/security.js 只拦截 fetch，故在这里显式加令牌。
    const tokenResponse = await fetch('/api/security', { cache: 'no-store' });
    if (!tokenResponse.ok) throw new Error('无法建立本机会话，请刷新重试。');
    const {token} = await tokenResponse.json();
    if (!token) throw new Error('本机会话已失效，请刷新重试。');
    const result = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload');
      xhr.setRequestHeader('X-CSRF-Token', token);
      xhr.responseType = 'json';
      xhr.upload.onprogress = e => {
        if (e.lengthComputable) setProgress(Math.round(e.loaded / e.total * 100));
      };
      xhr.onload = () => resolve({ status: xhr.status, data: xhr.response || {} });
      xhr.onerror = () => reject(new Error('导入失败，请检查本地服务是否仍在运行。'));
      xhr.send(fd);
    });
    const d = result.data;
    if (result.status >= 400 || !d.ok) {
      throw new Error(d.error || `导入失败（${result.status}）`);
    }
    const rejected = d.rejected || [];
    const accepted = d.accepted?.length || 0;
    uploadFeedback(accepted ? `已加入队列：${accepted} 个文件${rejected.length ? `；${rejected.length} 个未导入。` : '。'}`
                            : '没有文件加入队列。', rejected, !accepted);
    if (accepted) refreshJobs();
  } catch (e) {
    uploadFeedback(e.message || '导入失败。', [], true);
  } finally {
    bar.classList.remove('show');
    setProgress(0);
    button.disabled = false;
    state.uploading = false;
  }
}

/* ---------------- 任务列表 ---------------- */

function setJobConnection(message) {
  $('#jobStatus').textContent = message;
  $('#jobStatus').classList.toggle('hidden', !message);
}

async function refreshJobs() {
  if (state.connecting) return;
  state.connecting = true;
  try {
    const r = await fetch('/api/jobs');
    if (!r.ok) throw new Error();
    const jobs = await r.json();
    if (!Array.isArray(jobs)) throw new Error();
    state.jobs = jobs;
    renderJobs();
    setJobConnection('');
  } catch {
    setJobConnection('本地服务暂时未连接。已有记录可能还未更新，连接恢复后会自动刷新。');
  } finally {
    state.connecting = false;
  }
}

const terminalStatuses = new Set(['done', 'failed', 'canceled']);
function renderJobs() {
  const container = $('#jobs');
  const word = $('#taskSearch').value.trim().toLocaleLowerCase();
  const filter = $('#taskFilter').value;
  const matches = new Set();
  const seen = new Set();
  for (const job of state.jobs) {
    seen.add(job.id);
    const visible = (!word || job.filename.toLocaleLowerCase().includes(word))
      && (filter === 'all' || (filter === 'working' && !terminalStatuses.has(job.status))
          || (filter === 'exception' && ['failed', 'canceled'].includes(job.status)) || filter === job.status);
    if (visible) matches.add(job.id);
    let el = state.cards.get(job.id);
    if (!el) {
      el = buildCard();
      state.cards.set(job.id, el);
    }
    // Preserve focused buttons on polling; insert only cards whose order changed.
    if (container.children[seen.size - 1] !== el) container.insertBefore(el, container.children[seen.size - 1] || null);
    el.classList.toggle('hidden', !visible);
    updateCard(el, job);
  }
  for (const [id, el] of state.cards) {
    if (!seen.has(id)) { el.remove(); state.cards.delete(id); }
  }

  const narrowed = !!word || filter !== 'all';
  $('#taskCount').setAttribute('aria-label', narrowed ? '筛选后的任务数' : '任务总数');
  $('#taskCount').textContent = narrowed ? `${matches.size} / ${state.jobs.length}` : state.jobs.length;
  $('#emptyState').classList.toggle('show', !matches.size);
  $('#emptyMessage').textContent = narrowed ? '没有找到匹配的录音。'
    : '还没有录音，导入后可以在这里查找和复听。';
  $('#btnResetFilters').classList.toggle('hidden', !narrowed || !!matches.size);
  $('#btnDownloadAll').disabled = !state.jobs.some(j => j.status === 'done' && j.outputs.length);
  $('#btnClearDone').disabled = !state.jobs.some(j => terminalStatuses.has(j.status));
}

function buildCard() {
  const el = document.createElement('article');
  el.className = 'job';
  el.innerHTML = `
    <div class="job-icon" aria-hidden="true"><span class="ext"></span></div>
    <div class="job-main">
      <h3 class="job-title"><span class="job-name"></span></h3>
      <div class="job-meta"></div>
      <div class="bar"><i></i></div>
      <div class="job-status">
        <span class="badge"></span>
        <span class="stage"></span>
      </div>
      <div class="job-error hidden"></div>
    </div>
    <div class="job-actions"></div>
  `;
  return el;
}

function updateCard(el, job) {
  $('.job-name', el).textContent = job.filename;
  $('.job-name', el).title = job.filename;
  $('.ext', el).textContent = (job.filename.split('.').pop() || '?').slice(0, 4);

  const metaParts = [];
  if (job.size > 0) metaParts.push(job.size_text);
  if (job.duration > 0) metaParts.push(job.duration_text);
  if (job.segments_total > 0) metaParts.push(`${job.segments_done}/${job.segments_total} 段`);
  if (job.engine) metaParts.push(job.engine);
  if (job.demo) metaParts.push('演示文字');
  if (job.estimated_time) metaParts.push('时间轴估算');
  if (job.created > 0) metaParts.push(new Date(job.created * 1000).toLocaleDateString('zh-CN'));
  $('.job-meta', el).innerHTML = metaParts.map(esc).join('<span class="dot"></span>');

  const bar = $('.bar', el);
  $('.bar > i', el).style.width = `${Math.max(2, Math.min(100, job.progress || 0))}%`;
  bar.className = 'bar';
  if (job.status === 'done') bar.classList.add('done');
  else if (job.status === 'failed') bar.classList.add('failed');
  else bar.classList.add('striped');

  const badge = $('.badge', el);
  badge.textContent = job.cancel_requested ? '正在取消' : job.status_label;
  badge.className = 'badge';
  if (job.status === 'done') badge.classList.add('done');
  else if (job.status === 'failed') badge.classList.add('failed');
  else if (job.status === 'canceled') badge.classList.add('canceled');
  else badge.classList.add('working');

  $('.stage', el).textContent = (job.status === 'done' || job.status === 'canceled')
    ? (job.elapsed ? `用时 ${job.elapsed.toFixed(0)} 秒` : '')
    : (job.stage || '');

  const icon = $('.job-icon', el);
  icon.className = 'job-icon';
  if (job.status === 'done') icon.classList.add('done');
  if (job.status === 'failed') icon.classList.add('failed');

  const errEl = $('.job-error', el);
  if (job.error) {
    errEl.textContent = job.error;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }

  renderActions(el, job);
}

function renderActions(el, job) {
  const box = $('.job-actions', el);
  const sig = `${job.status}|${(job.outputs || []).join(',')}`;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = '';

  const mkBtn = (label, onClick, icon) => {
    const b = document.createElement('button');
    b.className = 'dl';
    b.innerHTML = `${icon || ''}<span>${label}</span>`;
    b.onclick = onClick;
    return b;
  };

  if (job.status === 'done') {
    const view = mkBtn('预览', () => openPreview(job));
    view.classList.add('dl-primary');
    view.setAttribute('aria-label', `预览 ${job.filename}`);
    box.append(view);
    (job.outputs || []).forEach(fmt => {
      box.appendChild(mkBtn(FMT_LABEL[fmt] || fmt, () => {
        window.location.href = `/api/download/${job.id}/${fmt}`;
      }, DL_ICON));
    });
    box.appendChild(mkBtn('压缩包', () => {
      window.location.href = `/api/download/${job.id}/zip`;
    }));
    const del = document.createElement('button');
    del.className = 'icon-btn';
    del.textContent = '✕';
    del.title = '删除任务';
    del.setAttribute('aria-label', `删除 ${job.filename}`);
    del.onclick = () => deleteJob(job.id);
    box.appendChild(del);
    return;
  }

  if (job.status === 'failed' || job.status === 'canceled') {
    box.appendChild(mkBtn('重试', () => retryJob(job.id)));
    const del = document.createElement('button');
    del.className = 'icon-btn';
    del.textContent = '✕';
    del.onclick = () => deleteJob(job.id);
    box.appendChild(del);
    return;
  }

  const stop = mkBtn(job.cancel_requested ? '正在取消' : '取消', () => cancelJob(job.id));
  stop.disabled = !!job.cancel_requested;
  box.append(stop);
}

async function jobAction(id, action, method) {
  try {
    const r = await fetch(`/api/jobs/${encodeURIComponent(id)}${action ? `/${action}` : ''}`, { method });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      toast(d.error || '操作失败，请重试', true);
      return false;
    }
    return true;
  } catch {
    toast('本地服务暂时无法连接，操作未完成', true);
    return false;
  }
}

async function cancelJob(id) {
  if (await jobAction(id, 'cancel', 'POST')) refreshJobs();
}
async function retryJob(id) {
  if (await jobAction(id, 'retry', 'POST')) refreshJobs();
}
async function deleteJob(id) {
  const job = state.jobs.find(j => j.id === id);
  const ok = await confirmDialog(
    '删除任务',
    `「${job ? job.filename : '这个任务'}」的本地录音副本、转录稿和工坊内的导出文件会一并删除，无法恢复。已下载到其他位置的文件不会受影响。`,
    '删除'
  );
  if (ok && await jobAction(id, '', 'DELETE')) {
    toast('任务已删除');
    refreshJobs();
  }
}

/* 轻量确认框：和「手动复制」用同一套弹层骨架，不额外引入组件库 */
function confirmDialog(title, text, okLabel) {
  return new Promise(resolve => {
    const wrap = document.createElement('dialog');
    const opener = document.activeElement;
    wrap.className = 'modal open confirm-dialog';
    wrap.setAttribute('aria-label', title);
    wrap.innerHTML = `
      <div class="modal-card slim">
        <div class="modal-head"><h2>${esc(title)}</h2></div>
        <div class="modal-body"><p class="tip" style="margin:0">${esc(text)}</p></div>
        <div class="modal-foot">
          <button class="btn btn-line" data-act="no">取消</button>
          <button class="btn btn-solid" data-act="yes">${esc(okLabel || '确定')}</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);

    const done = v => {
      wrap.close();
      wrap.remove();
      if (opener?.isConnected) opener.focus();
      resolve(v);
    };
    wrap.querySelector('[data-act="yes"]').onclick = () => done(true);
    wrap.querySelector('[data-act="no"]').onclick = () => done(false);
    wrap.onclick = e => { if (e.target === wrap) done(false); };
    wrap.oncancel = e => { e.preventDefault(); done(false); };
    wrap.showModal();
    wrap.querySelector('[data-act="no"]').focus();
  });
}

/* ---------------- 预览 ---------------- */

function selectPreviewTab(tab) {
  state.previewTab = tab;
  $$('#modalTabs button').forEach(b => {
    const selected = b.dataset.tab === tab;
    b.classList.toggle('active', selected);
    b.setAttribute('aria-pressed', String(selected));
  });
}

function clearPreview() {
  state.previewRequest?.abort();
  state.previewRequest = null;
  state.previewContent = '';
  state.previewData = null;
  state.playerAvailable = false;
  state.playerError = '';
  state.currentCue = null;
  $('#btnCopyMd').disabled = true;
  $('#previewControls').classList.add('hidden');
  $('#previewSearch').value = '';
  $('#previewContext').textContent = '';
  const player = $('#previewAudio');
  if (player.hasAttribute('src')) {
    rememberPosition();
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  player.dataset.jobId = '';
}

async function openPreview(job) {
  clearPreview();
  const controller = new AbortController();
  state.previewRequest = controller;
  selectPreviewTab('rendered');
  $('#modalTitle').textContent = job.filename.replace(/\.[^.]+$/, '');
  $('#modalMeta').textContent = [job.duration > 0 ? job.duration_text : '', job.engine || '']
    .filter(Boolean).join(' · ');
  $('#modalBody').innerHTML = '<p class="empty-tip sm">加载中…</p>';
  $$('#modalTabs button').forEach(b => { b.disabled = true; });
  showLayer($('#modal'), $('#btnCloseModal'));
  try {
    const r = await fetch('/api/jobs/' + encodeURIComponent(job.id) + '/preview', { signal: controller.signal });
    const d = await r.json();
    if (controller.signal.aborted) return;
    if (!r.ok || !d.ok) throw new Error(d.error || '无法读取结果');
    state.previewData = d;
    state.previewContent = d.content || (d.paragraphs || []).join('\n\n');
    state.playerAvailable = d.playable;
    $('#btnCopyMd').disabled = !state.previewContent;
    $('#previewControls').classList.remove('hidden');
    $('#previewPlayer').classList.toggle('hidden', !d.playable);
    $('#modalTabs [data-tab="rendered"]').disabled = false;
    $('#modalTabs [data-tab="timeline"]').disabled = !d.segments?.length;
    $('#modalTabs [data-tab="raw"]').disabled = !state.previewContent;
    if (d.playable) {
      const player = $('#previewAudio');
      player.dataset.jobId = job.id;
      player.src = '/api/jobs/' + encodeURIComponent(job.id) + '/audio';
      player.playbackRate = Number($('#previewRate').value);
    }
    updatePreviewContext();
    paintPreview();
  } catch (e) {
    if (!controller.signal.aborted) {
      $('#modalBody').innerHTML = '<p class="empty-tip sm" style="color:var(--err)"></p>';
      $('#modalBody p').textContent = e.message || '无法读取结果，请关闭后重试。';
    }
  }
}

function updatePreviewContext(failure = '') {
  const d = state.previewData;
  if (!d) return;
  const notes = [];
  if (d.demo && state.previewTab !== 'rendered') notes.push('演示模式：文字不是对这段录音的真实识别。');
  if (failure) notes.push(failure);
  else if (!d.playable) notes.push('这条记录没有可在网页播放的原录音。');
  if (d.estimated_time) notes.push('当前引擎的分句时间为估算值，可用于大致定位。');
  else if (state.playerAvailable && d.segments?.length) notes.push('在时间轴点击时间戳，可回听对应录音。');
  if (!d.segments?.length) notes.push('这条记录没有分句时间轴。');
  $('#previewContext').textContent = notes.join(' ');
}

function highlightText(text, word) {
  const fragment = document.createDocumentFragment();
  const value = String(text || '');
  if (!word) {
    fragment.append(value);
    return fragment;
  }
  const escaped = word.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\\x24&');
  let cursor = 0;
  for (const match of value.matchAll(new RegExp(escaped, 'giu'))) {
    fragment.append(value.slice(cursor, match.index));
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    fragment.append(mark);
    cursor = match.index + match[0].length;
  }
  fragment.append(value.slice(cursor));
  return fragment;
}

function paintPreview(jump = false) {
  const data = state.previewData;
  if (!data) return;
  const body = $('#modalBody');
  const word = $('#previewSearch').value.trim();
  body.replaceChildren();

  if (state.previewTab === 'raw') {
    const pre = document.createElement('pre');
    pre.append(highlightText(state.previewContent, word));
    body.append(pre);
  } else if (state.previewTab === 'timeline' && data.segments?.length) {
    const timeline = document.createElement('ol');
    timeline.className = 'transcript-timeline';
    data.segments.forEach((segment, index) => {
      const row = document.createElement('li');
      row.dataset.cue = index;
      const stamp = document.createElement(state.playerAvailable ? 'button' : 'span');
      stamp.className = 'cue-time';
      stamp.textContent = segment.stamp;
      if (state.playerAvailable) {
        stamp.type = 'button';
        stamp.setAttribute('aria-label', '从 ' + segment.stamp + ' 开始播放');
        stamp.onclick = () => seekTo(segment.start);
      }
      const content = document.createElement('p');
      if (segment.speaker) {
        const speaker = document.createElement('small');
        speaker.textContent = '说话人 ' + segment.speaker;
        content.append(speaker);
      }
      content.append(highlightText(segment.text, word));
      row.append(stamp, content);
      timeline.append(row);
    });
    body.append(timeline);
    state.currentCue = null;
    paintCurrentCue();
  } else {
    const article = document.createElement('div');
    article.className = 'md';
    if (data.note) {
      const quote = document.createElement('blockquote');
      quote.textContent = data.note;
      article.append(quote);
    }
    for (const text of data.paragraphs || []) {
      const p = document.createElement('p');
      p.append(highlightText(text, word));
      article.append(p);
    }
    if (!data.paragraphs?.length) {
      const p = document.createElement('p');
      p.className = 'empty-tip';
      p.textContent = state.previewContent ? '这条历史记录未找到可直接阅读的段落，请切换到原文。' : '未识别到有效语音内容。';
      article.append(p);
    }
    body.append(article);
  }
  body.scrollTop = 0;
  state.matchIndex = -1;
  showMatch(jump ? 1 : 0);
}

function showMatch(step) {
  const markers = $$('#modalBody mark');
  const term = $('#previewSearch').value.trim();
  const stamp = $('#searchCount');
  $('#btnFindPrev').disabled = $('#btnFindNext').disabled = !markers.length;
  if (!term || !markers.length) {
    stamp.textContent = term ? '无匹配' : '';
    return;
  }
  if (step) {
    const previous = markers[state.matchIndex];
    previous?.classList.remove('match-active');
    if (state.matchIndex < 0) state.matchIndex = step < 0 ? markers.length - 1 : 0;
    else state.matchIndex = (state.matchIndex + step + markers.length) % markers.length;
    const node = markers[state.matchIndex];
    node.classList.add('match-active');
    const body = $('#modalBody');
    const offset = node.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTop += offset - body.clientHeight / 3;
  }
  stamp.textContent = state.matchIndex < 0 ? '共 ' + markers.length + ' 处'
    : (state.matchIndex + 1) + ' / ' + markers.length;
}

let seekId = 0;
function seekTo(seconds) {
  const player = $('#previewAudio');
  if (!state.playerAvailable || !Number.isFinite(seconds)) return;
  const requestId = ++seekId;
  const src = player.currentSrc || player.src;
  const play = () => {
    if (requestId !== seekId || player.src !== src || !state.playerAvailable) return;
    player.currentTime = Math.max(0, Math.min(seconds, Number.isFinite(player.duration) ? player.duration : seconds));
    player.play().catch(() => toast('已定位到片段，请点播放器的播放键。'));
    paintCurrentCue();
  };
  if (player.readyState >= 1) play();
  else player.addEventListener('loadedmetadata', play, { once: true });
}

function paintCurrentCue() {
  if (state.previewTab !== 'timeline' || !state.playerAvailable || !state.previewData?.segments.length) return;
  const list = state.previewData.segments;
  const position = $('#previewAudio').currentTime;
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].start <= position) lo = mid + 1;
    else hi = mid;
  }
  const active = lo - 1;
  if (state.currentCue !== active) {
    $('#modalBody .cue-current')?.classList.remove('cue-current');
    $('#modalBody [data-cue="' + active + '"]')?.classList.add('cue-current');
    state.currentCue = active;
  }
}

function rememberPosition() {
  const player = $('#previewAudio');
  if (!player.dataset.jobId || player.readyState < 1) return;
  // A single entry keeps the latest listening session without accumulating history.
  try {
    localStorage.setItem('transcriber.lastPlay', JSON.stringify({
      id: player.dataset.jobId, seconds: player.currentTime, rate: player.playbackRate,
    }));
  } catch { /* the player still works if storage is unavailable */ }
}

function restorePosition() {
  const player = $('#previewAudio');
  try {
    const saved = JSON.parse(localStorage.getItem('transcriber.lastPlay') || 'null');
    if (saved && saved.id === player.dataset.jobId && saved.seconds >= 0 && saved.seconds < player.duration) {
      player.currentTime = saved.seconds;
      if ([0.75, 1, 1.25, 1.5, 2].includes(saved.rate)) {
        player.playbackRate = saved.rate;
        $('#previewRate').value = String(saved.rate);
      }
    }
  } catch { /* ignore faulty local state */ }
}

/* 浏览器不给剪贴板权限时退化成手动复制 */
function copyFallback(text) {
  const wrap = document.createElement('dialog');
  const opener = document.activeElement;
  wrap.className = 'modal open confirm-dialog';
  wrap.setAttribute('aria-label', '手动复制转录稿');
  wrap.innerHTML = `
    <div class="modal-card slim">
      <div class="modal-head"><h2>手动复制</h2></div>
      <div class="modal-body">
        <p class="tip" style="margin-top:0">浏览器没允许直接写剪贴板。下面已经全选，按 Ctrl / ⌘ + C 即可。</p>
        <textarea class="copy-area" rows="12" readonly></textarea>
      </div>
      <div class="modal-foot"><button class="btn btn-line" data-act="close">关闭</button></div>
    </div>`;
  document.body.appendChild(wrap);

  const ta = wrap.querySelector('textarea');
  ta.value = text;
  wrap.showModal();
  ta.focus();
  ta.select();

  const close = () => {
    wrap.close();
    wrap.remove();
    if (opener?.isConnected) opener.focus();
  };
  wrap.querySelector('[data-act="close"]').onclick = close;
  wrap.oncancel = e => { e.preventDefault(); close(); };
  wrap.onclick = e => { if (e.target === wrap) close(); };
}

/* ---------------- 抽屉 ---------------- */

function showLayer(layer, focusTarget) {
  if (state.activeLayer) return;
  state.opener = document.activeElement;
  state.activeLayer = layer;
  $('.app').inert = true;
  layer.inert = false;
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
  $('#scrim').classList.add('show');
  document.body.classList.add('layer-open');
  focusTarget.focus();
}

function hideLayer(layer) {
  if (state.activeLayer !== layer) return false;
  state.activeLayer = null;
  layer.classList.remove('open');
  $('#scrim').classList.remove('show');
  document.body.classList.remove('layer-open');
  $('.app').inert = false;
  const target = state.opener?.isConnected && !state.opener.disabled ? state.opener : $('#btnPickFile');
  target.focus();
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  return true;
}

function openDrawer() {
  if (state.config) {
    state.provider = state.config.provider;
    applyConfigToForm(state.config);
  }
  showLayer($('#drawer'), $('#btnCloseDrawer'));
}
function closeDrawer() { hideLayer($('#drawer')); }
function closeModal() {
  if (hideLayer($('#modal'))) {
    ++seekId;
    clearPreview();
  }
}

/* ---------------- 事件 ---------------- */

function bind() {
  const dz = $('#dropzone');
  const input = $('#fileInput');

  $('#btnPickFile').onclick = () => input.click();
  input.addEventListener('change', () => { uploadFiles(input.files); input.value = ''; });

  ['dragenter', 'dragover'].forEach(evt => dz.addEventListener(evt, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach(evt => dz.addEventListener(evt, e => {
    e.preventDefault(); e.stopPropagation();
    if (evt === 'dragleave' && dz.contains(e.relatedTarget)) return;
    dz.classList.remove('dragover');
  }));
  dz.addEventListener('drop', e => uploadFiles(Array.from(e.dataTransfer.files || [])));

  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());

  $('#btnSettings').onclick = openDrawer;
  $('#btnSetup').onclick = openDrawer;
  $('#btnCloseDrawer').onclick = closeDrawer;
  $('#scrim').onclick = () => { closeDrawer(); closeModal(); };
  $('#modal').addEventListener('click', e => { if (e.target === $('#modal')) closeModal(); });
  $('#btnCloseModal').onclick = closeModal;
  for (const id of ['previewSearch','taskSearch']) {
    $('#' + id).addEventListener('input', id === 'previewSearch' ? () => paintPreview(true) : renderJobs);
  }
  $('#taskFilter').addEventListener('change', renderJobs);
  $('#btnResetFilters').onclick = () => {
    $('#taskSearch').value = '';
    $('#taskFilter').value = 'all';
    renderJobs();
    $('#taskSearch').focus();
  };
  $('#btnFindPrev').onclick = () => showMatch(-1);
  $('#btnFindNext').onclick = () => showMatch(1);
  $('#previewSearch').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); showMatch(e.shiftKey ? -1 : 1); }
  });
  $('#previewRate').onchange = e => {
    $('#previewAudio').playbackRate = Number(e.target.value);
    rememberPosition();
  };
  const player = $('#previewAudio');
  player.addEventListener('timeupdate', paintCurrentCue);
  player.addEventListener('pause', rememberPosition);
  player.addEventListener('loadedmetadata', () => {
    player.playbackRate = Number($('#previewRate').value);
    restorePosition();
  });
  player.addEventListener('error', () => {
    if (!player.hasAttribute('src') || !state.previewData) return;
    state.playerAvailable = false;
    $('#previewPlayer').classList.add('hidden');
    state.playerError = '浏览器无法播放这段录音。仍可查找文字并参考时间戳。';
    updatePreviewContext(state.playerError);
    if (state.previewTab === 'timeline') paintPreview();
  });
  window.addEventListener('pagehide', rememberPosition);
  $('#btnSave').onclick = saveConfig;
  $('#btnCopyMd').onclick = async () => {
    if (!state.previewContent) { toast('还没有可复制的内容'); return; }
    const ok = await copyText(state.previewContent);
    if (ok) toast('已复制全文');
    else copyFallback(state.previewContent);
  };

  $$('#authMode button').forEach(b => b.onclick = () => {
    setSegValue('#authMode', b.dataset.value);
    toggleAuthFields(b.dataset.value);
  });
  $$('#volcMode button').forEach(b => b.onclick = () => {
    setSegValue('#volcMode', b.dataset.value);
    updateModeTip(b.dataset.value === 'flash');
  });

  $('#segmentMinutes').addEventListener('input', applyEnginePanels);

  $$('#modalTabs button').forEach(b => b.onclick = () => {
    selectPreviewTab(b.dataset.tab);
    updatePreviewContext(state.playerError || '');
    paintPreview(!!$('#previewSearch').value.trim());
  });

  $('#btnDownloadAll').onclick = () => {
    const done = state.jobs.filter(j => j.status === 'done' && j.outputs.length);
    if (!done.length) { toast('还没有已完成的任务'); return; }
    window.location.href = '/api/download-all';
  };

  $('#btnClearDone').onclick = async () => {
    const targets = state.jobs.filter(j => ['done', 'failed', 'canceled'].includes(j.status));
    if (!targets.length) { toast('没有可清除的任务'); return; }
    const ok = await confirmDialog(
      '清除已结束的任务',
      `会删除 ${targets.length} 个已结束任务、录音副本和工坊内的输出文件，不能恢复。已下载到其他位置的文件不会受影响。`,
      '清除'
    );
    if (!ok) return;
    let deleted = 0;
    $('#btnClearDone').disabled = true;
    for (const j of targets) {
      if (await jobAction(j.id, '', 'DELETE')) deleted++;
    }
    await refreshJobs();
    toast(deleted === targets.length ? `已清除 ${deleted} 个任务`
      : `已清除 ${deleted} 个，另有 ${targets.length - deleted} 个未清除`, deleted !== targets.length);
  };

  document.addEventListener('keydown', e => {
    const layer = state.activeLayer;
    if (!layer || $('dialog[open]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeDrawer();
      closeModal();
    } else if (e.key === 'Tab') {
      const focusable = $$('button:not(:disabled), input:not(:disabled), select:not(:disabled), audio[controls], [tabindex="0"]', layer)
        .filter(el => el.getClientRects().length);
      if (!focusable.length) return;
      const end = e.shiftKey ? focusable[0] : focusable.at(-1);
      if (document.activeElement === end || !layer.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? focusable.at(-1) : focusable[0]).focus();
      }
    }
  });

  // The masthead rule is always visible; it doubles as the archive grid's start line.
}

/* ---------------- 启动 ---------------- */

async function init() {
  bind();
  await loadHealth();
  try {
    await loadCatalog();
    await loadConfig();
  } catch {
    toast('无法读取设置，请确认本地服务后刷新。', true);
  }
  await refreshJobs();

  state.polling = setInterval(() => {
    if (document.hidden) return;
    refreshJobs();
  }, 1500);
}

document.addEventListener('DOMContentLoaded', init);

/* ---------------- 本地 SenseVoice ---------------- */

async function refreshSenseVoice(ready) {
  const dot = $('#svDot');
  const text = $('#svStateText');
  if (!dot || !text) return;

  if (ready) {
    dot.className = 'sv-dot ok';
    text.textContent = '模型已就绪，可以直接转录';
    $('#btnSvDownload').classList.add('hidden');
    return;
  }

  dot.className = 'sv-dot warn';
  text.textContent = '模型还没下载';
  $('#btnSvDownload').classList.remove('hidden');

  try {
    const r = await fetch('/api/local/status');
    const d = await r.json();
    if (d.asr && d.asr.ready) {
      dot.className = 'sv-dot ok';
      text.textContent = '模型已就绪，可以直接转录';
      $('#btnSvDownload').classList.add('hidden');
    } else if (d.asr && d.asr.installed_pkg === false) {
      dot.className = 'sv-dot bad';
      text.textContent = '缺少依赖，先运行 pip install sherpa-onnx';
    }
  } catch (e) { /* 忽略 */ }
}

async function downloadSenseVoice() {
  const btn = $('#btnSvDownload');
  btn.disabled = true;
  btn.textContent = '下载中…';

  try {
    await fetch('/api/local/asr/download', { method: 'POST' });
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '重新下载';
    toast('无法开始下载', true);
    return;
  }

  const timer = setInterval(async () => {
    try {
      const r = await fetch('/api/local/asr/download');
      const d = await r.json();
      const job = d.job || {};
      if (job.status === 'running') {
        $('#svStateText').textContent = `${job.stage || '下载中'} ${Math.round(job.pct || 0)}%`;
        return;
      }
      clearInterval(timer);
      btn.disabled = false;
      btn.textContent = '下载模型（约 230MB）';
      if (job.status === 'done') {
        toast('本地模型已就绪');
        refreshSenseVoice(true);
      } else if (job.status === 'failed') {
        toast(job.error || '下载失败', true);
        refreshSenseVoice(false);
      }
    } catch (e) { /* 下一轮再试 */ }
  }, 900);
}

document.addEventListener('click', e => {
  if (e.target.id === 'btnSvDownload') downloadSenseVoice();
});
