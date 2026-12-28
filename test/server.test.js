const fsx = require('fs'), pathx = require('path');
// The server, run for real against pretend devices: what it reads, what it saves, and above all what it will and
// will not write to a router.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { startApp } = require('./helpers');
const fixture = require('./fixture');

const rename = (port, from, to, dir = 'in') => ({ dir, port, from, to });

test('the feed carries what the devices report', async t => {
  const app = await startApp();
  t.after(app.stop);
  const f = await app.feed();
  assert.equal(f.rtr.name, 'TEST-RTR');
  assert.deepEqual(f.rtr.inL, fixture.router().inL);
  assert.deepEqual(f.rtr.outL, fixture.router().outL);
  assert.deepEqual(f.rtr.route, fixture.router().route);
  assert.deepEqual(f.sw.inL, fixture.switcher().inL);
  // The two counts saved before are written out as the list of cables they stood for
  assert.deepEqual(f.ties, { toSwitcher: [[0, 1], [1, 2], [2, 3], [3, 4]], toRouter: [[0, 0], [1, 1]] });
  assert.equal(f.conn.rtr, true);
  assert.match(f.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(f.ports.plates, fixture.ports().plates);
  assert.deepEqual(app.rtr.state.writes, [], 'reading must not send anything to the router');
});

test('the port register is saved, cleaned, and kept from people without the PIN', async t => {
  const app = await startApp();
  t.after(app.stop);

  // Before a PIN exists, the computer running the app is the engineer
  let r = await app.post('/ports', { set: [{ dev: 'rtr', dir: 'in', port: 8, room: '  Stage left  ', connected: 'Camera A', status: 'nonsense', notes: 'spare cable in rack', want: '' },
    { dev: 'sw', dir: 'in', port: 1, want: 'Cam 1' }, { dev: 'no-such-room', dir: 'in', port: 1, want: 'x' }, { dev: 'rtr', dir: 'sideways', port: 1, want: 'x' }] });
  assert.equal(r.status, 204);
  const saved = app.file('ports.json');
  assert.deepEqual(saved.rtr.in[8], { room: 'Stage left', connected: 'Camera A', status: '', notes: 'spare cable in rack', want: '' });
  assert.equal(saved.sw.in[1].want, 'Cam 1');
  assert.deepEqual(saved.rooms, {}, 'a device that is not set up is ignored');
  assert.equal(saved.rtr.in[5].connected, 'Handheld camera', 'ports that were not sent are left alone');

  // A plate's own marking is kept with its port, and only when there is one
  await app.post('/ports', { set: [{ dev: 'rtr', dir: 'out', port: 6, plate: '  TV-LOBBY ' }, { dev: 'rtr', dir: 'out', port: 7, plate: '' }] });
  assert.deepEqual(app.file('ports.json').rtr.out[6], { room: '', connected: '', status: '', notes: '', want: '', plate: 'TV-LOBBY' });
  assert.equal(app.file('ports.json').rtr.out[7], undefined);

  // Which of the equipment's outputs or inputs a cable is on is kept the same way: trimmed, cut to 30, and only when set
  await app.post('/ports', { set: [{ dev: 'rtr', dir: 'in', port: 9, connected: 'Graphics computer', signal: '  Fill ' }, { dev: 'rtr', dir: 'in', port: 10, signal: 'x'.repeat(50) }] });
  assert.deepEqual(app.file('ports.json').rtr.in[9], { room: '', connected: 'Graphics computer', status: '', notes: '', want: '', signal: 'Fill' });
  assert.equal(app.file('ports.json').rtr.in[10].signal.length, 30);
  assert.equal(app.file('ports.json').rtr.in[8].signal, undefined);

  // Which ports have wall plates is saved beside the plate patterns, and only as port numbers
  r = await app.post('/ports', { plates: { inOn: '3-5, 9' } });
  assert.equal(r.status, 204);
  assert.deepEqual(app.file('ports.json').plates, { in: 'RTR-IN-{n}', out: 'RTR-OUT-{n}', inOn: '3-5, 9', outOn: '8, 11-16' }, 'the patterns are kept when only the ports are sent');
  await app.post('/ports', { plates: { outOn: 'none', inOn: '<b>not ports</b>' } });
  assert.deepEqual(app.file('ports.json').plates, { in: 'RTR-IN-{n}', out: 'RTR-OUT-{n}', outOn: 'none' }, 'anything that is not port numbers is dropped');

  r = await app.post('/auth/pin', { pin: '482915' });
  assert.equal(r.status, 204);
  const cookie = r.cookie;
  assert.ok(cookie, 'setting the PIN signs that browser in');

  r = await app.post('/ports', { set: [{ dev: 'rtr', dir: 'in', port: 8, connected: 'Someone else' }] });
  assert.equal(r.status, 401, 'no PIN, no save');
  assert.equal(app.file('ports.json').rtr.in[8].connected, 'Camera A');

  const open = await app.feed(), eng = await app.feed(cookie);
  assert.equal(open.ports.rtr.in[8].notes, '', 'notes are for engineers');
  assert.equal(open.ports.rtr.in[8].connected, 'Camera A');
  assert.equal(eng.ports.rtr.in[8].notes, 'spare cable in rack');
  assert.deepEqual(app.rtr.state.writes, [], 'saving the register must not send anything to the router');
});

test('renaming: who may, what is sent, and what is refused', async t => {
  const app = await startApp();
  t.after(app.stop);
  const before = fixture.router();

  // No PIN set: refused even from the computer running the app
  let r = await app.post('/labels', { dev: 'rtr', changes: [rename(2, '3: Podium', 'RTR-IN-3 Podium')] });
  assert.equal(r.status, 422);
  assert.match(r.text, /PIN/);

  r = await app.post('/auth/pin', { pin: '482915' });
  const cookie = r.cookie;

  // PIN set, not signed in
  r = await app.post('/labels', { dev: 'rtr', changes: [rename(2, '3: Podium', 'RTR-IN-3 Podium')] });
  assert.equal(r.status, 401);
  assert.deepEqual(app.rtr.state.writes, [], 'nothing reached the router before an engineer asked');

  // Only the main router and the main switcher
  r = await app.post('/labels', { dev: 'some-room', changes: [rename(1, 'Camera 1', 'Cam 1')] }, { cookie });
  assert.equal(r.status, 422);

  // A mixed batch from a signed-in engineer
  r = await app.post('/labels', { dev: 'rtr', changes: [
    rename(2, '3: Podium', 'RTR-IN-3 Podium'),
    rename(4, 'Playback 2 (Not Working)', 'RTR-IN-5 Playback 2'),
    rename(6, 'Lobby TV', 'RTR-OUT-7 Lobby TV', 'out'),
    rename(5, 'not what the router says', 'RTR-IN-6 X'),   // the list is out of date for this port
    rename(8, 'Camera A', 'Café camera'),                  // not plain characters
    rename(9, 'RTR-IN-10', 'x'.repeat(41)),                // too long: a Videohub name holds 40
    rename(99, 'x', 'y'),                                  // no such port
    rename(3, 'RTR-IN-4 Stage camera', 'RTR-IN-4 Stage camera'), // already right
  ] }, { cookie });
  assert.equal(r.status, 200);
  const out = JSON.parse(r.text);
  assert.equal(out.done, 3);
  assert.deepEqual(out.failed.map(f => f.port).sort(), [5, 8, 9]);

  const now = app.rtr.state;
  assert.equal(now.inL[2], 'RTR-IN-3 Podium');
  assert.equal(now.inL[4], 'RTR-IN-5 Playback 2');
  assert.equal(now.outL[6], 'RTR-OUT-7 Lobby TV');
  assert.equal(now.inL[5], before.inL[5]);
  assert.equal(now.inL[8], before.inL[8]);
  assert.equal(now.inL[9], before.inL[9]);
  assert.deepEqual(now.route, before.route, 'no route was changed');
  assert.deepEqual([...new Set(now.writes)].sort(), ['INPUT LABELS', 'OUTPUT LABELS'], 'only label blocks were ever sent');
  assert.deepEqual(app.sw.state.writes, [], 'the switcher was not written to');
  assert.deepEqual(app.sw.state.inL, fixture.switcher().inL);
  assert.deepEqual(app.atemCalls(), [], 'and nothing was asked of it over its own protocol either');

  // The app's own picture follows the router, and the batch is kept for undo
  const eng = await app.feed(cookie), open = await app.feed();
  assert.equal(eng.rtr.inL[2], 'RTR-IN-3 Podium');
  assert.equal(eng.renames.length, 1);
  assert.equal(eng.renames[0].changes.length, 3);
  assert.deepEqual(open.renames, [], 'rename history is for engineers');
  assert.equal(app.file('label-history.json').length, 1);

  // Undo is the same request the other way round. A port renamed again since then is left alone.
  r = await app.post('/labels', { dev: 'rtr', changes: [rename(4, 'RTR-IN-5 Playback 2', 'RTR-IN-5 Deck B')] }, { cookie });
  assert.equal(JSON.parse(r.text).done, 1);
  r = await app.post('/labels', { dev: 'rtr', undo: true, changes: eng.renames[0].changes.map(c => ({ dir: c.dir, port: c.port, from: c.to, to: c.from })) }, { cookie });
  const undone = JSON.parse(r.text);
  assert.equal(undone.done, 2);
  assert.equal(undone.failed.length, 1);
  assert.equal(now.inL[2], '3: Podium');
  assert.equal(now.outL[6], 'Lobby TV');
  assert.equal(now.inL[4], 'RTR-IN-5 Deck B');
  assert.deepEqual(now.route, before.route);
});

test('patch panels are saved, cleaned, and kept from people without the PIN', async t => {
  const app = await startApp();
  t.after(app.stop);

  let r = await app.post('/panels', [{ id: 'a', name: '  Video patch A ', place: 'Rack room', jacks: [
    { label: 'TV1', to: 'Lobby TV plate', patch: { dir: 'out', port: 6 } },
    { label: 'x'.repeat(100), to: 5, patch: { dir: 'sideways', port: 2 } },
    { patch: { dir: 'in', port: -1 } },
  ] }, { id: 'a', jacks: 'not a list' }, 'not a panel']);
  assert.equal(r.status, 204);
  const saved = app.file('panels.json');
  assert.equal(saved.length, 3);
  assert.deepEqual(saved[0], { id: 'a', name: 'Video patch A', place: 'Rack room', jacks: [
    { label: 'TV1', to: 'Lobby TV plate', patch: { dir: 'out', port: 6 } },
    { label: 'x'.repeat(40), to: '', patch: null },
    { label: '', to: '', patch: null },
  ] });
  assert.notEqual(saved[1].id, 'a', 'two panels never share an id');
  assert.equal('normal' in saved[0], false, 'no normal until one is saved');

  // A saved normal is kept as one entry per jack, cleaned the same way as a patch
  await app.post('/panels', [{ id: 'a', name: 'A', jacks: [{ patch: { dir: 'out', port: 6 } }, {}, {}], normal: [{ dir: 'out', port: 6 }, { dir: 'nowhere', port: 1 }] }]);
  assert.deepEqual(app.file('panels.json')[0].normal, [{ dir: 'out', port: 6 }, null, null]);
  // A router port's own jack, a position with no jack, and the layout are kept; anything else about them is dropped
  await app.post('/panels', [{ id: 'a', name: 'A', row: 24, block: 4.5, jacks: [
    { label: 'OUT-7', to: 'ignored', patch: { dir: 'out', port: 1 }, rtr: { dir: 'out', port: 6 } },
    { label: 'ignored', none: true }, { label: 'L', rtr: { dir: 'up', port: 1 }, none: 'yes' }] }]);
  assert.deepEqual(app.file('panels.json')[0], { id: 'a', name: 'A', place: '', jacks: [
    { label: 'OUT-7', to: '', patch: null, rtr: { dir: 'out', port: 6 } },
    { label: '', to: '', patch: null, none: true }, { label: 'L', to: '', patch: null }], row: 24 });
  await app.post('/panels', saved);
  assert.equal(saved[1].name, 'Patch panel');
  assert.deepEqual((await app.feed()).panels[0].jacks[0].patch, { dir: 'out', port: 6 });

  r = await app.post('/auth/pin', { pin: '482915' });
  const cookie = r.cookie;
  r = await app.post('/panels', []);
  assert.equal(r.status, 401, 'no PIN, no save');
  assert.equal(app.file('panels.json').length, 3);
  r = await app.post('/panels', [], { cookie });
  assert.equal(r.status, 204);
  assert.deepEqual(app.file('panels.json'), []);
  assert.deepEqual(app.rtr.state.writes, [], 'recording patches must not send anything to the router');
});

test('renaming switcher inputs: only names, only real inputs, only for an engineer', async t => {
  const app = await startApp();
  t.after(app.stop);
  const sw = (port, from, to) => ({ dir: 'in', port, from, to });

  let r = await app.post('/labels', { dev: 'sw', changes: [sw(1, 'Camera 1', 'Wide')] });
  assert.equal(r.status, 422, 'no PIN set: refused');
  r = await app.post('/auth/pin', { pin: '482915' });
  const cookie = r.cookie;
  r = await app.post('/labels', { dev: 'sw', changes: [sw(1, 'Camera 1', 'Wide')] });
  assert.equal(r.status, 401, 'PIN set, not signed in: refused');
  assert.deepEqual(app.atemCalls(), [], 'nothing reached the switcher before an engineer asked');

  r = await app.post('/labels', { dev: 'sw', changes: [
    sw(1, 'Camera 1', 'Wide'),
    sw(3, 'Graphics', 'Lyrics'),
    sw(2, 'not what the switcher says', 'Close'),         // the list is out of date for this input
    sw(4, 'Input 4', 'A name that is far too long'),      // over 20 characters
    sw(5, 'Color Bars', 'Bars'),                          // made by the switcher, not a real input
    sw(0, 'Black', 'Dark'),                               // likewise
    { dir: 'out', port: 1, from: 'PGM out', to: 'Main' }, // outputs cannot be renamed from here
  ] }, { cookie });
  assert.equal(r.status, 200);
  const out = JSON.parse(r.text);
  assert.equal(out.done, 2);
  // Everything else is reported with a reason
  assert.deepEqual(out.failed.map(f => f.port).sort(), [0, 1, 2, 4, 5]);
  assert.deepEqual(app.atemCalls(), [
    { call: 'setInputSettings', props: { longName: 'Wide' }, input: 1 },
    { call: 'setInputSettings', props: { longName: 'Lyrics' }, input: 3 },
  ], 'only the long name is sent, and only for the inputs that passed every check');
  assert.deepEqual(app.rtr.state.writes, [], 'the router was not written to');

  const eng = await app.feed(cookie);
  assert.equal(eng.renames[0].dev, 'sw');
  assert.equal(eng.renames[0].changes.length, 2);

  // A switcher can accept a command and not apply it. That is reported, not counted as done.
  r = await app.post('/labels', { dev: 'sw', changes: [sw(2, 'Camera 2', 'IGNORED name')] }, { cookie });
  const ignored = JSON.parse(r.text);
  assert.equal(ignored.done, 0);
  assert.match(ignored.failed[0].why, /reports "Camera 2" instead/);

  // Undo is the same request the other way round
  r = await app.post('/labels', { dev: 'sw', undo: true, changes: eng.renames[0].changes.map(c => ({ dir: c.dir, port: c.port, from: c.to, to: c.from })) }, { cookie });
  assert.equal(JSON.parse(r.text).done, 2);
  assert.deepEqual(app.atemCalls().slice(-2), [
    { call: 'setInputSettings', props: { longName: 'Camera 1' }, input: 1 },
    { call: 'setInputSettings', props: { longName: 'Graphics' }, input: 3 },
  ]);
  assert.ok(app.atemCalls().every(c => c.call === 'setInputSettings' && Object.keys(c.props).join() === 'longName'), 'nothing but input names was ever sent to the switcher');
});

// A pretend HyperDeck. Like the real one, it sends a slot update for every second of recording to anyone who asked to
// be told about slot changes, and answers "slot info" with the time left at that moment.
function pretendDeck() {
  const said = [], socks = new Set();
  let status = 'record';
  let left = 5990;   // seconds of recording left; stays inside one minute for the length of the test
  const server = require('net').createServer(sock => {
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    sock.on('error', () => {});
    sock.write('500 connection info:\r\nprotocol version: 1.19\r\nmodel: Pretend Deck\r\n\r\n');
    let buf = '', ticking = null;
    sock.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        said.push(line);
        if (line === 'device info') sock.write('204 device info:\r\nprotocol version: 1.19\r\nmodel: Pretend Deck\r\nname: REC-A\r\n\r\n');
        else if (line === 'transport info') sock.write('208 transport info:\r\nstatus: ' + status + '\r\nslot name: ssd1\r\nclip id: 1\r\nvideo format: 1080p5994\r\n\r\n');
        else if (line === 'slot info') sock.write('202 slot info:\r\nslot id: 1\r\nrecording time: ' + (left--) + '\r\nremaining size: 900000000000\r\ntotal size: 1000000000000\r\n\r\n');
        else if (/^notify:/.test(line)) {
          sock.write('200 ok\r\n');
          if (/slot: true/.test(line) && !ticking) ticking = setInterval(() => sock.write('502 slot info:\r\nslot id: 1\r\nrecording time: ' + (left--) + '\r\n\r\n'), 40);
        }
      }
    });
    sock.on('close', () => clearInterval(ticking));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port, said,
    // The recording stops: everyone who asked to be told about transport changes is told
    stop: () => { status = 'stopped'; socks.forEach(s => s.write('508 transport info:\r\nstatus: stopped\r\n\r\n')); },
    close: () => new Promise(r => { socks.forEach(s => s.destroy()); server.close(r); }),
  })));
}
// Every state the live feed sends in a stretch of time
function feedFor(base, ms) {
  return new Promise(resolve => {
    const got = [];
    let text = '';
    const req = require('http').get(base + '/events', res => res.on('data', d => {
      text += d;
      let i;
      while ((i = text.indexOf('\n\n')) >= 0) { const m = /^data: (.*)$/m.exec(text.slice(0, i)); text = text.slice(i + 2); if (m) got.push(JSON.parse(m[1])); }
    }));
    req.on('error', () => {});
    setTimeout(() => { req.destroy(); resolve(got); }, ms);
  });
}

