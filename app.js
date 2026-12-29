const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');
const SparkCore = require('./spark-core');
const schedule = require('./schedule');

const PORT = 37890;
const HOST = '127.0.0.1';
const IS_PKG = !!process.pkg;
const ROOT = __dirname;
const DATA_DIR = IS_PKG ? path.dirname(process.execPath) : ROOT;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const TODAY_SENT_FILE = path.join(DATA_DIR, 'today_sent.json');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const SESSION_TOKEN = crypto.randomBytes(16).toString('hex');
const MAX_BODY_BYTES = 1024 * 1024;
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function readTodaySent() {
  try {
    const d = JSON.parse(fs.readFileSync(TODAY_SENT_FILE, 'utf-8'));
    return d.date === todayStr() ? (d.friends || []) : [];
  } catch (e) { return []; }
}
function writeTodaySent(keys) {
  fs.writeFileSync(TODAY_SENT_FILE, JSON.stringify({ date: todayStr(), friends: keys }, null, 2), 'utf-8');
}
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
  catch (e) { return { message: '🔥', selectedFriends: [], blacklist: [] }; }
}
function writeConfig(c) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), 'utf-8');
}
function resolveSelected(config) {
  const keys = config.selectedFriends || [];
  const names = config.selectedNames || [];
  let all = [];
  try { all = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'friends.json'), 'utf-8')); } catch (e) { return keys; }
  if (!Array.isArray(all)) return keys;
  return keys.map((k, i) => {
    if (all.some((f) => f.key === k || f.avatar === k)) return k;
    const nm = names[i];
    if (!nm) return k;
    const hit = all.find((f) => f.name === nm);
    return hit ? (hit.key || hit.avatar || k) : k;
  });
}

