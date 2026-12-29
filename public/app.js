const API = '';
const SESSION_TOKEN = (document.querySelector('meta[name="spark-token"]') || {}).content || '';
function apiFetch(url, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (opts.method && opts.method !== 'GET' && SESSION_TOKEN) headers['X-Session-Token'] = SESSION_TOKEN;
  return fetch(url, Object.assign({}, opts, { headers }));
}
let lastLogId = 0;
let friends = [];
let config = { message: '🔥', selectedFriends: [], selectedNames: [], blacklist: [] };
let isRunning = false, refreshBusy = false, logPollTimer = null;
const $ = (id) => document.getElementById(id);
const friendsList = $('friendsList'), emptyState = $('emptyState'), friendCount = $('friendCount'), selectedInfo = $('selectedInfo');
const searchInput = $('searchInput'), messageInput = $('messageInput'), statusBadge = $('statusBadge'), statusText = $('statusText');
const logBox = $('logBox'), overlay = $('overlay'), overlayText = $('overlayText'), runBtn = $('runBtn'), stopBtn = $('stopBtn');
const scheduleEmpty = $('scheduleEmpty'), scheduleInfo = $('scheduleInfo'), scheduleState = $('scheduleState'), scheduleTime = $('scheduleTime'), scheduleNext = $('scheduleNext');
const newScheduleTime = $('newScheduleTime'), editScheduleTime = $('editScheduleTime');

async function init() { await loadConfig(); await loadFriends(); await loadSchedule(); bindEvents(); updateUI(); }
async function loadConfig() { try { const res = await apiFetch(`${API}/api/config`); config = await res.json(); messageInput.value = config.message || '🔥'; } catch (e) { console.error(e); } }
// 选中状态恢复：优先按 key；key 对不上时按保存下来的昵称兜底。
// 抖音好友换头像会让头像哈希（key）变化，旧版此时会把该好友默默显示成未勾选，
// 点「立即运行一次」时还会先存一次配置，把他从选中名单里永久抹掉。
async function loadFriends() {
  try { const res = await apiFetch(`${API}/api/friends`); friends = await res.json(); } catch (e) { friends = []; }
  const savedKeys = config.selectedFriends || [];
  const savedNames = config.selectedNames || [];
  friends.forEach((f) => { f.selected = savedKeys.includes(f.key) || savedNames.includes(f.name); });
  renderFriends();
}

function renderFriends(filter = '') {
  const filtered = filter ? friends.filter((f) => f.name.toLowerCase().includes(filter.toLowerCase())) : friends;
  if (filtered.length === 0) {
    friendsList.innerHTML = friends.length === 0 ? '' : '<div class="empty-state"><div class="empty-icon">🔍</div><p>没有匹配的好友</p></div>';
    if (friends.length === 0) { friendsList.appendChild(emptyState); emptyState.style.display = 'block'; }
    return;
  }
  emptyState.style.display = 'none';
  friendsList.innerHTML = filtered.map((f) => `
    <div class="friend-card ${f.selected ? 'selected' : ''}" data-key="${escapeHtml(f.key)}">
      <div class="friend-checkbox"></div>
      ${f.avatarFull && /^https?:\/\//i.test(f.avatarFull) ? `<img class="friend-avatar" src="${escapeHtml(f.avatarFull)}" alt="${escapeHtml(f.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">` : ''}
      <div class="friend-avatar-placeholder" style="${f.avatarFull && /^https?:\/\//i.test(f.avatarFull) ? 'display:none' : ''}">${escapeHtml((f.name || '?').charAt(0))}</div>
      <div class="friend-info">
        <div class="friend-name">${escapeHtml(f.name)}</div>
        <div class="friend-meta">${f.streak ? `<span class="streak-badge ${f.sentToday ? 'sent' : 'unsent'}">🔥 ${escapeHtml(String(f.streak))}天</span>` : `<span class="streak-badge no-streak">无火花</span>`}</div>
      </div>
    </div>`).join('');
  friendsList.querySelectorAll('.friend-card').forEach((card) => {
    card.addEventListener('click', () => {
      const f = friends.find((x) => x.key === card.dataset.key);
      if (f) { f.selected = !f.selected; card.classList.toggle('selected'); updateSelectedCount(); }
    });
  });
}
function updateSelectedCount() { selectedInfo.textContent = `${friends.filter((f) => f.selected).length} / ${friends.length} 人`; }
function updateUI() { friendCount.textContent = `${friends.length} 人`; updateSelectedCount(); }

