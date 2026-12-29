const Module = require('module');
const _orig = Module._load;
Module._load = function (r, ...a) {
  if (r === 'playwright') return { chromium: {} };
  return _orig.call(this, r, ...a);
};

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const app = require('../app');

const ROOT = path.join(__dirname, '..');

function extractEscapeHtml(source) {
  const m = source.match(/function escapeHtml\s*\([^)]*\)\s*\{[\s\S]*?\r?\n\}/);
  assert.ok(m, 'escapeHtml function must exist in public/app.js');
  return vm.runInNewContext(`(${m[0]})`, {});
}

(async () => {
  // 1. Host / Origin CSRF validation
  assert.strictEqual(app.isLocalAllowed({ headers: { host: '127.0.0.1:37890' } }), true);
  assert.strictEqual(app.isLocalAllowed({ headers: { host: 'localhost:37890', origin: 'http://127.0.0.1:37890' } }), true);
  assert.strictEqual(app.isLocalAllowed({ headers: { host: 'evil.com:37890' } }), false);
  assert.strictEqual(app.isLocalAllowed({ headers: { host: '127.0.0.1:37890', origin: 'https://evil.example' } }), false);
  console.log('PASS (1) Host/Origin CSRF checks');

  // 2. SESSION_TOKEN format
  assert.match(app.SESSION_TOKEN, /^[0-9a-f]{32}$/);
  console.log('PASS (2) SESSION_TOKEN 128-bit hex');

  // 3. parseBody 1MB cap
  const reqOk = new EventEmitter();
  const pOk = app.parseBody(reqOk);
  reqOk.emit('data', Buffer.from('{"a":1}'));
  reqOk.emit('end');
  assert.deepStrictEqual(await pOk, { a: 1 });

  const reqBig = new EventEmitter();
  reqBig.destroy = () => {};
  const pBig = app.parseBody(reqBig);
  reqBig.emit('data', Buffer.alloc(1024 * 1024 + 10));
  await assert.rejects(pBig, /过大/);
  console.log('PASS (3) parseBody 1MB limit');

  // 4. Monotonic log IDs (same-ms logs never collide)
  const beforeLen = app.state.logs.length;
  app.addLog('info', 'line A');
  app.addLog('info', 'line B');
  const added = app.state.logs.slice(beforeLen);
  assert.strictEqual(added.length, 2);
  assert.ok(added[1].id > added[0].id, 'log ids must strictly increase');
  console.log('PASS (4) monotonic log IDs:', added[0].id, '->', added[1].id);

  // 5. Real escapeHtml quote & entity escaping (extracted directly from public/app.js)
  const pubApp = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const escapeHtml = extractEscapeHtml(pubApp);
  assert.strictEqual(
    escapeHtml(`<img src="x" onerror='alert(1)'>&`),
    '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt;&amp;'
  );
  assert.strictEqual(escapeHtml('a"b\'c'), 'a&quot;b&#39;c');
  assert.strictEqual(escapeHtml(null), '');
  assert.strictEqual(escapeHtml(42), '42');
  assert.ok(pubApp.includes('data-key="${escapeHtml(f.key)}"'), 'renderFriends must escape data-key');
  assert.ok(pubApp.includes('alt="${escapeHtml(f.name)}"'), 'renderFriends must escape alt');
  assert.ok(pubApp.includes('escapeHtml(String(f.streak))'), 'renderFriends must escape f.streak');
  assert.ok(pubApp.includes('await loadFriends();'), 'pollStatus must refresh friends after run completion');
  assert.ok(pubApp.includes('const saved = await saveConfig();'), 'runSpark must check saveConfig result');
  console.log('PASS (5) public/app.js escapeHtml quote escaping & UI guards');

  // 6. All 5 .bat launchers contain cd /d "%~dp0", no "^d /d ", and clean CRLF
  const batFiles = ['login.bat', 'run-gui.bat', 'run-hidden.bat', 'run-show.bat', 'run-silent.bat'];
  for (const name of batFiles) {
    const content = fs.readFileSync(path.join(ROOT, name), 'utf8');
    assert.ok(/^cd \/d "%~dp0"\r?$/m.test(content), `${name} must contain cd /d "%~dp0"`);
    assert.ok(!/^d \/d /m.test(content), `${name} must not contain broken d /d `);
    assert.strictEqual((content.match(/\r\r\n/g) || []).length, 0, `${name} must not contain CRCRLF`);
    assert.strictEqual((content.match(/(?<!\r)\n/g) || []).length, 0, `${name} must use CRLF line endings`);
  }
  console.log('PASS (6) all 5 .bat launchers verified');

  // 7. spark-core.js click-failure continue guard, shouldStop & successKeys
  const sc = fs.readFileSync(path.join(ROOT, 'spark-core.js'), 'utf8');
  assert.ok(sc.includes('shouldStop()'), 'spark-core must honor shouldStop');
  assert.ok(sc.includes('successKeys.push'), 'spark-core must track successKeys');
  assert.match(
    sc,
    /点击会话失败[\s\S]{0,160}results\.failed\.push\(target\.name\);\s*continue;/,
    'spark-core must push to results.failed and continue on click failure'
  );
  console.log('PASS (7) spark-core click-failure guard, shouldStop & successKeys');

  // 8. app.js security & race-condition hardening
  const appSrc = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(appSrc, /function serveStatic\(req, res\)\s*\{\s*if \(!isLocalAllowed\(req\)\)/, 'serveStatic must enforce isLocalAllowed');
  assert.ok(appSrc.includes('path.extname(fp).toLowerCase()'), 'serveStatic must lowercase extname');
  assert.ok(appSrc.includes('if (state.busy || state.running)'), 'refresh endpoint must check busy || running');
  assert.ok(appSrc.includes('activeTaskId'), 'app.js must track activeTaskId');
  assert.ok(!appSrc.includes('toISOString().slice(0, 10)'), 'app.js must use local date todayStr()');
  assert.match(app.todayStr(), /^\d{4}-\d{2}-\d{2}$/);
  console.log('PASS (8) app.js hardening & todayStr()');

  // 9. schedule.js & send-spark.js & register-task.ps1 hardening
  const sch = fs.readFileSync(path.join(ROOT, 'schedule.js'), 'utf8');
  assert.ok(sch.includes("replace(/'/g, \"''\")"), 'schedule.js must escape single quotes');
  assert.ok(sch.includes('execFileSync'), 'schedule.js must use execFileSync');
  assert.ok(sch.includes('crypto.randomBytes'), 'schedule.js must use crypto.randomBytes');
  assert.ok(sch.includes("$task.State -eq 'Running'"), 'schedule.js must treat Running state as enabled');

  const ss = fs.readFileSync(path.join(ROOT, 'send-spark.js'), 'utf8');
  assert.ok(ss.includes('selectedFriends') && ss.includes('selectedNames'), 'send-spark.js must honor selection');
  assert.ok(ss.includes('today_sent.json'), 'send-spark.js must track today_sent.json');
  assert.match(
    ss,
    /点击会话失败[\s\S]{0,160}results\.failed\.push\(target\.name\);\s*done\.add\(key\);\s*continue;/,
    'send-spark.js must abort on click failure'
  );
  assert.ok(!ss.includes('toISOString().slice(0, 10)'), 'send-spark.js must use local date todayStr()');

  const rs = fs.readFileSync(path.join(ROOT, 'run-silent.js'), 'utf8');
  assert.ok(!rs.includes('toISOString().slice(0, 10)'), 'run-silent.js must use local date todayStr()');

  const ps = fs.readFileSync(path.join(ROOT, 'register-task.ps1'), 'utf8');
  assert.ok(ps.includes('^([01]\\d|2[0-3]):[0-5]\\d$'), 'register-task.ps1 must validate RunTime format');
  console.log('PASS (9) schedule.js, send-spark.js, run-silent.js & register-task.ps1 hardening');

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