test('a recorder counting down its time left does not redraw every screen each second', async t => {
  const rec = await pretendDeck();
  const app = await startApp({ decks: [{ id: 'rec-1', place: 'Rack', ip: '127.0.0.1:' + rec.port, feed: 4, returns: [6] }], env: { VENUE_DECK_ASK_MS: '60' } });
  t.after(async () => { await app.stop(); await rec.close(); });

  // It asks to be told about transport changes, not slot changes, and never sends a command that changes the recorder
  const start = Date.now();
  while (!rec.said.some(l => l === 'slot info') && Date.now() - start < 5000) await new Promise(r => setTimeout(r, 50));
  const notify = rec.said.filter(l => /^notify/.test(l));
  assert.deepEqual(notify, ['notify: transport: true']);
  assert.deepEqual([...new Set(rec.said)].sort(), ['device info', 'notify: transport: true', 'slot info', 'transport info']);

  // Asked for the time left many times over, the app still has nothing new to tell the screens
  const quiet = await feedFor(app.base, 1200);
  assert.ok(rec.said.filter(l => l === 'slot info').length > 8, 'the time left was asked for throughout');
  assert.equal(quiet.length, 1, 'only the state sent on connecting; ' + quiet.length + ' were sent');
  const d = quiet[0].decks[0];
  assert.equal(d.status, 'record');
  assert.ok(d.remainSec <= 5990 && d.remainSec > 5940, 'the time left is still passed on: ' + d.remainSec);

  // A real change, such as the recording stopping, is told at once
  const waiting = feedFor(app.base, 700);
  await new Promise(r => setTimeout(r, 150));
  rec.stop();
  const after = await waiting;
  assert.equal(after[after.length - 1].decks[0].status, 'stopped');
  assert.equal(after.length, 2);
});

test('a link from one room switcher into another is saved, replaced and removed', async t => {
  const app = await startApp({ rooms: [{ id: 'a', place: 'Hall' }, { id: 'b', place: 'Hall' }] });
  t.after(app.stop);
  const set = body => app.post('/devices', { action: 'room-feed', ...body });

  assert.deepEqual((await app.feed()).roomLinks, []);
  let r = await set({ id: 'a', input: 2, from: 'b', out: 1 });
  assert.equal(r.status < 300, true, r.text);
  assert.deepEqual(app.file('venue.json').roomLinks, [{ from: 'b', out: 1, to: 'a', input: 2 }]);
  await new Promise(done => setTimeout(done, 300));   // the feed gathers changes for a moment before sending
  assert.deepEqual((await app.feed()).roomLinks, [{ from: 'b', out: 1, to: 'a', input: 2 }]);

  // An input has one cable: setting it again replaces the link, and another input adds one
  await set({ id: 'a', input: 2, from: 'b', out: 0 });
  await set({ id: 'a', input: 3, from: 'b', out: 1 });
  assert.deepEqual(app.file('venue.json').roomLinks, [{ from: 'b', out: 0, to: 'a', input: 2 }, { from: 'b', out: 1, to: 'a', input: 3 }]);

  // Nothing is saved for a switcher feeding itself, one that is not listed, or a missing input or output
  for (const bad of [{ id: 'a', input: 2, from: 'a', out: 0 }, { id: 'a', input: 2, from: 'nobody', out: 0 }, { id: 'a', input: '', from: 'b', out: 0 }, { id: 'a', input: 4, from: 'b', out: '' }, { id: 'nobody', input: 1, from: 'b', out: 0 }]) {
    r = await set(bad);
    assert.equal(r.status >= 400, true, JSON.stringify(bad));
  }
  assert.equal(app.file('venue.json').roomLinks.length, 2);

  await set({ id: 'a', input: 2, from: null });
  assert.deepEqual(app.file('venue.json').roomLinks, [{ from: 'b', out: 1, to: 'a', input: 3 }]);

  // Taking a switcher out of the list takes its links with it
  r = await app.post('/devices', { action: 'remove', id: 'b' });
  assert.equal(r.status < 300, true, r.text);
  assert.deepEqual(app.file('venue.json').roomLinks, []);
});

// A pretend Magewell unit. It answers "ping" and the picture question to anyone, and everything else only to a session
// that signed in with the right name and the MD5 of the right password, as the real unit does. It keeps a list of
// every method it was asked for.
function pretendMagewell(kind, { user = 'Admin', password = 'right-one' } = {}) {
  const asked = [], sessions = new Set();
  const md5 = require('crypto').createHash('md5').update(password).digest('hex');
  let n = 0;
  const server = require('http').createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), m = u.searchParams.get('method');
    if (u.pathname === '/') { res.setHeader('Server', 'Magewell Embedded HTTP Server'); res.end('<title>Pro Convert</title>'); return; }
    asked.push(m);
    const sid = (/sid=([\w-]+)/.exec(req.headers.cookie || '') || [])[1];
    const send = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (m === 'ping') return send({ status: 0 });
    if (m === 'get-signal-info') return send({ status: 0, 'video-info': { width: 1920, height: 1080, scan: 'progressive', 'field-rate': 5994 } });
    if (m === 'login') {
      if (u.searchParams.get('id') !== user || u.searchParams.get('pass') !== md5) return send({ status: 36 });
      const s = 'session' + (++n) + 'abcdefgh'; sessions.add(s); res.setHeader('Set-Cookie', 'sid=' + s + '; path=/'); return send({ status: 0 });
    }
    if (!sessions.has(sid)) return send({ status: 37 });
    if (m === 'get-summary-info') return send(kind === 'encoder'
      ? { status: 0, device: { name: 'ENC-ONE', model: 'SDI TX', 'fw-version': '1.1.72', 'input-state': 'locked' }, ndi: { name: 'TX-A', enabled: true, 'num-clients': 2 } }
      : { status: 0, device: { name: 'Pro Convert', model: 'NDI to HDMI', 'fw-version': '1.1.157' }, ndi: { name: 'CH-3', connected: true } });
    if (m === 'get-channel') return kind === 'decoder' ? send({ status: 0, name: 'CH-3', 'ndi-name': false }) : send({ status: 9 });
    // The preset's address carries a sign-in of its own and names the encoder only after the "?"
    if (m === 'list-channels') return kind === 'decoder' ? send({ status: 0, channels: [{ name: 'CH-1', url: 'rtsp://10.0.0.9/a' }, { name: 'CH-3', url: 'ndi://viewer:stream-secret@10.0.0.7:5961?name=ENC-ONE (TX-A)' }] }) : send({ status: 9 });
    send({ status: 9 });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port, asked,
    forget: () => sessions.clear(),   // the unit drops every session, as it does when it restarts
    close: () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }),
  })));
}