let nextLogId = 1;
let activeTaskId = 0;
const state = { running: false, busy: false, results: null, logs: [], currentSpark: null, stopRequested: false };
function addLog(type, msg) {
  state.logs.push({ id: nextLogId++, time: Date.now(), type, msg });
  if (state.logs.length > 500) state.logs.shift();
  console.log(`[${type}] ${msg}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function isLocalAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const u = new URL(origin);
      if (!ALLOWED_HOSTS.has(u.host.toLowerCase())) return false;
    } catch (e) { return false; }
  }
  return true;
}

function serveStatic(req, res) {
  if (!isLocalAllowed(req)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let pathname = '/';
  try { pathname = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname; } catch (e) { res.writeHead(400); res.end('Bad Request'); return; }
  if (pathname === '/') pathname = '/index.html';
  let relPath = pathname.replace(/^\/+/, '');
  try { relPath = decodeURIComponent(relPath); } catch (e) { res.writeHead(400); res.end('Bad Request'); return; }
  const fp = path.resolve(PUBLIC_DIR, relPath);
  const rel = path.relative(PUBLIC_DIR, fp);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    const ext = path.extname(fp).toLowerCase();
    if (ext === '.html') {
      const html = data.toString('utf-8').replace('</head>', `<meta name="spark-token" content="${SESSION_TOKEN}"></head>`);
      res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('请求体过大（上限 1MB）'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const b = Buffer.concat(chunks).toString('utf-8');
      try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

async function saveFailureScreenshot(spark, tag) {
  try {
    if (spark && spark.page) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      await spark.page.screenshot({ path: path.join(LOG_DIR, `fail-${tag}-${Date.now()}.png`), fullPage: false });
    }
  } catch (e) { /* 忽略截图错误 */ }
}

async function runSilentBatch(logFn) {
  logFn('=== 抖音续火花定时任务开始 ===');
  let config;
  try { config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')); }
  catch (e) { logFn('配置文件读取失败'); return 1; }
  const sf = resolveSelected(config);
  if (sf.length === 0) { logFn('未选择任何好友'); return 2; }
  logFn(`发送内容: ${config.message || '🔥'} | 选中好友: ${sf.length} 人`);
  const spark = new SparkCore({ show: false, onLog: (m) => logFn(m, true) });
  try {
    await spark.launch();
    if (!(await spark.ensureLoggedIn())) {
      logFn('错误：未检测到登录状态，请打开控制台重新登录');
      await saveFailureScreenshot(spark, 'login');
      return 2;
    }
    await new Promise((r) => setTimeout(r, 6000));
    const results = await spark.sendToFriends(sf, config.message || '🔥', config.blacklist || []);
    logFn(`=== 任务结束：成功 ${results.success.length}，失败 ${results.failed.length}，跳过 ${results.skipped.length} ===`);
    if (results.failed.length) logFn(`失败名单: ${results.failed.join(', ')}`);
    const okKeys = (results.successKeys && results.successKeys.length) ? results.successKeys : [];
    if (okKeys.length) {
      writeTodaySent([...new Set([...readTodaySent(), ...okKeys])]);
    }
    return 0;
  } catch (e) {
    logFn(`任务异常: ${e.message}`);
    await saveFailureScreenshot(spark, 'error');
    return 1;
  } finally {
    await spark.close();
  }
}

async function handleAPI(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  } catch (e) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.writeHead(400);
    res.end(JSON.stringify({ error: 'Bad Request' }));
    return;
  }
  const pathname = url.pathname;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (!isLocalAllowed(req)) {
    res.writeHead(403);
    res.end(JSON.stringify({ error: '仅允许本机控制台访问' }));
    return;
  }
  if (req.method !== 'GET' && req.headers['x-session-token'] !== SESSION_TOKEN) {
    res.writeHead(403);
    res.end(JSON.stringify({ error: '会话令牌无效，请刷新控制台页面' }));
    return;
  }

  try {
    if (pathname === '/api/friends' && req.method === 'GET') {
      const spark = new SparkCore({ show: false });
      const friends = spark.loadCachedFriends();
      const sent = readTodaySent();
      friends.forEach((f) => { f.sentToday = sent.includes(f.key); });
      res.writeHead(200); res.end(JSON.stringify(friends)); return;
    }
    if (pathname === '/api/friends/refresh' && req.method === 'POST') {
      if (state.busy || state.running) { res.writeHead(409); res.end(JSON.stringify({ error: '浏览器正忙' })); return; }
      const taskId = ++activeTaskId;
      state.busy = true; res.writeHead(200); res.end(JSON.stringify({ status: 'refreshing' }));
      (async () => {
        const spark = new SparkCore({ show: true, onLog: (m) => addLog('info', m) });
        state.currentSpark = spark;
        try {
          await spark.launch();
          if (activeTaskId !== taskId) return;
          await spark.fetchAllFriends();
          if (activeTaskId === taskId) addLog('success', '好友列表刷新完成');
        } catch (e) {
          if (activeTaskId === taskId) { addLog('error', `刷新失败: ${e.message}`); await saveFailureScreenshot(spark, 'refresh'); }
        } finally {
          try { await spark.close(); } catch (e) { if (activeTaskId === taskId) addLog('error', `关闭浏览器出错: ${e.message}`); }
          if (activeTaskId === taskId) { state.currentSpark = null; state.busy = false; }
        }
      })();
      return;
    }
    if (pathname === '/api/config' && req.method === 'GET') { res.writeHead(200); res.end(JSON.stringify(readConfig())); return; }
    if (pathname === '/api/config' && req.method === 'POST') {
      const b = await parseBody(req);
      const isStrArray = (v) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
      if (
        !b || typeof b !== 'object' || Array.isArray(b) ||
        (b.message !== undefined && typeof b.message !== 'string') ||
        !isStrArray(b.selectedFriends) ||
        !isStrArray(b.selectedNames) ||
        !isStrArray(b.blacklist)
      ) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: '配置格式不正确：message 须为字符串，名单字段须为字符串数组' }));
        return;
      }
      writeConfig({
        message: b.message !== undefined ? (b.message || '🔥') : '🔥',
        selectedFriends: b.selectedFriends || [],
        selectedNames: b.selectedNames || [],
        blacklist: b.blacklist || [],
      });
      res.writeHead(200); res.end(JSON.stringify({ status: 'ok' })); return;
    }
    if (pathname === '/api/run' && req.method === 'POST') {
      if (state.running || state.busy) { res.writeHead(409); res.end(JSON.stringify({ error: '正在运行中' })); return; }
      const config = readConfig();
      if (!config.selectedFriends || config.selectedFriends.length === 0) { res.writeHead(400); res.end(JSON.stringify({ error: '未选择好友' })); return; }
      const resolved = resolveSelected(config);
      const taskId = ++activeTaskId;
      state.running = true; state.stopRequested = false; state.results = null; state.logs = [];
      res.writeHead(200); res.end(JSON.stringify({ status: 'started' }));
      (async () => {
        const spark = new SparkCore({ show: false, onLog: (m) => addLog('info', m) });
        state.currentSpark = spark;
        try {
          addLog('info', `启动续火花任务：发送「${config.message}」给 ${config.selectedFriends.length} 位好友`);
          await spark.launch();
          if (activeTaskId !== taskId) return;
          if (!(await spark.ensureLoggedIn())) {
            if (activeTaskId !== taskId) return;
            addLog('error', '未检测到登录状态');
            await saveFailureScreenshot(spark, 'login');
            state.results = { success: [], successKeys: [], failed: [], skipped: [] };
          } else {
            await new Promise((r) => setTimeout(r, 6000));
            if (activeTaskId !== taskId) return;
            const runResults = await spark.sendToFriends(resolved, config.message, config.blacklist || [], { shouldStop: () => state.stopRequested || activeTaskId !== taskId });
            if (activeTaskId !== taskId) return;
            state.results = runResults;
            const okKeys = (runResults.successKeys && runResults.successKeys.length) ? runResults.successKeys : [];
            if (okKeys.length) writeTodaySent([...new Set([...readTodaySent(), ...okKeys])]);
          }
        } catch (e) {
          if (activeTaskId === taskId) {
            addLog('error', `任务异常: ${e.message}`);
            await saveFailureScreenshot(spark, 'run');
            state.results = state.results || { success: [], successKeys: [], failed: [], skipped: [] };
          }
        } finally {
          try { await spark.close(); } catch (e) { if (activeTaskId === taskId) addLog('error', `关闭浏览器出错: ${e.message}`); }
          if (activeTaskId === taskId) {
            state.currentSpark = null; state.running = false;
            const s = state.results || { success: [], failed: [] };
            addLog('success', `任务结束：成功 ${s.success.length}，失败 ${s.failed.length}`);
          }
        }
      })();
      return;
    }
    if (pathname === '/api/stop' && req.method === 'POST') {
      state.stopRequested = true;
      addLog('info', '收到停止请求，将在当前步骤完成后立即中止');
      res.writeHead(200); res.end(JSON.stringify({ status: 'stopping' })); return;
    }
    if (pathname === '/api/reset' && req.method === 'POST') {
      activeTaskId++;
      const oldSpark = state.currentSpark;
      state.currentSpark = null; state.busy = false; state.running = false; state.stopRequested = false;
      if (oldSpark) { try { await oldSpark.close(); } catch (e) { /* 忽略 */ } }
      addLog('info', '已强制清除运行状态');
      res.writeHead(200); res.end(JSON.stringify({ status: 'ok' })); return;
    }
    if (pathname === '/api/status' && req.method === 'GET') {
      const afterId = Number(url.searchParams.get('after') || 0);
      const logs = afterId > 0 ? state.logs.filter((l) => l.id > afterId) : state.logs.slice(-100);
      res.writeHead(200);
      res.end(JSON.stringify({ running: state.running, busy: state.busy, stopRequested: state.stopRequested, results: state.results, logs }));
      return;
    }
    if (pathname === '/api/logs' && req.method === 'GET') { res.writeHead(200); res.end(JSON.stringify(state.logs)); return; }
    if (pathname === '/api/schedule' && req.method === 'GET') { res.writeHead(200); res.end(JSON.stringify(schedule.getSchedule())); return; }
    if (pathname === '/api/schedule' && req.method === 'POST') {
      const b = await parseBody(req);
      if (!b.time || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) {
        res.writeHead(400); res.end(JSON.stringify({ error: '时间格式不正确，应为 HH:MM（24小时制）' })); return;
      }
      const r = schedule.setSchedule(b.time);
      if (b.enabled === false) { schedule.disableSchedule(); r.enabled = false; }
      res.writeHead(200); res.end(JSON.stringify(r)); return;
    }
    if (pathname === '/api/schedule' && req.method === 'DELETE') {
      const ok = schedule.deleteSchedule();
      res.writeHead(ok ? 200 : 500); res.end(JSON.stringify({ success: ok })); return;
    }
    if (pathname === '/api/schedule/enable' && req.method === 'POST') {
      const ok = schedule.enableSchedule();
      res.writeHead(ok ? 200 : 500); res.end(JSON.stringify({ success: ok, schedule: schedule.getSchedule() })); return;
    }
    if (pathname === '/api/schedule/disable' && req.method === 'POST') {
      const ok = schedule.disableSchedule();
      res.writeHead(ok ? 200 : 500); res.end(JSON.stringify({ success: ok, schedule: schedule.getSchedule() })); return;
    }
    res.writeHead(404); res.end(JSON.stringify({ error: 'Not Found' }));
  } catch (e) {
    res.writeHead(500); res.end(JSON.stringify({ error: e.message }));
  }
}

const server = http.createServer((req, res) => {
  if (req.url && req.url.startsWith('/api/')) {
    handleAPI(req, res).catch((e) => {
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: e.message || 'Bad Request' }));
      }
    });
  } else {
    serveStatic(req, res);
  }
});

function openBrowser() {
  const u = `http://127.0.0.1:${PORT}`;
  exec(process.platform === 'win32' ? `start "" "${u}"` : process.platform === 'darwin' ? `open "${u}"` : `xdg-open "${u}"`, (err) => {
    if (err) console.log(`请手动打开: ${u}`);
  });
}

if (require.main === module) {
  if (process.argv.includes('--silent')) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const lp = path.join(LOG_DIR, todayStr() + '.log');
    const sl = (m, raw) => {
      const l = raw ? m : `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${m}`;
      console.log(l);
      try { fs.appendFileSync(lp, l + '\n', 'utf-8'); } catch (e) { /* 忽略 */ }
    };
    runSilentBatch(sl).then((code) => { process.exitCode = code; });
  } else {
    server.listen(PORT, HOST, () => {
      console.log('========================================');
      console.log('  抖音续火花控制台已启动（仅限本机访问）');
      console.log(`  地址: http://127.0.0.1:${PORT}`);
      console.log('  浏览器将自动打开');
      console.log('========================================');
      setTimeout(openBrowser, 1000);
    });
    process.on('SIGINT', async () => {
      console.log('\n正在关闭...');
      if (state.currentSpark) await state.currentSpark.close();
      server.close();
      process.exit(0);
    });
  }
}

module.exports = { server, isLocalAllowed, parseBody, SESSION_TOKEN, runSilentBatch, addLog, state, resolveSelected, todayStr };