function bindEvents() {
  searchInput.addEventListener('input', (e) => renderFriends(e.target.value));
  $('selectAllBtn').addEventListener('click', () => { const f = searchInput.value; const t = f ? friends.filter((x) => x.name.toLowerCase().includes(f.toLowerCase())) : friends; const all = t.every((x) => x.selected); t.forEach((x) => { x.selected = !all; }); $('selectAllBtn').textContent = all ? '全选' : '取消全选'; renderFriends(f); updateSelectedCount(); });
  $('invertBtn').addEventListener('click', () => { friends.forEach((f) => { f.selected = !f.selected; }); renderFriends(searchInput.value); updateSelectedCount(); });
  $('refreshBtn').addEventListener('click', refreshFriends);
  $('saveBtn').addEventListener('click', saveConfig);
  runBtn.addEventListener('click', runSpark);
  stopBtn.addEventListener('click', stopSpark);
  const ovStop = $('overlayStopBtn'); if (ovStop) ovStop.addEventListener('click', stopSpark);
  $('clearLogBtn').addEventListener('click', () => { logBox.innerHTML = '<div class="log-empty">暂无日志</div>'; });
  $('createScheduleBtn').addEventListener('click', createSchedule);
  $('saveScheduleBtn').addEventListener('click', saveSchedule);
  $('toggleScheduleBtn').addEventListener('click', toggleSchedule);
  $('deleteScheduleBtn').addEventListener('click', deleteSchedule);
}

// 取出后端给的具体原因，别再把所有失败都显示成一句没头没尾的"失败"
async function apiError(res) {
  try { const d = await res.json(); return d.error || `HTTP ${res.status}`; } catch (e) { return `HTTP ${res.status}`; }
}

// 把 /api/status 里尚未显示过的日志追加到日志框
async function pullLogs() {
  const s = await (await apiFetch(`${API}/api/status?after=${lastLogId}`)).json();
  if (s.logs && s.logs.length > 0) {
    const le = logBox.querySelector('.log-empty'); if (le) le.remove();
    s.logs.forEach((line) => {
      const lid = Number(line.id || 0);
      if (lid > lastLogId || !lid) {
        addLog(line.type || 'info', line.msg);
        if (lid > lastLogId) lastLogId = lid;
      }
    });
  }
  return s;
}