test('the app signs in to Magewell units, only reads, and keeps the sign-in to itself', async t => {
  const enc = await pretendMagewell('encoder'), dec = await pretendMagewell('decoder');
  const app = await startApp({ env: { VENUE_MW_POLL_MS: '120' }, ndis: [
    { id: 'ndi-1', place: 'Rack', name: '', ip: '127.0.0.1:' + enc.port, feed: 6 },
    { id: 'ndi-2', place: 'Lobby', name: 'Lobby decoder', ip: '127.0.0.1:' + dec.port },
  ] });
  t.after(async () => { await app.stop(); await enc.close(); await dec.close(); });
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const until = async check => { for (let i = 0; i < 60; i++) { const f = await app.feed(); if (check(f)) return f; await wait(100); } throw new Error('the feed never showed it'); };

  // No sign-in saved: status only, and the units are asked nothing that needs one
  let f = await until(x => x.ndis.every(n => n.up));
  assert.equal(f.mwSignIn, false);
  assert.deepEqual(f.ndis.map(n => [n.signIn, n.kind, n.ndiName, n.source]), [['off', null, '', ''], ['off', null, '', '']]);
  assert.deepEqual([...new Set(enc.asked.concat(dec.asked))].sort(), ['get-signal-info', 'ping']);

  // A wrong password is refused, said so, and not tried again
  let r = await app.post('/magewell-auth', { user: 'Admin', password: 'wrong-one' });
  assert.equal(r.status, 204);
  f = await until(x => x.ndis.every(n => n.signIn === 'failed'));
  assert.equal(f.mwSignIn, true);
  await wait(600);
  assert.equal(enc.asked.filter(m => m === 'login').length, 1, 'one refused sign-in, then no more');
  assert.equal(dec.asked.filter(m => m === 'login').length, 1);

  // The right one: kind, model, NDI name and, for the decoder, what it is showing
  r = await app.post('/magewell-auth', { user: 'Admin', password: 'right-one' });
  assert.equal(r.status, 204);
  f = await until(x => x.ndis.every(n => n.signIn === 'ok'));
  f = await until(x => x.ndis[1].from === 'ndi-1');
  assert.deepEqual(f.ndis.map(n => [n.kind, n.model, n.unit, n.fw, n.ndiName, n.source, n.sourceNdi, n.feed, n.from]), [
    ['encoder', 'Pro Convert SDI TX', 'ENC-ONE', '1.1.72', 'TX-A', '', null, 6, null],
    // A unit never given a name reports its family name, which is not kept as a name
    ['decoder', 'Pro Convert NDI to HDMI', '', '1.1.157', 'CH-3', 'CH-3', false, null, 'ndi-1'],
  ]);
  // The decoder shows a preset; the preset's address names the encoder, so the two are tied. What is kept of the
  // address has its own sign-in and everything after the "?" taken off.
  assert.equal(f.ndis[1].presetUrl, 'ndi://10.0.0.7:5961');

  // A unit that forgets the session is signed in to again, without fuss
  const before = dec.asked.filter(m => m === 'login').length;
  dec.forget();
  await wait(500);
  assert.equal(dec.asked.filter(m => m === 'login').length, before + 1);
  assert.equal((await app.feed()).ndis[1].signIn, 'ok');

  // Only ever asked, never told: nothing that sets, selects, adds or removes
  assert.deepEqual([...new Set(enc.asked)].sort(), ['get-signal-info', 'get-summary-info', 'login', 'ping']);
  assert.deepEqual([...new Set(dec.asked)].sort(), ['get-channel', 'get-signal-info', 'get-summary-info', 'list-channels', 'login', 'ping']);

  // The password is nowhere: not in the saved file, not in the feed, not in the log
  const saved = fs.readFileSync(path.join(app.dir, 'magewell-auth.json'), 'utf8');
  const hash = require('crypto').createHash('md5').update('right-one').digest('hex');
  assert.deepEqual(JSON.parse(saved), { user: 'Admin', hash });
  for (const [where, text] of [['the file', saved], ['the feed', JSON.stringify(await app.feed())], ['the log', app.log()], ['venue.json', JSON.stringify(app.file('venue.json'))]]) {
    assert.ok(!text.includes('right-one') && !text.includes('wrong-one'), 'a password is in ' + where);
    assert.ok(!text.includes('stream-secret') && !text.includes('viewer:'), 'the sign-in inside a preset address is in ' + where);
    if (where !== 'the file') assert.ok(!text.includes(hash), 'the hash is in ' + where);
  }

  // Which router output feeds an encoder is saved with the unit
  r = await app.post('/devices', { action: 'ndi-feed', id: 'ndi-1', feed: 5 });
  assert.equal(r.status < 300, true, r.text);
  assert.equal(app.file('venue.json').ndis[0].feed, 5);
  r = await app.post('/devices', { action: 'ndi-feed', id: 'ndi-1', feed: 'lots' });
  assert.equal(r.status >= 400, true);

  // Missing halves are refused; both empty removes the sign-in and the units go back to status only
  assert.equal((await app.post('/magewell-auth', { user: 'Admin', password: '' })).status, 400);
  assert.equal((await app.post('/magewell-auth', { user: '', password: 'x' })).status, 400);
  assert.equal((await app.post('/magewell-auth', { user: '', password: '' })).status, 204);
  f = await until(x => x.ndis.every(n => n.signIn === 'off'));
  assert.equal(f.mwSignIn, false);
  assert.equal(fs.existsSync(path.join(app.dir, 'magewell-auth.json')), false);
  assert.deepEqual(f.ndis.map(n => [n.kind, n.unit, n.ndiName, n.source, n.presetUrl, n.from]), [[null, '', '', '', '', null], [null, '', '', '', '', null]]);

  // With a PIN set, saving a sign-in needs it
  await app.post('/auth/pin', { pin: '482915' });
  assert.equal((await app.post('/magewell-auth', { user: 'Admin', password: 'right-one' })).status, 401);
});

test('the app asks once whether there is a newer version, reports it, and can be told not to ask', async t => {
  // A pretend GitHub: the latest release of the project, with an installer for each kind of computer
  const asked = [];
  let tag = 'v99.2.0';
  const hub = require('http').createServer((req, res) => {
    asked.push({ url: req.url, agent: req.headers['user-agent'], cookie: req.headers.cookie || '', body: req.method });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ tag_name: tag, draft: false, prerelease: false, html_url: 'https://github.com/willcgage/venue-router/releases/tag/' + tag,
      body: 'Faster things.\r\n\r\n- First change\n* Second change\n\n## A heading\n**Full Changelog**: https://github.com/x/y/compare/a...b\nhttps://example.com/only-a-link\n<script>x</script>', assets: [
      { name: 'VenueRouter-99.2.0-windows-x64-setup.exe', size: 123, digest: 'sha256:' + 'ab'.repeat(32), browser_download_url: 'https://github.com/willcgage/venue-router/releases/download/' + tag + '/VenueRouter-99.2.0-windows-x64-setup.exe' },
      { name: 'VenueRouter-99.2.0-mac-arm64.pkg', size: 124, digest: 'sha256:' + 'cd'.repeat(32), browser_download_url: 'https://github.com/willcgage/venue-router/releases/download/' + tag + '/VenueRouter-99.2.0-mac-arm64.pkg' },
      { name: 'VenueRouter-99.2.0-mac-x64.pkg', size: 125, digest: 'sha256:' + 'ef'.repeat(32), browser_download_url: 'https://github.com/willcgage/venue-router/releases/download/' + tag + '/VenueRouter-99.2.0-mac-x64.pkg' },
      { name: 'evil.exe', size: 1, digest: 'sha256:' + '00'.repeat(32), browser_download_url: 'https://example.com/evil.exe' },
    ] }));
  });
  await new Promise(done => hub.listen(0, '127.0.0.1', done));
  const app = await startApp({ env: { VENUE_UPDATE_URL: 'http://127.0.0.1:' + hub.address().port + '/latest', VENUE_UPDATE_DELAY_MS: '100' } });
  t.after(async () => { await app.stop(); await new Promise(done => hub.close(done)); });
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const state = async () => JSON.parse((await app.get('/update')).text);

  for (let i = 0; i < 40 && !(await state()).latest; i++) await wait(100);
  let u = await state();
  assert.equal(u.latest, '99.2.0');
  assert.equal(u.newer, true);
  assert.equal(u.off, false);
  assert.equal(u.url, 'https://github.com/willcgage/venue-router/releases/tag/v99.2.0');
  // The installer offered is the one for this kind of computer, from the project's own releases, with its SHA-256
  // There is no installer for Linux, so there none is offered and the newer version is only reported
  if (process.platform === 'win32' || process.platform === 'darwin') {
    assert.match(u.asset.name, process.platform === 'win32' ? /windows-x64-setup\.exe$/ : /\.pkg$/);
    assert.match(u.asset.url, /^https:\/\/github\.com\/willcgage\/venue-router\/releases\/download\//);
    assert.match(u.asset.sha256, /^[0-9a-f]{64}$/);
  } else assert.equal(u.asset, null);
  // What the new version changes comes as plain lines: list marks and headings dropped, links alone and GitHub's own footer left out
  assert.deepEqual(u.notes, ['Faster things.', 'First change', 'Second change', 'A heading', '<script>x</script>']);
  // The feed tells every page, without the installer details
  await wait(300);   // the feed gathers changes for a moment before sending
  const f = await app.feed();
  assert.deepEqual([f.update.latest, f.update.newer, 'asset' in f.update], ['99.2.0', true, false]);
  assert.deepEqual(f.update.notes, u.notes);

  // What changed in the versions already installed, newest first and never ahead of the version that is running
  const rn = JSON.parse((await app.get('/release-notes')).text);
  assert.equal(rn.version, require('../package.json').version);
  assert.equal(rn.notes[0].version, rn.version);
  assert.ok(rn.notes.length > 5 && rn.notes.every(n => n.summary && n.changes.length));

  // What was sent: one plain read, named only "venue-router", carrying nothing about this venue
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].url, asked[0].agent, asked[0].cookie, asked[0].body], ['/latest', 'venue-router', '', 'GET']);

  // Asking again is allowed, but not more than once a minute
  tag = 'v0.0.1';
  let r = await app.post('/update/check', {});
  assert.equal(JSON.parse(r.text).newer, false, 'an older release is not an update');
  assert.equal(asked.length, 2);
  r = await app.post('/update/check', {});
  assert.equal(asked.length, 2, 'the second ask within a minute goes nowhere');

  // Turned off: nothing more is asked, and what was known is dropped
  await app.post('/prefs', { hideRooms: [], hideFloor: false, hideGear: false, noUpdateCheck: true });
  u = await state();
  assert.deepEqual([u.off, u.latest, u.newer, u.asset], [true, '', false, null]);
  assert.equal(app.file('prefs.json').noUpdateCheck, true);
});

test('with the check switched off from outside, nothing is asked at all', async t => {
  const app = await startApp();
  t.after(app.stop);
  const u = JSON.parse((await app.get('/update')).text);
  assert.deepEqual([u.off, u.latest, u.checked], [true, '', null]);
  assert.equal(JSON.parse((await app.post('/update/check', {})).text).checked, null);
});

test('the list of rooms is saved tidied, and everyone is sent it', async t => {
  const app = await startApp();
  t.after(app.stop);
  const r = await app.post('/prefs', { hideRooms: [], hideFloor: false, hideGear: false, roomNames: ['  Main   hall ', 'main hall', '', 7, 'Rack room', 'x'.repeat(90)] });
  assert.equal(r.status, 204);
  const saved = app.file('prefs.json').roomNames;
  assert.deepEqual(saved.slice(0, 2), ['Main hall', 'Rack room']);
  assert.equal(saved.length, 3);
  assert.equal(saved[2].length, 60);
  await new Promise(done => setTimeout(done, 300));
  assert.deepEqual((await app.feed()).prefs.roomNames.slice(0, 2), ['Main hall', 'Rack room']);
});

test('the router is asked if it is still there, and a silent connection is made again', async t => {
  const app = await startApp({ env: { VENUE_HUB_PING_MS: '150', VENUE_HUB_PING_WAIT_MS: '200' } });
  t.after(app.stop);
  const until = async (what, ok) => { for (let i = 0; i < 60; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };
  await until('the router was never asked', () => app.rtr.state.pings >= 2);
  // The question is not a change: nothing but PING was sent, and the connection stayed as it was
  assert.deepEqual(app.rtr.state.writes, []);
  const before = app.rtr.state.connects;
  await new Promise(r => setTimeout(r, 600));
  assert.equal(app.rtr.state.connects, before, 'an answering router is not dropped');
  // The router stops answering without closing the connection
  app.rtr.state.silent = true;
  await until('the silent connection was never dropped', () => app.rtr.state.connects > before);
  app.rtr.state.silent = false;
  const pings = app.rtr.state.pings;
  await until('the new connection was never asked', () => app.rtr.state.pings > pings);
  // The screens are told a moment after the connection is back, so wait for that and not for one reading
  let back = false;
  for (let i = 0; i < 60 && !back; i++) { back = (await app.feed()).conn.rtr === true; if (!back) await new Promise(r => setTimeout(r, 100)); }
  assert.equal(back, true, 'the router is shown as connected again');
});

test('one router output can be recorded on both inputs of a monitor', async t => {
  // Nothing answers at this address: the monitor is only a record here
  const app = await startApp({ mons: [{ id: 'mon-1', place: 'Booth', ip: '127.0.0.1:9', feeds: [] }] });
  t.after(app.stop);
  const link = body => app.post('/devices', { action: 'mon-link', id: 'mon-1', ...body });
  const feeds = () => app.file('venue.json').mons[0].feeds;
  for (const port of [5, 5, 6]) assert.equal((await link({ op: 'add', port })).status < 300, true);
  assert.deepEqual(feeds(), [5, 5, 6]);
  // Taking it off one input leaves the other
  await link({ op: 'rm', port: 5, idx: 0 });
  assert.deepEqual(feeds(), [5, 6]);
  await link({ op: 'add', port: 6 });
  // With no input named, or one that does not hold that output, the last one on that output goes
  await link({ op: 'rm', port: 6 });
  assert.deepEqual(feeds(), [5, 6]);
  await link({ op: 'rm', port: 6, idx: 0 });
  assert.deepEqual(feeds(), [5]);
  // The list has an end
  for (let i = 0; i < 7; i++) await link({ op: 'add', port: 5 });
  assert.equal((await link({ op: 'add', port: 5 })).status >= 400, true);
  assert.equal(feeds().length, 8);
});

test('the tray icon never asks a menu item whether it is visible', () => {
  // A menu item reads as not visible whenever the menu is closed, so "Check for updates" said the update could not be installed
  const tray = require('fs').readFileSync(require('path').join(__dirname, '..', 'deploy', 'windows', 'tray.ps1'), 'utf8');
  assert.equal(/\$(install|check|open|quit)\.Visible/.test(tray), false);
  assert.match(tray, /\$s\.newer -and \$script:canInstall\) \{ Install-Update \}/);
});

