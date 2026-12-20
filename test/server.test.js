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
  assert.deepEqual(f.ties, fixture.ties);
  assert.equal(f.conn.rtr, true);
  assert.match(f.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(f.ports.plates, { in: 'RTR-IN-{n}', out: 'RTR-OUT-{n}' });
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
  assert.deepEqual(app.file('ports.json').plates, { in: 'RTR-IN-{n}', out: 'RTR-OUT-{n}', inOn: '3-5, 9' }, 'the patterns are kept when only the ports are sent');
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
  r = await app.post('/devices', { action: 'ndi-feed', id: 'ndi-1', feed: 3 });
  assert.equal(r.status < 300, true, r.text);
  assert.equal(app.file('venue.json').ndis[0].feed, 3);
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
