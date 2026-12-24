// 静默运行入口（统一复用 app.js 的 resolveSelected + today_sent.json + 失败截图逻辑）
const fs = require('fs');
const path = require('path');
const { runSilentBatch } = require('./app');

const LOG_DIR = path.join(__dirname, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const lp = path.join(LOG_DIR, new Date().toISOString().slice(0, 10) + '.log');

function log(m, raw) {
  const line = raw ? m : `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${m}`;
  console.log(line);
  try { fs.appendFileSync(lp, line + '\n', 'utf-8'); } catch (e) { /* 忽略 */ }
}

runSilentBatch(log).then((code) => { process.exitCode = code; });