// 等后端把异步任务真正跑完（刷新最长可能停在等扫码登录，所以给足 12 分钟）
async function waitUntilIdle() {
  const deadline = Date.now() + 12 * 60 * 1000;
  for (;;) {
    try { const s = await pullLogs(); if (!s.busy && !s.running) return; } catch (e) { /* 忽略，继续等 */ }
    if (Date.now() > deadline) return;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

// 刷新是后端异步执行的：POST 立刻返回，真正的活在后面跑十几秒。
// 旧版在 POST 一返回就关掉遮罩，整个刷新过程界面零反馈，
// 用户以为没反应就再点一次，于是撞上 409 并看到一句没头没尾的"刷新失败"。
async function refreshFriends() {
  if (isRunning || refreshBusy) return;
  refreshBusy = true;
  $('refreshBtn').disabled = true;
  logBox.innerHTML = ''; lastLogId = 0;
  showOverlay('正在从抖音读取好友列表...'); setStatus('running', '读取中');
  addLog('info', '开始刷新好友列表，请稍候（通常 10-30 秒；需要扫码登录时会更久）...');
  try {
    const res = await apiFetch(`${API}/api/friends/refresh`, { method: 'POST' });
    if (!res.ok) {
      addLog('error', `刷新失败：${await apiError(res)}`);
      if (res.status === 409) {
        addLog('info', '上一次操作还没结束（也可能正在等你扫码登录）。等它跑完即可。');
        if (confirm('上一次操作似乎一直没结束。\n\n点「确定」会强制结束它，然后你可以重新点「刷新好友」。\n如果你此刻正在弹出的浏览器窗口里扫码登录，请点「取消」。')) {
          await apiFetch(`${API}/api/reset`, { method: 'POST' });
          addLog('info', '已强制清除运行状态，请再点一次「刷新好友」');
        }
      }
      return;
    }
    await waitUntilIdle();
    await loadFriends();
    addLog('success', `好友列表已刷新，共 ${friends.length} 人`);
  } catch (e) {
    addLog('error', `刷新失败：${e.message}`);
  } finally {
    refreshBusy = false;
    $('refreshBtn').disabled = false;
    hideOverlay(); setStatus('ready', '就绪');
  }
}

async function saveConfig() {
  const picked = friends.filter((f) => f.selected);
  const selectedFriends = picked.map((f) => f.key);
  // 同时保存昵称：好友换头像导致 key 变化时，用它把选中状态和后端匹配都认回来
  const newConfig = { message: messageInput.value || '🔥', selectedFriends, selectedNames: picked.map((f) => f.name), blacklist: config.blacklist || [] };
  try {
    const res = await apiFetch(`${API}/api/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newConfig) });
    if (res.ok) { config = newConfig; addLog('success', `设置已保存：发送「${newConfig.message}」，选中 ${selectedFriends.length} 位好友`); return true; }
    addLog('error', `保存失败：${await apiError(res)}`);
    return false;
  } catch (e) {
    addLog('error', `保存失败: ${e.message}`);
    return false;
  }
}

async function runSpark() {
  if (isRunning) return;
  if (refreshBusy) { alert('正在刷新好友列表，请等它跑完再运行'); return; }
  const selectedFriends = friends.filter((f) => f.selected);
  if (selectedFriends.length === 0) { alert('请先选择好友'); return; }
  const saved = await saveConfig();
  if (!saved) return;
  isRunning = true; runBtn.style.display = 'none'; stopBtn.style.display = 'block'; setStatus('running', '运行中');
  showOverlay(`正在给 ${selectedFriends.length} 位好友发送消息...`); logBox.innerHTML = ''; lastLogId = 0;
  addLog('info', `开始运行：给 ${selectedFriends.length} 位好友发送「${messageInput.value}」`);
  try { const res = await apiFetch(`${API}/api/run`, { method: 'POST' }); if (!res.ok) { const err = new Error(await apiError(res)); err.status = res.status; throw err; } }
  catch (e) {
    addLog('error', `启动失败：${e.message}`);
    if (e.status === 409) addLog('info', '上一次操作还没结束。等它跑完即可；若长时间卡住，可在「刷新好友」处选择强制结束。');
    isRunning = false; runBtn.style.display = 'block'; stopBtn.style.display = 'none'; setStatus('ready', '就绪'); hideOverlay(); return;
  }
  logPollTimer = setInterval(pollStatus, 1500);
}
async function stopSpark() { try { await apiFetch(`${API}/api/stop`, { method: 'POST' }); addLog('info', '正在停止...'); } catch (e) { /* 忽略 */ } }

async function pollStatus() {
  try {
    const status = await pullLogs();
    if (!status.running) {
      clearInterval(logPollTimer); isRunning = false; runBtn.style.display = 'block'; stopBtn.style.display = 'none'; hideOverlay(); setStatus('ready', '就绪');
      if (status.results) { addLog('success', `运行完成：成功 ${status.results.success.length}，失败 ${status.results.failed.length}，跳过 ${status.results.skipped.length}`); if (status.results.failed.length > 0) addLog('error', `失败名单: ${status.results.failed.join(', ')}`); }
      await loadFriends();
    }
  } catch (e) { console.error(e); }
}

function addLog(type, msg) { const le = logBox.querySelector('.log-empty'); if (le) le.remove(); const line = document.createElement('div'); line.className = `log-line ${type}`; line.textContent = msg; logBox.appendChild(line); logBox.scrollTop = logBox.scrollHeight; }
function setStatus(type, text) { statusBadge.className = `status-badge ${type}`; statusText.textContent = text; }
function showOverlay(text) { overlayText.textContent = text; overlay.style.display = 'flex'; }
function hideOverlay() { overlay.style.display = 'none'; }
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function loadSchedule() { try { const res = await apiFetch(`${API}/api/schedule`); renderSchedule(await res.json()); } catch (e) { console.error(e); } }
function renderSchedule(data) {
  if (data.error) addLog('error', `读取定时任务失败：${data.error}`);
  if (!data.exists) { scheduleEmpty.style.display = 'block'; scheduleInfo.style.display = 'none'; return; }
  scheduleEmpty.style.display = 'none'; scheduleInfo.style.display = 'block';
  scheduleTime.textContent = data.time || '-'; editScheduleTime.value = data.time || '22:30'; scheduleNext.textContent = data.nextRun || '-';
  if (data.enabled) { scheduleState.textContent = '已启用'; scheduleState.className = 'schedule-state schedule-state-on'; $('toggleScheduleBtn').textContent = '禁用'; }
  else { scheduleState.textContent = '已禁用'; scheduleState.className = 'schedule-state schedule-state-off'; $('toggleScheduleBtn').textContent = '启用'; }
}
async function createSchedule() {
  const time = newScheduleTime.value; if (!time) { alert('请选择时间'); return; }
  try { const res = await apiFetch(`${API}/api/schedule`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ time }) }); if (res.ok) { renderSchedule(await res.json()); addLog('success', `定时任务已创建：每天 ${time}`); } else { const e = await res.json(); alert(`创建失败：${e.error}`); } } catch (e) { alert(`创建失败：${e.message}`); }
}
async function saveSchedule() {
  const time = editScheduleTime.value; if (!time) { alert('请选择时间'); return; }
  try { const res = await apiFetch(`${API}/api/schedule`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ time }) }); if (res.ok) { renderSchedule(await res.json()); addLog('success', `定时任务已更新：每天 ${time}`); } else { const e = await res.json(); alert(`保存失败：${e.error}`); } } catch (e) { alert(`保存失败：${e.message}`); }
}
async function toggleSchedule() {
  const on = scheduleState.textContent === '已启用';
  try { const res = await apiFetch(`${API}/api/schedule/${on ? 'disable' : 'enable'}`, { method: 'POST' }); if (res.ok) { const d = await res.json(); renderSchedule(d.schedule); addLog('info', `定时任务已${on ? '禁用' : '启用'}`); } } catch (e) { alert(`操作失败：${e.message}`); }
}
async function deleteSchedule() {
  if (!confirm('确定删除定时任务？')) return;
  try { const res = await apiFetch(`${API}/api/schedule`, { method: 'DELETE' }); if (res.ok) { scheduleEmpty.style.display = 'block'; scheduleInfo.style.display = 'none'; addLog('info', '定时任务已删除'); } } catch (e) { alert(`删除失败：${e.message}`); }
}
init();