test('a monitor that hangs up at once is refusing the connection, not simply not answering', async t => {
  const net = require('net');
  const listen = onConn => new Promise(r => { const s = net.createServer(onConn); s.listen(0, '127.0.0.1', () => r(s)); });
  // One takes the connection and drops it, one talks, and one is not there at all
  const busy = await listen(c => c.destroy());
  const well = await listen(c => { c.on('error', () => {}); c.write('SMARTVIEW DEVICE:\nModel: Pretend Monitor\nName: MON-OK\nMonitors: 2\n\nMONITOR A:\nBrightness: 200\nScopeMode: WaveformLuma\n\nMONITOR B:\nScopeMode: AudioDbvu\nAudioChannel: 1\n\n'); });
  const gone = await listen(() => {});
  const gonePort = gone.address().port;
  await new Promise(r => gone.close(r));
  const at = s => '127.0.0.1:' + s.address().port;
  const app = await startApp({ mons: [{ id: 'mon-busy', place: 'Booth', ip: at(busy), feeds: [] }, { id: 'mon-ok', place: 'Booth', ip: at(well), feeds: [] },
    { id: 'mon-gone', place: 'Booth', ip: '127.0.0.1:' + gonePort, feeds: [] }], env: { VENUE_SMARTVIEW_HOLD_MS: '300', VENUE_SMARTVIEW_RETRY_MS: '150' } });
  t.after(async () => { await app.stop(); busy.close(); well.close(); });

  let mons = {};
  for (let i = 0; i < 40; i++) {
    (await app.feed()).mons.forEach(m => { mons[m.id] = m; });
    if (mons['mon-ok'].up && mons['mon-busy'].refusing) break;
    await new Promise(r => setTimeout(r, 150));
  }
  assert.deepEqual([mons['mon-busy'].up, mons['mon-busy'].refusing], [false, true], 'taken and dropped: refusing');
  assert.deepEqual([mons['mon-ok'].up, mons['mon-ok'].refusing, mons['mon-ok'].name], [true, false, 'MON-OK']);
  assert.deepEqual([mons['mon-gone'].up, mons['mon-gone'].refusing], [false, false], 'nothing there: not answering');
  // A unit with two screens says what each one is showing
  for (let i = 0; i < 20 && (mons['mon-ok'].scopes || []).length < 2; i++) { await new Promise(r => setTimeout(r, 100)); (await app.feed()).mons.forEach(m => { mons[m.id] = m; }); }
  assert.deepEqual(mons['mon-ok'].scopes, [{ mode: 'WaveformLuma', audio: null }, { mode: 'AudioDbvu', audio: 1 }]);
  assert.equal(mons['mon-ok'].brightness, 200);
  assert.deepEqual(mons['mon-busy'].scopes, []);
  // It is never shown as connected between tries
  for (let i = 0; i < 6; i++) { assert.equal((await app.feed()).mons.filter(m => m.id === 'mon-busy')[0].up, false); await new Promise(r => setTimeout(r, 60)); }
});

test('the router says who locked an output, which outputs wait for Take, and when no router is attached', async t => {
  const app = await startApp();
  t.after(app.stop);
  const until = async (what, ok) => { for (let i = 0; i < 40; i++) { const f = await app.feed(); if (ok(f)) return f; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };
  app.rtr.send('VIDEO OUTPUT LOCKS:\n0 O\n1 L\n2 U\n\nTAKE MODE:\n0 true\n1 false\n\n');
  const f = await until('the locks never arrived', x => x.rtr.lock[1] === true && x.rtr.take[0] === true);
  assert.deepEqual([f.rtr.lock.slice(0, 3), f.rtr.own.slice(0, 3)], [[true, true, false], [true, false, false]]);
  assert.deepEqual(f.rtr.take.slice(0, 2), [true, false]);
  assert.equal(f.rtr.present, true);
  app.rtr.send('VIDEOHUB DEVICE:\nDevice present: false\n\n');
  await until('"no router attached" never arrived', x => x.rtr.present === false);
  app.rtr.send('VIDEOHUB DEVICE:\nDevice present: needs_update\n\n');
  await until('"needs an update" never arrived', x => x.rtr.present === 'update');
});

test('a recorder that is full says so, one that answers reports its card, and a silent one is connected to again', async t => {
  const net = require('net');
  const listen = onConn => new Promise(r => { const s = net.createServer(onConn); s.listen(0, '127.0.0.1', () => r(s)); });
  const at = s => '127.0.0.1:' + s.address().port;
  // Too many things connected already: it says so and hangs up
  const full = await listen(c => { c.on('error', () => {}); c.end('120 connection failed\r\n'); });
  // One that answers every question, until told to go quiet
  const well = { connects: 0, quiet: false, asked: [] };
  const wellServer = await listen(c => {
    well.connects++;
    c.on('error', () => {});
    c.write('500 connection info:\r\nprotocol version: 1.11\r\nmodel: Pretend Deck\r\n\r\n');
    let buf = '';
    c.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const q = buf.slice(0, i); buf = buf.slice(i + 2);
        well.asked.push(q.split(':')[0]);
        if (well.quiet) continue;
        if (q === 'slot info') c.write('202 slot info:\r\nslot id: 1\r\nslot name: SD 1\r\nstatus: error\r\nrecording time: 600\r\nblocked: true\r\nremaining size: 1000\r\ntotal size: 2000\r\n\r\n');
        else if (q === 'transport info') c.write('208 transport info:\r\nstatus: stopped\r\nslot name: SD 1\r\nclip id: none\r\nreference locked: false\r\n\r\n');
        else if (q === 'device info') c.write('204 device info:\r\nprotocol version: 1.11\r\nmodel: Pretend Deck\r\nname: DECK-OK\r\n\r\n');
        else c.write('200 ok\r\n');
      }
    });
  });
  const app = await startApp({ decks: [{ id: 'deck-full', place: 'Rack', ip: at(full), feed: null, returns: [] }, { id: 'deck-ok', place: 'Rack', ip: at(wellServer), feed: null, returns: [] }],
    env: { VENUE_DECK_ASK_MS: '150', VENUE_DECK_RETRY_MS: '150' } });
  t.after(async () => { await app.stop(); full.close(); wellServer.close(); });
  const until = async (what, ok) => { for (let i = 0; i < 60; i++) { const d = {}; (await app.feed()).decks.forEach(k => { d[k.id] = k; }); if (ok(d)) return d; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };

  const d = await until('the recorders never reported', x => x['deck-ok'].card === 'error' && x['deck-full'].refusing);
  assert.deepEqual([d['deck-full'].up, d['deck-full'].refusing], [false, true]);
  assert.deepEqual([d['deck-ok'].up, d['deck-ok'].refusing, d['deck-ok'].name], [true, false, 'DECK-OK']);
  assert.deepEqual([d['deck-ok'].card, d['deck-ok'].blocked, d['deck-ok'].refLocked], ['error', true, false]);
  // Only questions were ever sent
  assert.deepEqual([...new Set(well.asked)].sort(), ['device info', 'notify', 'slot info', 'transport info']);
  // An answering recorder is left alone; one that goes quiet without closing is connected to again
  const before = well.connects;
  await new Promise(r => setTimeout(r, 700));
  assert.equal(well.connects, before);
  well.quiet = true;
  for (let i = 0; i < 60 && well.connects === before; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(well.connects > before, true, 'the silent connection was dropped and made again');
  well.quiet = false;
});

test('an Engineer can restart a recorder, and one that is recording needs that confirmed', async t => {
  const net = require('net');
  const deckState = { status: 'stopped', got: [] };
  const server = await new Promise(r => { const s = net.createServer(c => {
    c.on('error', () => {});
    c.write('500 connection info:\r\nprotocol version: 1.11\r\nmodel: Pretend Deck\r\n\r\n');
    let buf = '';
    c.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const q = buf.slice(0, i); buf = buf.slice(i + 2);
        deckState.got.push(q);
        if (q === 'transport info') c.write('208 transport info:\r\nstatus: ' + deckState.status + '\r\nclip id: none\r\n\r\n');
        else if (q === 'device info') c.write('204 device info:\r\nmodel: Pretend Deck\r\nname: DECK-R\r\n\r\n');
        else if (q === 'slot info') c.write('202 slot info:\r\nslot name: SD 1\r\nstatus: mounted\r\n\r\n');
        else c.write('200 ok\r\n');
      }
    });
  }); s.listen(0, '127.0.0.1', () => r(s)); });
  const app = await startApp({ decks: [{ id: 'rec-1', place: 'Rack', ip: '127.0.0.1:' + server.address().port, feed: null, returns: [] }], env: { VENUE_DECK_ASK_MS: '150' } });
  t.after(async () => { await app.stop(); server.close(); });
  const until = async (what, ok) => { for (let i = 0; i < 50; i++) { const f = await app.feed(); if (ok(f.decks[0])) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };
  const sent = () => deckState.got.filter(q => q === 'reboot').length;
  await until('the recorder never answered', k => k.up && k.name === 'DECK-R');

  // Without a PIN set there is no way to tell an Engineer from anyone else, so it is refused
  let r = await app.post('/devices', { action: 'deck-reboot', id: 'rec-1' });
  assert.equal(r.status >= 400, true);
  r = await app.post('/auth/pin', { pin: '482915' });
  const cookie = r.cookie;
  // Someone who has not entered the PIN is refused
  r = await app.post('/devices', { action: 'deck-reboot', id: 'rec-1' });
  assert.equal(r.status >= 400, true);
  assert.equal(sent(), 0, 'nothing reached the recorder');

  // Recording: refused until that is confirmed
  deckState.status = 'record';
  await until('recording never showed', k => k.status === 'record');
  r = await app.post('/devices', { action: 'deck-reboot', id: 'rec-1' }, { cookie });
  assert.equal(r.status >= 400, true);
  assert.match(r.text, /is recording/);
  assert.equal(sent(), 0, 'a recording recorder is not restarted without the confirmation');
  r = await app.post('/devices', { action: 'deck-reboot', id: 'rec-1', recording: true }, { cookie });
  assert.equal(r.status < 300, true);
  for (let i = 0; i < 30 && sent() < 1; i++) await new Promise(x => setTimeout(x, 50));
  assert.equal(sent(), 1);

  // Not recording: one request, no extra confirmation needed
  deckState.status = 'stopped';
  await until('stopped never showed', k => k.status === 'stopped');
  r = await app.post('/devices', { action: 'deck-reboot', id: 'rec-1' }, { cookie });
  assert.equal(r.status < 300, true);
  for (let i = 0; i < 30 && sent() < 2; i++) await new Promise(x => setTimeout(x, 50));
  assert.equal(sent(), 2);
  // Apart from the restart, only questions were ever sent
  assert.deepEqual([...new Set(deckState.got.map(q => q.split(':')[0]))].sort(), ['device info', 'notify', 'reboot', 'slot info', 'transport info']);
  assert.match(app.log(), /Restart sent to recorder DECK-R while it was recording\./);
});

