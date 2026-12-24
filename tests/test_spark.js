const Module = require('module'); const _orig = Module._load; Module._load = function(r, ...a){ if(r==='playwright') return { chromium: {} }; return _orig.call(this, r, ...a); };
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const app = require('../app');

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

  // 5. schedule.js PowerShell single-quote escaping & public/app.js XSS escaping & spark-core shouldStop
  const sch = fs.readFileSync(path.join(__dirname, '..', 'schedule.js'), 'utf8');
  assert.ok(sch.includes("replace(/'/g, \"''\")"), 'schedule.js must escape single quotes');
  const pubApp = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(pubApp.includes('data-key="${escapeHtml(f.key)}"'), 'renderFriends must escape data-key');
  assert.ok(pubApp.includes('alt="${escapeHtml(f.name)}"'), 'renderFriends must escape alt');
  const sc = fs.readFileSync(path.join(__dirname, '..', 'spark-core.js'), 'utf8');
  assert.ok(sc.includes('shouldStop()'), 'spark-core must honor shouldStop');
  assert.ok(sc.includes('successKeys.push'), 'spark-core must track successKeys');
  console.log('PASS (5) escaping & shouldStop & successKeys checks');

  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