test('a streaming encoder reports whether the stream is up, and its stream key is never asked for or passed on', async t => {
  const http = require('http');
  const enc = { asked: [], status: 'Streaming' };
  const server = await new Promise(r => { const s = http.createServer((req, res) => {
    enc.asked.push(req.method + ' ' + req.url);
    const send = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/control/api/v1/system/product') send({ deviceName: 'ENC-1', productName: 'Blackmagic Streaming Encoder HD', softwareVersion: '3.4' });
    // A real encoder does not put the key here. This one does, to prove it would go no further
    else if (req.url === '/control/api/v1/livestreams/0') send({ status: enc.status, bitrate: 6000000, effectiveVideoFormat: '1920x1080p30', duration: 125, key: 'SECRET-STREAM-KEY', url: 'rtmp://example.invalid/live' });
    else { res.writeHead(404); res.end(); }
  }); s.listen(0, '127.0.0.1', () => r(s)); });
  const at = '127.0.0.1:' + server.address().port;
  const app = await startApp({ encs: [{ id: 'enc-1', place: 'Rack', ip: at, feed: 6 }], env: { VENUE_ENC_ASK_MS: '150' } });
  t.after(async () => { await app.stop(); server.close(); });
  const until = async (what, ok) => { for (let i = 0; i < 50; i++) { const f = await app.feed(); if (ok(f.encs[0])) return f; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };
  const f = await until('the encoder never reported', e => e.up && e.status === 'Streaming' && e.name === 'ENC-1');
  const e = f.encs[0];
  assert.deepEqual([e.model, e.status, e.bitrate, e.format, e.duration, e.feed], ['Blackmagic Streaming Encoder HD', 'Streaming', 6000000, '1920x1080p30', 125, 6]);
  // Nothing the encoder sent beyond the named fields reaches a browser
  assert.equal(JSON.stringify(f).includes('SECRET-STREAM-KEY'), false);
  assert.equal(JSON.stringify(f).includes('example.invalid'), false);
  enc.status = 'Interrupted';
  await until('the interruption never showed', x => x.status === 'Interrupted');
  // Only the two questions were ever asked, and nothing was sent that changes the encoder
  assert.deepEqual([...new Set(enc.asked)].sort(), ['GET /control/api/v1/livestreams/0', 'GET /control/api/v1/system/product']);
  // Nothing of the key is written to a file either
  assert.equal(JSON.stringify(app.file('venue.json')).includes('SECRET'), false);
  // An address where no streaming encoder answers is not added as one
  const r = await app.post('/devices', { action: 'add', role: 'enc', ip: '10.255.255.1' });
  assert.equal(r.status >= 400, true);
  // The router output that feeds it can be set, and it can be removed
  assert.equal((await app.post('/devices', { action: 'enc-feed', id: 'enc-1', port: 9 })).status < 300, true);
  assert.equal(app.file('venue.json').encs[0].feed, 9);
  assert.equal((await app.post('/devices', { action: 'remove', id: 'enc-1' })).status < 300, true);
  assert.deepEqual(app.file('venue.json').encs, []);
});

test('a Samsung display reports its name and whether it is on, and nothing but a read is ever sent to it', async t => {
  const tv = { power: 'standby', name: 'DISP-A', asked: [] };
  const server = require('node:http').createServer((q, r) => {
    tv.asked.push(q.method + ' ' + q.url);
    r.writeHead(200, { 'Content-Type': 'application/json' });
    r.end(JSON.stringify({ device: { type: 'Samsung SmartTV', name: tv.name, modelName: 'QB00X', PowerState: tv.power, wifiMac: 'aa:bb:cc:dd:ee:ff', id: 'uuid:SECRET-ID' }, name: tv.name }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = '127.0.0.1:' + server.address().port;
  const app = await startApp({ spaces: [{ id: 'lobby', name: 'Lobby', order: [], confirm: false, hidden: false, modes: [] }], disps: [{ id: 'disp-1', place: 'Lobby', name: '', ip: at, from: null, feed: null }], env: { VENUE_DISP_ASK_MS: '150' } });
  t.after(async () => { await app.stop(); server.close(); });
  const until = async (what, ok) => { for (let i = 0; i < 50; i++) { const f = await app.feed(); if (ok(f.disps[0])) return f; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };
  const f = await until('the display never reported', d => d.up && d.power === 'standby');
  assert.deepEqual([f.disps[0].unit, f.disps[0].model, f.disps[0].place], ['DISP-A', 'QB00X', 'Lobby']);
  // Only the named fields are passed on
  assert.equal(JSON.stringify(f).includes('SECRET-ID'), false);
  assert.equal(JSON.stringify(f).includes('aa:bb:cc'), false);
  tv.power = 'on';
  await until('turning on never showed', d => d.power === 'on');
  // A display that was never named reports its family name, which is not taken as a name
  tv.name = 'Samsung QBC Series';
  await until('the family name was taken as a name', d => d.unit === '');
  // What is plugged into it is recorded here: a router output, or nothing
  assert.equal((await app.post('/devices', { action: 'disp-src', id: 'disp-1', src: 'out:9' })).status < 300, true);
  assert.deepEqual([app.file('venue.json').disps[0].feed, app.file('venue.json').disps[0].from], [9, null]);
  assert.equal((await app.post('/devices', { action: 'disp-src', id: 'disp-1', src: 'ndi:ndi-404' })).status >= 400, true, 'a decoder that is not in the list is refused');
  assert.equal((await app.post('/devices', { action: 'disp-src', id: 'disp-1', src: '' })).status < 300, true);
  assert.deepEqual([app.file('venue.json').disps[0].feed, app.file('venue.json').disps[0].from], [null, null]);
  assert.equal((await app.post('/devices', { action: 'disp-name', id: 'disp-1', name: 'Lobby left' })).status < 300, true);
  assert.equal(app.file('venue.json').disps[0].name, 'Lobby left');
  // Every request to the display was the one plain read
  assert.deepEqual([...new Set(tv.asked)], ['GET /api/v2/']);
  assert.equal((await app.post('/devices', { action: 'remove', id: 'disp-1' })).status < 300, true);
  assert.deepEqual(app.file('venue.json').disps, []);
});

test('a display that is on is asked its input, software and serial number, and only ever asked', async t => {
  const tv = { power: 'standby', packets: [] };
  const web = require('node:http').createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ device: { type: 'Samsung SmartTV', name: 'DISP-A', modelName: 'QB00X', PowerState: tv.power } })); });
  await new Promise(r => web.listen(0, '127.0.0.1', r));
  // The control port: answers the way a display does, and keeps every packet it is sent
  const reply = (cmd, data) => { const body = [0xFF, 0x00, data.length + 2, 0x41, cmd, ...data]; return Buffer.from([0xAA, ...body, body.reduce((a, b) => a + b, 0) & 0xFF]); };
  const answers = { 0x14: [0x31], 0x0E: [...Buffer.from('S-TEST-1100.8')], 0x0B: [...Buffer.from('SERIAL12345'), 0, 0] };
  t.after(() => web.close());
  const ctl = require('node:net').createServer(c => { c.on('error', () => {}); let b = Buffer.alloc(0); c.on('data', d => { b = Buffer.concat([b, d]); while (b.length >= 5 && b.length >= b[3] + 5) { const p = b.slice(0, b[3] + 5); b = b.slice(p.length); tv.packets.push([...p]); if (answers[p[1]]) c.write(reply(p[1], answers[p[1]])); } }); });
  await new Promise(r => ctl.listen(0, '127.0.0.1', r));
  const app = await startApp({ disps: [{ id: 'disp-1', place: 'Lobby', name: '', ip: '127.0.0.1:' + web.address().port, from: null, feed: null }], env: { VENUE_DISP_ASK_MS: '150', VENUE_DISP_MDC_MS: '300', VENUE_DISP_MDC_PORT: String(ctl.address().port) } });
  t.after(async () => { await app.stop(); ctl.close(); });
  const until = async (what, ok, feed = app.feed) => { for (let i = 0; i < 60; i++) { const f = await feed(); if (ok(f.disps[0])) return f; await new Promise(r => setTimeout(r, 100)); } assert.fail(what); };
  // In standby a display refuses these questions, so it is not asked at all
  await until('the display never reported', d => d.up && d.power === 'standby');
  await new Promise(r => setTimeout(r, 700));
  assert.equal(tv.packets.length, 0);
  tv.power = 'on';
  const f = await until('the answers never showed', d => d.input === 'HDMI 3' && d.sw === 'S-TEST-1100.8');
  assert.match(f.disps[0].swAt, /^\d{4}-\d\d-\d\dT/);
  // The version is written down so that it is still known when the display is next in standby
  assert.equal(app.file('venue.json').disps[0].sw, 'S-TEST-1100.8');
  tv.power = 'standby';
  const off = await until('standby never showed', d => d.power === 'standby' && d.input === null);
  assert.equal(off.disps[0].sw, 'S-TEST-1100.8');
  // Every packet ever sent was one of the three questions, each with no data: nothing that could change a display
  assert.ok(tv.packets.length >= 3);
  for (const p of tv.packets) { assert.equal(p.length, 5); assert.deepEqual([p[0], p[2], p[3]], [0xAA, 0, 0]); assert.ok([0x14, 0x0E, 0x0B].includes(p[1])); assert.equal(p[4], p[1]); }
  // The serial number is not passed to a screen that has not signed in
  tv.power = 'on';
  await until('the serial number never showed', x => x.serial === 'SERIAL12345');
  const pin = await app.post('/auth/pin', { pin: '482915' });
  assert.equal((await app.feed(pin.cookie)).disps[0].serial, 'SERIAL12345');
  assert.equal('serial' in (await app.feed()).disps[0], false);
});

test('a screen that is not on the network can be recorded, tied to what feeds it, and is never asked anything', async t => {
  const app = await startApp({ spaces: [{ id: 'lobby', name: 'Lobby', order: [], confirm: false, hidden: false, modes: [] }] });
  t.after(() => app.stop());
  const post = b => app.post('/devices', b);
  assert.equal((await post({ action: 'screen-add', kind: 'led', name: '', place: 'Stage' })).status >= 400, true, 'it needs a name');
  assert.equal((await post({ action: 'screen-add', kind: 'led', name: 'Stage wall', place: '' })).status >= 400, true, 'it needs a place');
  assert.equal((await post({ action: 'screen-add', kind: 'hologram', name: 'Stage wall', place: 'Stage' })).status >= 400, true, 'it needs a kind the app knows');
  assert.equal((await post({ action: 'screen-add', kind: 'led', name: 'Stage wall', place: 'Stage' })).status < 300, true);
  let d = app.file('venue.json').disps[0];
  assert.deepEqual([d.id, d.kind, d.name, d.place, d.ip], ['disp-1', 'led', 'Stage wall', 'Stage', '']);
  let f;
  for (let i = 0; i < 30 && !f; i++) { f = (await app.feed()).disps[0]; if (!f) await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual([f.kind, f.up, f.power], ['led', null, null]);
  assert.equal((await post({ action: 'disp-src', id: 'disp-1', src: 'out:9' })).status < 300, true);
  assert.equal((await post({ action: 'disp-kind', id: 'disp-1', kind: 'projector' })).status < 300, true);
  assert.equal((await post({ action: 'disp-name', id: 'disp-1', name: '' })).status >= 400, true, 'its name is all it has, so it cannot be emptied');
  d = app.file('venue.json').disps[0];
  assert.deepEqual([d.kind, d.feed, d.name], ['projector', 9, 'Stage wall']);
  // A second one can be added: having no address is not taken for the same device
  assert.equal((await post({ action: 'screen-add', kind: 'tv', name: 'Green room TV', place: 'Green room' })).status < 300, true);
  assert.equal(app.file('venue.json').disps.length, 2);
  assert.equal(app.log().includes('Display Stage wall'), false, 'nothing is logged as answering or not');
});

test('a screen is changed on the router only where an Engineer has turned that on, and only as far as they allowed', async t => {
  const app = await startApp();
  t.after(() => app.stop());
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const routed = () => app.rtr.state.writes.filter(w => w === 'VIDEO OUTPUT ROUTING').length;
  const before = app.rtr.state.route.slice();
  const go = (b, o) => app.post('/route', Object.assign({ space: 'lobby' }, b), o);
  // Nothing is turned on, so nothing is sent
  let r = await go({ out: 6, src: 9 });
  assert.equal(r.status, 403);
  assert.match(r.text, /not turned on/);
  // The Engineer turns it on for the Lobby, with two sources. Output 3 is one of the outputs that feed the switcher.
  const space = { id: 'lobby', name: 'Lobby', dests: [6, 7, 8, 2], confirm: false, hidden: false, modes: [], live: true, sources: [9, 10, 9] };
  assert.equal((await app.post('/spaces', [space])).status, 204);
  assert.deepEqual(app.file('spaces.json')[0].sources, [9, 10]);
  assert.match((await go({ out: 12, src: 9 })).text, /not in this space/);
  assert.match((await go({ out: 6, src: 11 })).text, /not one an Engineer has allowed/);
  // Listing an output by hand no longer puts it in a Space: only a screen recorded there does
  assert.match((await go({ out: 2, src: 9 })).text, /not in this space/);
  assert.equal((await app.post('/devices', { action: 'screen-add', kind: 'tv', name: 'Tie screen', place: 'Lobby stage' })).status < 300, true);
  const tie = app.file('venue.json').disps.find(d => d.name === 'Tie screen');
  // An output that feeds the switcher cannot also be given a screen: it is one cable
  const clash = await app.post('/devices', { action: 'disp-src', id: tie.id, src: 'out:2' });
  assert.equal(clash.status, 409);
  assert.match(clash.text, /Router out 3 is already recorded as going to the switcher/);
  // A screen carried over from the older setup is shown but not changed until an Engineer has named it
  assert.match((await go({ out: 6, src: 9 })).text, /has not been named yet/);
  for (const d of app.file('venue.json').disps.filter(x => !x.name)) assert.equal((await app.post('/devices', { action: 'disp-name', id: d.id, name: 'Lobby screen ' + d.feed })).status < 300, true);
  assert.equal((await go({ out: '6', src: 9 })).status, 403);
  app.rtr.send('VIDEO OUTPUT LOCKS:\n7 L\n\n');
  await sleep(150);
  assert.equal((await go({ out: 7, src: 9 })).status, 423);
  assert.equal(routed(), 0, 'every refusal happened before anything was sent');
  // The one allowed change goes through, and only that output moves
  assert.equal((await go({ out: 6, src: 9 })).status, 204);
  assert.equal(app.rtr.state.route[6], 9);
  assert.deepEqual(app.rtr.state.route.filter((v, i) => i !== 6), before.filter((v, i) => i !== 6));
  for (let i = 0; i < 30 && (await app.feed()).rtr.route[6] !== 9; i++) await sleep(100);
  assert.equal((await app.feed()).rtr.route[6], 9);
  assert.match(app.log(), /Live change in "Lobby": router output 7 went from input \d+ to input 10/);
  // A router that says no is reported, not hidden
  app.rtr.state.refuseRoutes = true;
  r = await go({ out: 6, src: 10 });
  assert.equal(r.status, 502);
  assert.match(r.text, /refused/);
  app.rtr.state.refuseRoutes = false;

  // A team: a PIN that opens some spaces. Once a team has the space, only that team or an Engineer changes it.
  const digits = () => String(1000 + Math.floor(Math.random() * 9000));
  const engPin = digits();
  const eng = (await app.post('/auth/pin', { pin: engPin })).cookie;
  let pin = digits(); while (pin === engPin) pin = digits();
  let other = digits(); while (other === engPin || other === pin) other = digits();
  const team = (b, o) => app.post('/teams', b, o === undefined ? { cookie: eng } : o);
  assert.equal((await team({ action: 'add', name: 'Kids team', pin, spaces: ['lobby'] }, {})).status, 401, 'only an Engineer makes a team');
  assert.equal((await team({ action: 'add', name: 'Kids team', pin: '12ab' })).status, 422);
  assert.match((await team({ action: 'add', name: 'Kids team', pin: engPin })).text, /Engineer PIN/);
  assert.equal((await team({ action: 'add', name: 'Kids team', pin, spaces: ['lobby', 'no-such-space'] })).status, 204);
  assert.match((await team({ action: 'add', name: 'Another', pin })).text, /already uses that PIN/);
  assert.equal((await team({ action: 'add', name: 'Another', pin: other, spaces: [] })).status, 204);
  const kept = app.file('teams.json');
  assert.deepEqual(kept.map(x => [x.id, x.name, x.spaces]), [['team-1', 'Kids team', ['lobby']], ['team-2', 'Another', []]]);
  assert.equal(JSON.stringify(kept).includes('"' + pin + '"'), false, 'only a hash is kept');
  for (let n = 0; n < 30 && !((await app.feed()).teams || []).length; n++) await sleep(100);
  const pub = await app.feed();
  assert.deepEqual(pub.teams, [{ id: 'team-1', name: 'Kids team', spaces: ['lobby'], fixed: 0 }, { id: 'team-2', name: 'Another', spaces: [], fixed: 0 }]);
  assert.equal(/hash|salt/.test(JSON.stringify(pub)), false);
  // Nobody without the team gets through any more, and a team that does not have the space does not either
  const sent = routed();
  assert.match((await go({ out: 6, src: 10 })).text, /team PIN/);
  const wrong = JSON.parse((await app.post('/team/enter', { pin: other })).text);
  assert.equal(wrong.name, 'Another');
  assert.match((await go({ out: 6, src: 10, team: wrong.id, token: wrong.token })).text, /team PIN/);
  assert.match((await go({ out: 6, src: 10, team: 'team-1', token: wrong.token })).text, /team PIN/);
  assert.equal(routed(), sent);
  // The right PIN gives the device a token, and that changes the screen
  let bad = digits(); while ([engPin, pin, other].includes(bad)) bad = digits();
  assert.equal((await app.post('/team/enter', { pin: bad })).status, 403);
  const mine = JSON.parse((await app.post('/team/enter', { pin })).text);
  assert.deepEqual([mine.id, mine.name, /^[0-9a-f]{48}$/.test(mine.token)], ['team-1', 'Kids team', true]);
  assert.equal((await go({ out: 6, src: 10, team: mine.id, token: mine.token })).status, 204);
  assert.equal(app.rtr.state.route[6], 10);
  assert.match(app.log(), /by the team "Kids team"/);
  // A signed-in Engineer is not asked
  assert.equal((await go({ out: 8, src: 9 }, { cookie: eng })).status, 204);
  // Changing the team's PIN stops every device that was set with the old one
  let next = digits(); while ([engPin, pin, other].includes(next)) next = digits();
  assert.equal((await team({ action: 'pin', id: 'team-1', pin: next })).status, 204);
  assert.match((await go({ out: 6, src: 9, team: mine.id, token: mine.token })).text, /team PIN/);
  // Five wrong tries pause team PIN entry, even for a right PIN
  for (let n = 0; n < 5; n++) await app.post('/team/enter', { pin: bad });
  assert.equal((await app.post('/team/enter', { pin: next })).status, 429);
  // Deleting the space takes it out of the team; removing the team removes it
  assert.equal((await app.post('/spaces', [], { cookie: eng })).status, 204);
  assert.deepEqual(app.file('teams.json').map(x => x.spaces), [[], []]);
  assert.equal((await team({ action: 'remove', id: 'team-1' })).status, 204);
  assert.deepEqual(app.file('teams.json').map(x => x.id), ['team-2']);
});

test('a device that used a PIN and is left alone locks again, unless an Engineer made it a fixed device', async t => {
  const app = await startApp({ env: { VENUE_IDLE_ENG_MS: '500', VENUE_IDLE_TEAM_MS: '500' } });
  t.after(() => app.stop());
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const digits = () => String(1000 + Math.floor(Math.random() * 9000));
  const engPin = digits();
  let pin = digits(); while (pin === engPin) pin = digits();
  const login = async () => (await app.post('/auth/login', { pin: engPin })).cookie;
  let eng = (await app.post('/auth/pin', { pin: engPin })).cookie;
  const space = { id: 'lobby', name: 'Lobby', dests: [6, 7, 8], confirm: false, hidden: false, modes: [], live: true, sources: [9, 10] };
  assert.equal((await app.post('/spaces', [space], { cookie: eng })).status, 204);
  assert.equal((await app.post('/teams', { action: 'add', name: 'Kids team', pin, spaces: ['lobby'] }, { cookie: eng })).status, 204);
  for (const d of app.file('venue.json').disps) assert.equal((await app.post('/devices', { action: 'disp-name', id: d.id, name: 'Lobby screen ' + d.feed }, { cookie: eng })).status < 300, true);

  // Engineer: use keeps the sign-in alive, the open feed does not, and an idle one is refused and gets the public feed
  for (let i = 0; i < 4; i++) { await sleep(200); assert.equal((await app.post('/auth/touch', {}, { cookie: eng })).status, 204); }
  assert.ok((await app.feed(eng)).addr.rtr, 'a signed-in Engineer is sent addresses');
  await sleep(700);
  assert.equal((await app.feed(eng)).addr.rtr, undefined, 'a locked one is sent the public feed');
  assert.equal((await app.post('/auth/touch', {}, { cookie: eng })).status, 401);
  assert.equal((await app.post('/spaces', [space], { cookie: eng })).status, 401);

  // A team device: the same, and a locked one cannot change a screen
  const enter = async () => JSON.parse((await app.post('/team/enter', { pin })).text);
  const touch = d => app.post('/team/touch', { team: d.id, token: d.token });
  let dev = await enter();
  assert.deepEqual(JSON.parse((await touch(dev)).text), { stay: false });
  await sleep(700);
  assert.equal((await touch(dev)).status, 403);
  const r = await app.post('/route', { space: 'lobby', out: 6, src: 9, team: dev.id, token: dev.token });
  assert.match(r.text, /team PIN/);
  assert.equal(app.rtr.state.writes.includes('VIDEO OUTPUT ROUTING'), false);

  // Leaving locks at once
  dev = await enter();
  assert.equal((await app.post('/team/leave', { team: dev.id, token: dev.token })).status, 200);
  assert.equal((await touch(dev)).status, 403);

  // A fixed device needs the Engineer PIN, typed on that device, and then does not lock
  dev = await enter();
  let bad = digits(); while (bad === engPin) bad = digits();
  assert.equal((await app.post('/team/stay', { team: dev.id, token: dev.token, pin: bad })).status, 403);
  assert.deepEqual(JSON.parse((await app.post('/team/stay', { team: dev.id, token: dev.token, pin: engPin })).text), { stay: true });
  await sleep(700);
  assert.deepEqual(JSON.parse((await touch(dev)).text), { stay: true });
  const kept = app.file('team-devices.json');
  assert.equal(kept.length, 1);
  assert.equal(JSON.stringify(kept).includes(dev.token), false, 'only a hash of the token is kept');
  for (let i = 0; i < 30 && (await app.feed()).teams[0].fixed !== 1; i++) await sleep(100);
  assert.equal((await app.feed()).teams[0].fixed, 1);
  assert.equal((await app.post('/route', { space: 'lobby', out: 6, src: 9, team: dev.id, token: dev.token })).status, 204);
  // The Engineer can lock every device of a team, fixed ones included
  eng = await login();
  assert.equal((await app.post('/teams', { action: 'lock', id: 'team-1' }, { cookie: eng })).status, 204);
  assert.equal((await touch(dev)).status, 403);
  assert.deepEqual(app.file('team-devices.json'), []);
  // The idle times are the Engineer's to set, from a short list
  assert.equal((await app.post('/prefs', { idleEng: 60, idleTeam: 7 }, { cookie: eng })).status, 204);
  assert.deepEqual([app.file('prefs.json').idleEng, app.file('prefs.json').idleTeam], [60, 30]);
});


test('a setup saved before a Space was a room is moved once, and the files as they were are kept', async t => {
  // Two old Spaces. Out 7 has a monitor recorded in another room, out 5 feeds a recorder, out 3 feeds the switcher, and
  // nothing is recorded on outs 8 and 9. "Hall" and "Rack" are rooms that were not Spaces.
  const old = [
    { id: 'lobby', name: 'Lobby', dests: [8, 6, 4, 2, 7], confirm: true, hidden: false, modes: [{ name: 'Sunday', set: [['rtr', 8, 9]] }] },
    { id: 'gear', name: 'Recording', dests: [4], confirm: false, hidden: false, modes: [] }];
  const app = await startApp({ spaces: old, prefs: { roomNames: ['Lobby', 'Hall', 'Rack'] },
    mons: [{ id: 'mon-1', place: 'Hall booth', ip: '127.0.0.1:1', feeds: [6] }], decks: [{ id: 'rec-1', place: 'Rack', ip: '127.0.0.1:1', feed: 4, returns: [] }] });
  t.after(() => app.stop());
  const saved = app.file('spaces.json'), by = id => saved.find(x => x.id === id);
  assert.deepEqual(saved.map(x => [x.name, x.hidden]), [['Lobby', false], ['Recording', false], ['Hall', true], ['Rack', true]], 'every room is a Space, and a new one starts hidden');
  assert.equal(saved.some(x => 'dests' in x), false);
  assert.deepEqual(by('lobby').order, [8, 6, 4, 2, 7], 'the order the screens were in is kept');
  assert.deepEqual(by('lobby').modes, old[0].modes, 'quick settings are untouched');
  // Only an output with nothing recorded on it became a screen, recorded in the Space it was in
  assert.deepEqual(app.file('venue.json').disps.map(d => [d.kind, d.place, d.feed, d.ip, d.name]), [['other', 'Lobby', 8, '', ''], ['other', 'Lobby', 7, '', '']]);
  assert.deepEqual(app.file('prefs.json').roomNames, []);
  // What each Space shows comes from where things are: the monitor's output is in Hall, the recorder's in Rack
  let f;
  for (let i = 0; i < 30 && !(f && f.spaces); i++) { f = await app.feed(); if (!(f && f.spaces)) await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual(f.spaces.map(x => [x.name, x.dests]), [['Lobby', [8, 7]], ['Recording', []], ['Hall', [6]], ['Rack', [4]]]);
  // The files as they were are beside the new ones, and a second start changes nothing
  assert.deepEqual(app.file('spaces.before-rooms.json'), old);
  assert.equal(app.file('venue.before-rooms.json').disps.length, 0);
  assert.match(app.log(), /Spaces are now rooms\. 2 router output\(s\)/);
});

test('renaming a Space renames the room for everything recorded in it', async t => {
  const reg = fixture.ports();
  reg.rtr.out = { 9: { room: 'Lobby north wall', connected: '' }, 10: { room: 'Lobbying office', connected: '' } };
  const app = await startApp({ ports: reg, mons: [{ id: 'mon-1', place: 'Lobby desk', ip: '127.0.0.1:1', feeds: [10] }] });
  t.after(() => app.stop());
  const spaces = app.file('spaces.json');
  spaces[0].name = 'Foyer';
  assert.equal((await app.post('/spaces', spaces)).status, 204);
  const v = app.file('venue.json'), p = app.file('ports.json');
  assert.equal(v.mons[0].place, 'Foyer desk');
  assert.deepEqual(v.disps.map(d => d.place), ['Foyer', 'Foyer', 'Foyer']);
  assert.equal(p.rtr.out[9].room, 'Foyer north wall');
  assert.equal(p.rtr.out[10].room, 'Lobbying office', 'a place that only begins with the same letters is in another room');
  let f;
  for (let i = 0; i < 30 && !(f && f.spaces && f.spaces[0].name === 'Foyer'); i++) { f = await app.feed(); await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual(f.spaces[0].dests, [6, 7, 8, 10], 'the Space still holds its screens, and the monitor recorded there');
});


test('the cables between the router and the switcher are a list an Engineer records, one cable at a time', async t => {
  const app = await startApp({ spaces: [], decks: [{ id: 'rec-1', place: 'Rack', ip: '127.0.0.1:1', feed: 5, returns: [] }] });
  t.after(() => app.stop());
  const post = b => app.post('/devices', b), ties = () => app.file('venue.json').ties;
  // The counts saved before are written out once, and the file as it was is kept
  assert.deepEqual(ties(), { toSwitcher: [[0, 1], [1, 2], [2, 3], [3, 4]], toRouter: [[0, 0], [1, 1]] });
  assert.deepEqual(app.file('venue.before-rooms.json').ties, fixture.ties);
  // One cable: router out 12 to switcher input 7. Nothing says ties have to be the first ports, or in order.
  assert.equal((await post({ action: 'tie-add', dir: 'to', a: 11, b: 7 })).status, 204);
  assert.deepEqual(ties().toSwitcher.slice(-1), [[11, 7]]);
  // A port has one cable in it: giving switcher input 7 another feed moves it, and the old line goes
  assert.equal((await post({ action: 'tie-add', dir: 'to', a: 12, b: 7 })).status, 204);
  assert.deepEqual(ties().toSwitcher.filter(p => p[1] === 7), [[12, 7]]);
  assert.equal((await post({ action: 'tie-rm', dir: 'to', port: 12 })).status, 204);
  assert.equal(ties().toSwitcher.length, 4);
  // The way back: switcher out 5 arrives on router in 14
  assert.equal((await post({ action: 'tie-add', dir: 'back', a: 4, b: 13 })).status, 204);
  assert.deepEqual(ties().toRouter, [[0, 0], [1, 1], [4, 13]]);
  assert.equal((await post({ action: 'tie-rm', dir: 'back', port: 13 })).status, 204);
  assert.equal((await post({ action: 'tie-add', dir: 'to', a: 3 })).status, 422, 'both ends are needed');
  // An output that already goes to a recorder is not also a tie, unless the Engineer says the cable moved
  let r = await post({ action: 'tie-add', dir: 'to', a: 5, b: 9 });
  assert.equal(r.status, 409);
  assert.match(r.text, /Router out 6 is already recorded as going to the recorder/);
  r = await post({ action: 'tie-fill', dir: 'to', n: 6 });
  assert.equal(r.status, 409, 'the quick fill does not write over a device either');
  assert.equal(ties().toSwitcher.length, 4);
  // The quick fill, chosen by the Engineer: the first so many in port order
  assert.equal((await post({ action: 'tie-fill', dir: 'to', n: 2 })).status, 204);
  assert.deepEqual(ties(), { toSwitcher: [[0, 1], [1, 2]], toRouter: [[0, 0], [1, 1]] });
  assert.equal((await post({ action: 'tie-fill', dir: 'back', n: 0 })).status, 204);
  assert.deepEqual(ties().toRouter, []);
  assert.equal((await post({ action: 'tie-add', dir: 'to', a: 5, b: 9, move: true })).status, 204);
  assert.equal(app.file('venue.json').decks[0].feed, null, 'the recorder no longer has that output');
});

test('a router output is one cable, so it is recorded as going to one place', async t => {
  // Saved before this was checked: a monitor in the Booth and a screen in the Lobby, both on router out 10
  const app = await startApp({ spaces: [{ id: 'lobby', name: 'Lobby', order: [], confirm: false, hidden: false, modes: [] }, { id: 'booth', name: 'Booth', order: [], confirm: false, hidden: false, modes: [] }],
    mons: [{ id: 'mon-1', place: 'Booth', ip: '127.0.0.1:1', feeds: [9] }],
    disps: [{ id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: 9 }, { id: 'disp-2', kind: 'tv', place: 'Lobby', name: 'Desk TV', ip: '', from: null, feed: 10 }, { id: 'disp-3', kind: 'other', place: 'Lobby', name: '', ip: '', from: null, feed: 11 }] });
  t.after(() => app.stop());
  const post = b => app.post('/devices', b), dests = async () => { let f; for (let i = 0; i < 30 && !(f && f.spaces); i++) { f = await app.feed(); if (!(f && f.spaces)) await new Promise(r => setTimeout(r, 100)); } return f.spaces.map(x => x.dests); };
  // Until an Engineer settles it, the output is in neither Space
  assert.deepEqual(await dests(), [[10, 11], []]);
  // Recording a second device on an output is refused, and says what is there
  let r = await post({ action: 'mon-link', id: 'mon-1', op: 'add', port: 10 });
  assert.equal(r.status, 409);
  assert.match(r.text, /Router out 11 is already recorded as going to the screen Desk TV\. An output is one cable/);
  assert.deepEqual(app.file('venue.json').mons[0].feeds, [9]);
  // "Move the cable here" takes it off the other device
  assert.equal((await post({ action: 'mon-link', id: 'mon-1', op: 'add', port: 10, move: true })).status, 204);
  assert.equal(app.file('venue.json').disps.find(d => d.id === 'disp-2').feed, null);
  // Settling the double: the screen is moved to another output, and each Space gets its own back
  assert.equal((await post({ action: 'disp-src', id: 'disp-1', src: 'out:12' })).status, 204);
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(await dests(), [[11, 12], [9, 10]]);
  // A screen carried over with no name only says the output was once listed: what is really there replaces it, unasked
  assert.equal((await post({ action: 'disp-src', id: 'disp-2', src: 'out:11' })).status, 204);
  assert.deepEqual(app.file('venue.json').disps.map(d => [d.id, d.feed]), [['disp-1', 12], ['disp-2', 11]]);
});


// Starting over. The server is told to stop after a reset instead of starting itself again, so the files it leaves can be read.
const resetApp = async (t, extra = {}) => {
  const app = await startApp({ ...extra, env: { VENUE_RESTART: 'exit', ...(extra.env || {}) },
    decks: [{ id: 'rec-1', place: 'Rack', ip: '127.0.0.1:1', feed: 5, returns: [] }], mons: [{ id: 'mon-1', place: 'Lobby desk', ip: '127.0.0.1:1', feeds: [9] }] });
  t.after(() => app.stop());
  const digits = () => String(1000 + Math.floor(Math.random() * 9000));
  const engPin = digits(); let pin = digits(); while (pin === engPin) pin = digits();
  const eng = (await app.post('/auth/pin', { pin: engPin })).cookie;
  assert.equal((await app.post('/teams', { action: 'add', name: 'Kids team', pin, spaces: ['lobby'] }, { cookie: eng })).status, 204);
  assert.equal((await app.post('/panels', [{ id: 'p1', name: 'Patch A', place: 'Rack', row: 4, block: 4, jacks: [{ label: 'A1', to: '', patch: null }] }], { cookie: eng })).status < 300, true);
  const has = name => fsx.existsSync(pathx.join(app.dir, name));
  const gone = async () => { for (let i = 0; i < 50 && !app.exited(); i++) await new Promise(r => setTimeout(r, 100)); assert.equal(app.exited(), true, 'the server stopped so that it can start again clean'); };
  const backup = () => fsx.readdirSync(app.dir).filter(n => /^backup-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d-before-reset$/.test(n));
  return { app, eng, has, gone, backup };
};

test('starting over is for an Engineer, needs the word typed, and clears nothing when refused', async t => {
  const { app, eng, has, backup } = await resetApp(t);
  const before = JSON.stringify([app.file('venue.json'), app.file('spaces.json'), app.file('teams.json')]);
  assert.equal((await app.post('/reset', { level: 'factory', confirm: 'RESET' })).status, 401, 'not without the Engineer PIN');
  let r = await app.post('/reset', { level: 'factory', confirm: 'reset' }, { cookie: eng });
  assert.equal(r.status, 422);
  assert.match(r.text, /Type RESET/);
  assert.equal((await app.post('/reset', { level: 'factory' }, { cookie: eng })).status, 422);
  assert.equal((await app.post('/reset', { level: 'everything', confirm: 'RESET' }, { cookie: eng })).status, 422);
  assert.equal(JSON.stringify([app.file('venue.json'), app.file('spaces.json'), app.file('teams.json')]), before);
  assert.deepEqual(backup(), []);
  assert.equal(has('auth.json'), true);
  assert.equal(app.exited(), false);
});

test('starting over with spaces and teams keeps every device, and copies the files aside first', async t => {
  const { app, eng, has, gone, backup } = await resetApp(t);
  const was = { venue: app.file('venue.json'), spaces: app.file('spaces.json'), teams: app.file('teams.json') };
  const r = await app.post('/reset', { level: 'spaces', confirm: 'RESET' }, { cookie: eng });
  assert.equal(r.status, 200);
  await gone();
  const dirs = backup();
  assert.equal(dirs.length, 1);
  assert.equal(JSON.parse(r.text).backup, dirs[0]);
  // The copy holds the files exactly as they were
  for (const k of ['venue', 'spaces', 'teams']) assert.deepEqual(app.file(dirs[0] + '/' + k + '.json'), was[k]);
  assert.equal(fsx.existsSync(pathx.join(app.dir, dirs[0], 'auth.json')), true);
  assert.deepEqual(app.file('spaces.json'), []);
  assert.equal(has('teams.json'), false);
  assert.equal(has('normal-service.json'), false);
  // Devices, ties, ports, panels and the PIN are untouched
  assert.deepEqual(app.file('venue.json'), was.venue);
  assert.equal(app.file('venue.json').decks.length, 1);
  assert.equal(has('ports.json') && has('panels.json') && has('auth.json'), true);
  assert.equal(app.rtr.state.writes.length, 0, 'nothing was sent to the router');
});

test('starting over with everything recorded keeps only the two main addresses, the PIN and the settings', async t => {
  const { app, eng, has, gone, backup } = await resetApp(t);
  const core = app.file('venue.json').core;
  assert.equal((await app.post('/reset', { level: 'records', confirm: 'RESET' }, { cookie: eng })).status, 200);
  await gone();
  assert.deepEqual(app.file('venue.json'), { core });
  assert.deepEqual(app.file('spaces.json'), []);
  for (const name of ['ports.json', 'panels.json', 'teams.json', 'floor.json', 'label-history.json', 'magewell-auth.json']) assert.equal(has(name), false, name);
  assert.equal(has('auth.json'), true);
  assert.equal(app.file(backup()[0] + '/venue.json').decks.length, 1, 'the recorder is still in the copy');
  assert.equal(fsx.existsSync(pathx.join(app.dir, backup()[0], 'panels.json')), true);
  assert.equal(app.rtr.state.writes.length, 0);
});

test('a factory reset leaves a new install, with everything still in the copy', async t => {
  const { app, eng, has, gone, backup } = await resetApp(t);
  assert.equal((await app.post('/reset', { level: 'factory', confirm: 'RESET' }, { cookie: eng })).status, 200);
  await gone();
  for (const name of ['venue.json', 'auth.json', 'prefs.json', 'ports.json', 'panels.json', 'teams.json']) assert.equal(has(name), false, name);
  assert.deepEqual(app.file('spaces.json'), []);
  const kept = fsx.readdirSync(pathx.join(app.dir, backup()[0])).sort();
  for (const name of ['auth.json', 'panels.json', 'ports.json', 'spaces.json', 'teams.json', 'venue.json']) assert.equal(kept.includes(name), true, name);
  assert.match(app.log(), /Start over \(factory\)/);
});


// Backups
const backups = async (app, eng, body) => { const r = await app.post('/backups', body, { cookie: eng }); return { status: r.status, text: r.text, json: r.status === 200 ? JSON.parse(r.text) : null }; };

test('an Engineer makes a backup with a button, sees what it holds, and deletes it', async t => {
  const { app, eng } = await resetApp(t);
  assert.equal((await app.post('/backups', { action: 'list' })).status, 401, 'not without the Engineer PIN');
  assert.deepEqual((await backups(app, eng, { action: 'list' })).json.backups, []);
  const made = (await backups(app, eng, { action: 'make' })).json;
  assert.match(made.made, /^backup-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d-manual$/);
  assert.equal(made.backups.length, 1);
  const b = made.backups[0];
  assert.deepEqual([b.why, b.devices, b.spaces, b.teams, b.main, b.pin], ['manual', 2, app.file('spaces.json').length, 1, true, true]);
  assert.deepEqual(app.file(b.name + '/venue.json'), app.file('venue.json'));
  // Two in the same second do not land in one folder
  const again = (await backups(app, eng, { action: 'make' })).json;
  assert.equal(again.backups.length, 2);
  assert.notEqual(again.made, made.made);
  // Only a real backup can be deleted: no other folder, and nothing outside the data folder
  for (const name of ['..', '../' + pathx.basename(app.dir), 'logs', 'backup-x', made.made + '/..', 7]) assert.equal((await backups(app, eng, { action: 'delete', name })).status, 422, String(name));
  assert.equal(fsx.existsSync(pathx.join(app.dir, 'venue.json')), true);
  assert.equal((await backups(app, eng, { action: 'delete', name: made.made })).json.backups.length, 1);
  assert.equal(fsx.existsSync(pathx.join(app.dir, made.made)), false);
  assert.equal(app.rtr.state.writes.length, 0, 'nothing was sent to the router');
});

test('putting a backup back undoes a reset, backs up first, and keeps the PIN in use now', async t => {
  const { app, eng, has, gone } = await resetApp(t);
  const was = { venue: app.file('venue.json'), spaces: app.file('spaces.json'), teams: app.file('teams.json'), panels: app.file('panels.json') };
  const made = (await backups(app, eng, { action: 'make' })).json.made;
  // The setup changes after the backup: a team goes, and the Engineer PIN is changed
  assert.equal((await app.post('/teams', { action: 'remove', id: was.teams[0].id }, { cookie: eng })).status, 204);
  const pinNow = fsx.readFileSync(pathx.join(app.dir, 'auth.json'), 'utf8');
  let r = await backups(app, eng, { action: 'restore', name: made, confirm: 'restore' });
  assert.equal(r.status, 422);
  assert.match(r.text, /Type RESTORE/);
  assert.equal((await backups(app, eng, { action: 'restore', name: 'backup-nope', confirm: 'RESTORE' })).status, 422);
  assert.equal(app.exited(), false);
  r = await backups(app, eng, { action: 'restore', name: made, confirm: 'RESTORE' });
  assert.equal(r.status, 200);
  await gone();
  assert.match(r.json.before, /-before-restore$/);
  assert.deepEqual(app.file(r.json.before + '/teams.json'), [], 'the setup as it was just before is kept');
  for (const k of ['venue', 'spaces', 'teams', 'panels']) assert.deepEqual(app.file(k + '.json'), was[k], k);
  assert.equal(fsx.readFileSync(pathx.join(app.dir, 'auth.json'), 'utf8'), pinNow);
  assert.equal(has(made), true, 'the backup itself is still there');
  assert.equal(app.rtr.state.writes.length, 0);
});

test('after a factory reset, putting the backup back brings the PIN back too', async t => {
  const { app, eng, has, gone, backup } = await resetApp(t);
  const pinWas = fsx.readFileSync(pathx.join(app.dir, 'auth.json'), 'utf8'), venueWas = app.file('venue.json');
  assert.equal((await app.post('/reset', { level: 'factory', confirm: 'RESET' }, { cookie: eng })).status, 200);
  await gone();
  assert.equal(has('auth.json'), false);
  // The app would now open at first-time setup. A second copy of it, started on the same files, is told to put the backup back.
  const dir2 = backup()[0];
  fsx.writeFileSync(pathx.join(app.dir, 'venue.json'), JSON.stringify({ core: venueWas.core }));
  const { spawn } = require('child_process');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [pathx.join(__dirname, '..', 'server.js'), '--data=' + app.dir], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', VENUE_RESTART: 'exit', VENUE_ATEM_MODULE: pathx.join(__dirname, 'stand-in-atem.js'), VENUE_UPDATE_URL: 'http://127.0.0.1:9/none' }, stdio: 'ignore' });
  let done = false; child.once('exit', () => { done = true; });
  t.after(() => { if (!done) child.kill(); });
  let res = null;
  for (let i = 0; i < 60 && !res; i++) {
    await new Promise(r => setTimeout(r, 150));
    try { res = await fetch('http://127.0.0.1:' + port + '/backups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'restore', name: dir2, confirm: 'RESTORE' }) }); } catch (e) {}
  }
  assert.equal(res && res.status, 200);
  for (let i = 0; i < 50 && !done; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(done, true);
  assert.equal(fsx.readFileSync(pathx.join(app.dir, 'auth.json'), 'utf8'), pinWas);
  assert.deepEqual(app.file('venue.json'), venueWas);
});

test('a scheduled backup is made once when due, skipped when nothing changed, and only the newest are kept', async t => {
  const { app, eng, backup } = await resetApp(t, { env: { VENUE_BACKUP_TICK_MS: '150' } });
  const scheduled = () => fsx.readdirSync(app.dir).filter(n => /-scheduled$/.test(n)).sort();
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(500);
  assert.deepEqual(scheduled(), [], 'no schedule, no backups');
  // Older scheduled backups, and one made by hand that is older than all of them
  for (const d of ['2020-01-01', '2020-01-02', '2020-01-03']) { fsx.mkdirSync(pathx.join(app.dir, 'backup-' + d + '-03-00-00-scheduled')); fsx.writeFileSync(pathx.join(app.dir, 'backup-' + d + '-03-00-00-scheduled', 'spaces.json'), '[]'); }
  fsx.mkdirSync(pathx.join(app.dir, 'backup-2019-06-01-09-00-00-manual'));
  let r = await backups(app, eng, { action: 'plan', every: 'sometimes', at: '25:00', keep: 0 });
  assert.deepEqual([r.json.plan.every, r.json.plan.at, r.json.plan.keep], ['off', '03:00', 14], 'a schedule that makes no sense is not saved as given');
  r = await backups(app, eng, { action: 'plan', every: 'daily', at: '00:00', keep: 2 });
  assert.deepEqual([r.json.plan.every, r.json.plan.keep], ['daily', 2]);
  assert.deepEqual(scheduled(), ['backup-2020-01-02-03-00-00-scheduled', 'backup-2020-01-03-03-00-00-scheduled'], 'the oldest went as soon as the number was lowered');
  await wait(900);
  const now = scheduled();
  assert.equal(now.length, 2);
  assert.equal(now[0], 'backup-2020-01-03-03-00-00-scheduled');
  assert.notEqual(now[1].indexOf(new Date().toISOString().slice(0, 4)), -1, 'today\'s backup was made, and only one');
  assert.deepEqual(app.file(now[1] + '/venue.json'), app.file('venue.json'));
  assert.equal(fsx.existsSync(pathx.join(app.dir, 'backup-2019-06-01-09-00-00-manual')), true, 'a backup made by hand is never removed by the schedule');
  assert.equal(backup().length, 0);
  assert.match(app.log(), /Scheduled backup made/);
  assert.equal(fsx.existsSync(pathx.join(app.dir, now[1], 'backup-plan.json')), false, 'the schedule is not part of a backup');
});

test('a scheduled backup is skipped when nothing has changed since the last backup', async t => {
  const { app, eng } = await resetApp(t, { env: { VENUE_BACKUP_TICK_MS: '150' } });
  await backups(app, eng, { action: 'make' });
  const r = await backups(app, eng, { action: 'plan', every: 'daily', at: '00:00', keep: 5 });
  assert.equal(r.status, 200);
  await new Promise(res => setTimeout(res, 900));
  assert.deepEqual(fsx.readdirSync(app.dir).filter(n => /-scheduled$/.test(n)), []);
  assert.match(app.log(), /Scheduled backup skipped/);
  assert.notEqual((await backups(app, eng, { action: 'list' })).json.plan.last, '');
});


test('removing the main router makes a backup that is listed, and putting it back brings the router back', async t => {
  const { app, eng, gone } = await resetApp(t);
  const was = { venue: app.file('venue.json'), ports: app.file('ports.json') };
  assert.equal((await app.post('/devices', { action: 'remove', id: 'rtr', confirm: true }, { cookie: eng })).status, 204);
  assert.equal(app.file('venue.json').core.router || null, null);
  const list = (await backups(app, eng, { action: 'list' })).json.backups;
  assert.deepEqual(list.map(b => b.why), ['before-removing-main-router']);
  assert.deepEqual([list[0].main, list[0].devices], [true, 2]);
  // With no router the app still starts over and backs up
  assert.equal((await backups(app, eng, { action: 'make' })).json.backups.length, 2);
  const r = await backups(app, eng, { action: 'restore', name: list[0].name, confirm: 'RESTORE' });
  assert.equal(r.status, 200);
  await gone();
  assert.deepEqual(app.file('venue.json'), was.venue);
  assert.deepEqual(app.file('ports.json'), was.ports);
  assert.equal(app.rtr.state.writes.length, 0, 'nothing was sent to the router');
});

test('with no main router or switcher, everything recorded can still be cleared, and the app stays set up', async t => {
  const { app, eng, gone } = await resetApp(t);
  for (const id of ['rtr', 'sw']) assert.equal((await app.post('/devices', { action: 'remove', id, confirm: true }, { cookie: eng })).status, 204);
  assert.equal((await app.post('/reset', { level: 'records', confirm: 'RESET' }, { cookie: eng })).status, 200);
  await gone();
  const v = app.file('venue.json');
  assert.deepEqual(Object.keys(v), ['core'], 'still set up, with neither, so it does not fall back to first-time setup');
  assert.equal(v.core.router || null, null);
  assert.equal(v.core.switcher || null, null);
});


// An Engineer changing the live router, and quick settings applied to it
const liveApp = async t => {
  const app = await startApp();
  t.after(() => app.stop());
  const digits = () => String(1000 + Math.floor(Math.random() * 9000));
  const eng = (await app.post('/auth/pin', { pin: digits() })).cookie;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const routed = () => app.rtr.state.writes.filter(w => w === 'VIDEO OUTPUT ROUTING').length;
  return { app, eng, sleep, routed };
};

test('an Engineer changes any router output on the live system, and nobody else can', async t => {
  const { app, eng, sleep, routed } = await liveApp(t);
  // Without the Engineer sign-in nothing is sent, whatever is asked for
  let r = await app.post('/route', { out: 12, src: 9 });
  assert.equal(r.status, 401);
  assert.equal(routed(), 0);
  // Output 13 is in no space and feeds nothing that is recorded
  assert.notEqual(app.rtr.state.route[12], 9);
  assert.equal((await app.post('/route', { out: 12, src: 9 }, { cookie: eng })).status, 204);
  await sleep(150);
  assert.equal(app.rtr.state.route[12], 9);
  assert.equal(routed(), 1);
  assert.match(app.log(), /Live change: router output 13 went from input \d+ to input 10, by an Engineer\./);
  // Asking for what it already shows sends nothing
  assert.equal((await app.post('/route', { out: 12, src: 9 }, { cookie: eng })).status, 204);
  assert.equal(routed(), 1);
  // An output that feeds the switcher is refused until the Engineer says to change it anyway
  const was = app.rtr.state.route[2], to = was === 9 ? 10 : 9;
  r = await app.post('/route', { out: 2, src: to }, { cookie: eng });
  assert.equal(r.status, 409);
  assert.match(r.text, /Router output 3 feeds the switcher/);
  assert.equal(routed(), 1);
  assert.equal((await app.post('/route', { out: 2, src: to, sure: true }, { cookie: eng })).status, 204);
  await sleep(150);
  assert.equal(app.rtr.state.route[2], to);
  // A locked output is left alone, and the lock is never changed
  app.rtr.send('VIDEO OUTPUT LOCKS:\n13 L\n\n');
  await sleep(200);
  r = await app.post('/route', { out: 13, src: 9, sure: true }, { cookie: eng });
  assert.equal(r.status, 423);
  assert.equal(routed(), 2);
  assert.equal(app.rtr.state.writes.includes('VIDEO OUTPUT LOCKS'), false);
  // Ports that do not exist, or are not numbers, are refused
  for (const b of [{ out: 999, src: 1 }, { out: 1, src: 999 }, { out: -1, src: 1 }, { out: '1', src: 2 }, { out: 1 }]) assert.equal((await app.post('/route', b, { cookie: eng })).status, 422, JSON.stringify(b));
  assert.equal(routed(), 2);
  assert.deepEqual(app.sw.state.writes, [], 'the switcher is never changed');
});

test('a quick setting is applied to the real router by an Engineer, and by others only as far as a space allows', async t => {
  const { app, eng, sleep, routed } = await liveApp(t);
  const space = live => ({ id: 'lobby', name: 'Lobby', dests: [6, 7, 8], confirm: false, hidden: false, live, sources: [9, 10],
    modes: [{ name: 'Wedding', set: [['rtr', 6, 9], ['rtr', 7, 10], ['sw', 0, 3]] }, { name: 'Sunday', set: [['rtr', 6, 10], ['rtr', 7, 9]] }, { name: 'Wide', set: [['rtr', 6, 9], ['rtr', 2, 11]] }] });
  assert.equal((await app.post('/spaces', [space(false)], { cookie: eng })).status, 204);
  const set = (b, o) => app.post('/route-set', Object.assign({ space: 'lobby' }, b), o);
  // Not an Engineer, and the space is not set for live changes
  let r = await set({ mode: 0 });
  assert.equal(r.status, 403);
  assert.match(r.text, /not turned on/);
  assert.equal(routed(), 0);
  // The Engineer applies it: the router part only
  r = await set({ mode: 0 }, { cookie: eng });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text), { changed: 2, skipped: [] });
  await sleep(150);
  assert.deepEqual([app.rtr.state.route[6], app.rtr.state.route[7]], [9, 10]);
  assert.deepEqual(app.sw.state.writes, [], 'the switcher part is not sent');
  assert.match(app.log(), /by an Engineer, applying "Wedding" in "Lobby"\./);
  assert.equal((await set({ mode: 9 }, { cookie: eng })).status, 404);
  assert.equal((await set({ mode: '0' }, { cookie: eng })).status, 404);
  // One that reaches an output feeding the switcher needs the Engineer to say so
  r = await set({ mode: 2 }, { cookie: eng });
  assert.equal(r.status, 409);
  assert.match(r.text, /Router output 3 feeds the switcher/);
  assert.notEqual(app.rtr.state.route[2], 11);
  // With live changes on, anyone may apply one, but only where every change is one they could make by hand.
  // The screens were carried over unnamed, so not yet.
  assert.equal((await app.post('/spaces', [space(true)], { cookie: eng })).status, 204);
  const sent = routed();
  r = await set({ mode: 1 });
  assert.equal(r.status, 403);
  assert.match(r.text, /An Engineer can apply it/);
  for (const d of app.file('venue.json').disps.filter(x => !x.name)) assert.equal((await app.post('/devices', { action: 'disp-name', id: d.id, name: 'Lobby screen ' + d.feed }, { cookie: eng })).status < 300, true);
  r = await set({ mode: 1 });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).changed, 2);
  await sleep(150);
  assert.deepEqual([app.rtr.state.route[6], app.rtr.state.route[7]], [10, 9]);
  // The one that reaches outside the space stays out of reach, even with "sure"
  r = await set({ mode: 2, sure: true });
  assert.equal(r.status, 403);
  assert.equal(routed(), sent + 2);
  // A locked output in a quick setting is left alone and reported
  app.rtr.send('VIDEO OUTPUT LOCKS:\n6 L\n\n');
  await sleep(200);
  r = await set({ mode: 0 }, { cookie: eng });
  assert.deepEqual(JSON.parse(r.text), { changed: 1, skipped: [6] });
});

test('the pause after five wrong Engineer PIN tries gets longer each time, until a right PIN', async t => {
  const app = await startApp({ env: { VENUE_PIN_PAUSE_MS: '400' } });
  t.after(app.stop);
  const pin = String(1000 + Math.floor(Math.random() * 9000)), bad = pin === '9999' ? '1111' : '9999';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const tryPin = p => app.post('/auth/login', { pin: p });
  assert.equal((await app.post('/auth/pin', { pin })).status, 204);
  // Five wrong tries: the right PIN is refused too, for the first pause
  for (let n = 0; n < 5; n++) assert.equal((await tryPin(bad)).status, 403);
  assert.equal((await tryPin(pin)).status, 429);
  await sleep(500);
  // Five more: the second pause is twice the first, so it is still on when the first would have ended
  for (let n = 0; n < 5; n++) assert.equal((await tryPin(bad)).status, 403);
  await sleep(500);
  assert.equal((await tryPin(pin)).status, 429);
  await sleep(450);
  assert.equal((await tryPin(pin)).status, 204);
  assert.match(app.log(), /PIN entry is paused for 0 seconds\.[\s\S]*PIN entry is paused for 1 seconds\./);
});

test('a POST from a page of another web site is refused, so it cannot act as the Engineer on a copy with no PIN', async t => {
  const app = await startApp();
  t.after(app.stop);
  const from = origin => app.post('/auth/pin', { pin: '' }, { headers: { Origin: origin } });
  assert.equal((await from('http://other.example')).status, 403);
  assert.equal((await from('null')).status, 403);
  assert.equal((await app.post('/route', { out: 6, src: 10, sure: true }, { headers: { Origin: 'http://other.example' } })).status, 403);
  assert.equal(app.rtr.state.writes.length, 0);
  // The app's own page, and a program that sends no Origin, are let through
  assert.equal((await from(app.base)).status, 204);
  assert.equal((await app.post('/auth/pin', { pin: '' })).status, 204);
});

test('wrong PIN tries from the network do not stop the Engineer signing in on the computer the app runs on', async t => {
  // Another loopback address stands in for another device. A Mac has only the one, so this is not run there.
  if (process.platform === 'darwin') return t.skip('needs a second loopback address');
  const app = await startApp();
  t.after(app.stop);
  const pin = String(1000 + Math.floor(Math.random() * 9000)), bad = pin === '9999' ? '1111' : '9999', away = { from: '127.0.0.2' };
  assert.equal((await app.post('/auth/pin', { pin })).status, 204);
  for (let n = 0; n < 5; n++) assert.equal((await app.post('/auth/login', { pin: bad }, away)).status, 403);
  // The network is paused, even for the right PIN. This computer is not.
  assert.equal((await app.post('/auth/login', { pin }, away)).status, 429);
  assert.equal((await app.post('/auth/login', { pin })).status, 204);
});
