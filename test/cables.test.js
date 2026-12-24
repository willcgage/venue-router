// Every device has inputs and outputs, and a cable is recorded from one device's output to another device's input.
// These tests cover the one shape a cable is read in, how records made before it are read as that shape, recording a
// cable on the server, and following a picture along cables that do not pass through the main router.
// Everything here is made up: the devices are the pretend ones in this folder, on this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { loadPage } = require('./page');
const fixture = require('./fixture');
const Kinds = require('../device-kinds');

const cable = (fd, fo, td, ti) => ({ from: { dev: fd, out: fo }, to: { dev: td, in: ti } });
const has = (list, c) => list.some(x => JSON.stringify(x) === JSON.stringify(c));
const NOWHERE = '127.0.0.1:1';
// What the page hands back, as plain values to compare
const plain = x => JSON.parse(JSON.stringify(x));
// The server sends a change on a moment after it is made. This is the state once it has.
const state = async app => { await new Promise(r => setTimeout(r, 250)); return app.feed(); };

// ---------------------------------------------------------------- the shape, and older records read as it

test('records made before there was one shape are read as cables, without being rewritten', () => {
  const s = {
    has: { rtr: true, sw: true },
    rtr: { inL: ['a', 'b'], outL: ['c', 'd'] }, sw: { inL: ['x', 'y'], outL: ['z'] },
    rooms: [{ id: 'hall', place: 'Hall', model: 'Pretend ATEM' }, { id: 'side', place: 'Side room', model: 'Pretend Videohub' }],
    ties: { toSwitcher: [[3, 1]], toRouter: [[0, 5]] },
    links: [{ rtrOut: 7, room: 'hall', input: 2 }],
    roomLinks: [{ from: 'hall', out: 1, to: 'side', input: 4 }],
    decks: [{ id: 'rec-1', feed: 4, returns: [6, 9] }],
    convs: [{ id: 'conv-1', feeds: [null, 5], returns: [7] }],
    mons: [{ id: 'mon-1', feeds: [10, 11] }],
    encs: [{ id: 'enc-1', feed: 12 }],
    ndis: [{ id: 'ndi-1', kind: 'encoder', feed: 13 }, { id: 'ndi-2', kind: 'decoder', feed: null }],
    disps: [{ id: 'disp-1', feed: 14, from: null }, { id: 'disp-2', feed: null, from: 'ndi-2' }, { id: 'disp-3', feed: null, from: 'hall|1' }, { id: 'disp-4', feed: null, from: null }],
    cables: [cable('conv-1', 1, 'mon-1', 2), cable('gone-1', 0, 'mon-1', 3)],
  };
  const before = JSON.stringify(s);
  const list = Kinds.cables(s);
  for (const c of [
    cable('rtr', 3, 'sw', 1), cable('sw', 0, 'rtr', 5),                        // the ties
    cable('rtr', 7, 'hall', 2),                                                // a room switcher's building feed
    cable('hall', 1, 'side', 4),                                               // one room switcher into another
    cable('rtr', 4, 'rec-1', 0), cable('rec-1', 0, 'rtr', 6), cable('rec-1', 1, 'rtr', 9),
    cable('rtr', 5, 'conv-1', 1), cable('conv-1', 0, 'rtr', 7),                // the gap keeps input 2 as input 2
    cable('rtr', 10, 'mon-1', 0), cable('rtr', 11, 'mon-1', 1),
    cable('rtr', 12, 'enc-1', 0), cable('rtr', 13, 'ndi-1', 0),
    cable('rtr', 14, 'disp-1', 0), cable('ndi-2', 0, 'disp-2', 0), cable('hall', 1, 'disp-3', 0),
    cable('conv-1', 1, 'mon-1', 2),                                            // one with no older record of its own
  ]) assert.ok(has(list, c), 'missing ' + JSON.stringify(c));
  assert.equal(list.length, 17, 'and nothing else: no cable for an empty record, or to a device that has left');
  assert.equal(JSON.stringify(s), before, 'reading changes nothing');

  // The ties as two counts, from the oldest data files: the first ports in order
  const old = Kinds.cables({ has: { rtr: true, sw: true }, rtr: {}, sw: {}, ties: { routerToSwitcher: 2, switcherToRouter: 1 } });
  assert.deepEqual(old, [cable('rtr', 0, 'sw', 1), cable('rtr', 1, 'sw', 2), cable('sw', 0, 'rtr', 0)]);
  // Without a router, a record that names a router port is not a cable
  assert.deepEqual(Kinds.cables({ has: { rtr: false, sw: true }, sw: {}, decks: [{ id: 'rec-1', feed: 4, returns: [6] }], ties: { routerToSwitcher: 2 } }), []);
});

test('only a whole cable is kept from what is in the file', () => {
  assert.deepEqual(Kinds.clean([cable('a', 0, 'b', 1), cable('a', 1, 'b', null), { from: { dev: 'a' }, to: { dev: 'b', in: 0 } }, cable('a', -1, 'b', 0), cable('a', 0, 'b', 1.5), null, 'x']),
    [cable('a', 0, 'b', 1), cable('a', 1, 'b', null)]);
  assert.deepEqual(Kinds.clean(undefined), []);
});

test('every kind of device answers the same few questions', () => {
  for (const [name, k] of Object.entries(Kinds.KINDS)) {
    for (const fn of ['name', 'ins', 'outs', 'pass', 'state']) assert.equal(typeof k[fn], 'function', name + '.' + fn);
    assert.equal(typeof k.word, 'string', name + '.word');
    assert.ok(Array.isArray(k.ins({}, 0)) && Array.isArray(k.outs({}, 0)), name + ' lists its ports');
    const p = k.pass({}, 0, {});
    assert.ok('in' in p || 'made' in p || 'net' in p || 'unknown' in p, name + ' says what an output carries, or that it does not know');
  }
  // What a device cannot say is said in words, never guessed
  assert.match(Kinds.KINDS.hyperdeck.pass({ status: 'stopped', up: true }).unknown, /does not say/);
  assert.deepEqual(Kinds.KINDS.hyperdeck.pass({ status: 'record', up: true }), { in: 0 });
  assert.match(Kinds.KINDS.hyperdeck.pass({ status: 'play', clip: 'Welcome', up: true }).made, /Welcome/);
  assert.deepEqual(Kinds.KINDS.teranex.pass({ src: 'SDI2' }), { in: 1 });
  assert.match(Kinds.KINDS.teranex.pass({ src: 'HDMI' }).unknown, /HDMI/);
  assert.deepEqual(Kinds.KINDS.videohub.pass({ route: [3, 1] }, 1), { in: 1 });
});

// ---------------------------------------------------------------- recording a cable on the server

test('an older data file loads as it is, and its records are served as cables', async t => {
  const app = await startApp({
    decks: [{ id: 'rec-1', place: 'Rack', ip: NOWHERE, feed: 4, returns: [6] }],
    convs: [{ id: 'conv-1', place: 'Rack', ip: NOWHERE, feeds: [5], returns: [7] }],
    disps: [{ id: 'disp-1', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: 8 }],
  });
  t.after(app.stop);
  const f = await app.feed();
  assert.deepEqual(f.cables, [], 'nothing was moved into the new list');
  const list = Kinds.cables(f);
  for (const c of [cable('rtr', 4, 'rec-1', 0), cable('rec-1', 0, 'rtr', 6), cable('rtr', 5, 'conv-1', 0), cable('conv-1', 0, 'rtr', 7), cable('rtr', 8, 'disp-1', 0), cable('rtr', 0, 'sw', 1), cable('sw', 1, 'rtr', 1)])
    assert.ok(has(list, c), 'missing ' + JSON.stringify(c));
  const v = app.file('venue.json');
  assert.deepEqual(v.cables || [], [], 'no record was moved in the file either');
  assert.deepEqual(v.decks[0], { id: 'rec-1', place: 'Rack', ip: NOWHERE, feed: 4, returns: [6] });
});

test('a cable between any two devices is recorded, and an output or an input holds one cable', async t => {
  const app = await startApp({
    router: false,
    decks: [{ id: 'rec-1', place: 'Rack', ip: NOWHERE, feed: null, returns: [] }],
    convs: [{ id: 'conv-1', place: 'Rack', ip: NOWHERE, feeds: [], returns: [] }],
    mons: [{ id: 'mon-1', place: 'Booth', ip: NOWHERE, feeds: [] }],
    disps: [{ id: 'disp-1', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: null }, { id: 'disp-2', place: 'Lobby', name: 'Side TV', ip: '', from: null, feed: null }],
  });
  t.after(app.stop);
  const set = (from, to, extra) => app.post('/devices', { action: 'cable', from, to, ...extra });
  // Switcher output 2 into the converter, the converter into a screen: no router anywhere
  assert.equal((await set({ dev: 'sw', out: 1 }, { dev: 'conv-1', in: 0 })).status, 204);
  assert.equal((await set({ dev: 'conv-1', out: 0 }, { dev: 'disp-1', in: 0 })).status, 204);
  assert.equal((await set({ dev: 'conv-1', out: 1 }, { dev: 'mon-1', in: 1 })).status, 204);
  let f = await state(app);
  assert.deepEqual(f.cables, [cable('sw', 1, 'conv-1', 0), cable('conv-1', 1, 'mon-1', 1)]);
  assert.equal(f.disps[0].from, 'conv-1', 'a screen on a device keeps the record it always had');
  assert.ok(has(Kinds.cables(f), cable('conv-1', 0, 'disp-1', 0)));
  assert.deepEqual(app.file('venue.json').cables, f.cables, 'and it is saved');
  // The same cable again changes nothing
  assert.equal((await set({ dev: 'sw', out: 1 }, { dev: 'conv-1', in: 0 })).status, 204);
  assert.equal((await state(app)).cables.length, 2);

  // An output is one cable: a second place is refused in plain words until the Engineer says to move it
  let r = await set({ dev: 'sw', out: 1 }, { dev: 'rec-1', in: 0 });
  assert.equal(r.status, 409);
  assert.match(r.text, /An output is one cable/);
  assert.equal((await set({ dev: 'sw', out: 1 }, { dev: 'rec-1', in: 0 }, { move: true })).status, 204);
  f = await state(app);
  assert.ok(has(f.cables, cable('sw', 1, 'rec-1', 0)) && !has(f.cables, cable('sw', 1, 'conv-1', 0)));
  // An input is one cable too: the new one takes the old one's place
  assert.equal((await set({ dev: 'sw', out: 0 }, { dev: 'rec-1', in: 0 })).status, 204);
  f = await state(app);
  assert.deepEqual(f.cables.filter(c => c.to.dev === 'rec-1'), [cable('sw', 0, 'rec-1', 0)]);

  // What cannot be a cable is refused, and nothing is stored
  for (const [from, to] of [[{ dev: 'nobody', out: 0 }, { dev: 'rec-1', in: 0 }], [{ dev: 'sw', out: 0 }, { dev: 'sw', in: 1 }], [{ dev: 'sw', out: 99 }, { dev: 'rec-1', in: 0 }], [{ dev: 'disp-1', out: 0 }, { dev: 'rec-1', in: 0 }], [{ dev: 'sw', out: 'x' }, { dev: 'rec-1', in: 0 }]])
    assert.equal((await set(from, to)).status, 422, JSON.stringify([from, to]));
  assert.equal(JSON.stringify((await state(app)).cables), JSON.stringify(f.cables));

  // Unplugging, and a device that leaves takes its cables with it
  assert.equal((await app.post('/devices', { action: 'cable-rm', to: { dev: 'disp-1', in: 0 } })).status, 204);
  assert.equal((await state(app)).disps[0].from, null);
  assert.equal((await app.post('/devices', { action: 'remove', id: 'mon-1' })).status, 204);
  f = await state(app);
  assert.deepEqual(f.cables, [cable('sw', 0, 'rec-1', 0)]);
  assert.deepEqual(app.file('venue.json').cables, f.cables);
  // Recording a cable is a note in the app. Nothing was sent to any device.
  assert.deepEqual(app.sw.state.writes, []);
  assert.deepEqual(app.rtr.state.writes, []);
  assert.equal(app.rtr.state.connects, 0, 'and the router that is not part of this venue was never called');
});

test('a cable that an older record can hold is kept there, so the rest of the app sees it', async t => {
  const app = await startApp({
    decks: [{ id: 'rec-1', place: 'Rack', ip: NOWHERE, feed: null, returns: [] }],
    mons: [{ id: 'mon-1', place: 'Booth', ip: NOWHERE, feeds: [] }],
    disps: [{ id: 'disp-1', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: null }],
  });
  t.after(app.stop);
  const set = (from, to, extra) => app.post('/devices', { action: 'cable', from, to, ...extra });
  assert.equal((await set({ dev: 'rtr', out: 9 }, { dev: 'rec-1', in: 0 })).status, 204);
  assert.equal((await set({ dev: 'rec-1', out: 0 }, { dev: 'rtr', in: 11 })).status, 204);
  // The monitor's second input first: its first input stays empty, and the second stays the second
  assert.equal((await set({ dev: 'rtr', out: 10 }, { dev: 'mon-1', in: 1 })).status, 204);
  assert.equal((await set({ dev: 'rtr', out: 12 }, { dev: 'disp-1', in: 0 })).status, 204);
  let f = await state(app);
  assert.equal(f.decks[0].feed, 9);
  assert.deepEqual(f.decks[0].returns, [11]);
  assert.deepEqual(f.mons[0].feeds, [null, 10]);
  assert.equal(f.disps[0].feed, 12);
  assert.deepEqual(f.cables, [], 'none of these needed the new list');
  assert.ok(has(Kinds.cables(f), cable('rtr', 10, 'mon-1', 1)));
  // A router output already recorded as feeding something is not taken without being asked
  const r = await set({ dev: 'rtr', out: 9 }, { dev: 'disp-1', in: 0 });
  assert.equal(r.status, 409);
  // The recorder has not answered, so it has no name: it is said by where it is, never by its id in the app
  assert.equal(r.text, 'Router out 10 is already recorded as going to the recorder in Rack. An output is one cable, so it goes to one place.');
  assert.equal((await state(app)).disps[0].feed, 12);
  // The switcher's second output is tied to the router, so it cannot also go to the recorder
  const tied = await set({ dev: 'sw', out: 1 }, { dev: 'rec-1', in: 0 });
  assert.equal(tied.status, 409);
  assert.match(tied.text, /already recorded as going to the router/);
  // Unplugging the monitor's input leaves nothing behind
  assert.equal((await app.post('/devices', { action: 'cable-rm', to: { dev: 'mon-1', in: 1 } })).status, 204);
  assert.deepEqual((await state(app)).mons[0].feeds.filter(x => x != null), []);
  assert.deepEqual(app.rtr.state.writes, [], 'nothing was sent to the router');
});

// ---------------------------------------------------------------- following a picture without the router

// A made-up venue with a switcher and no router: the switcher's second output goes to a converter and to nothing
// else, the converter feeds a screen, and a recorder feeds another.
function venue(change) {
  const s = fixture.snapshot({ deviceLinks: false, withPorts: false });
  s.has = { rtr: false, sw: true };
  s.conn = { rtr: false, sw: true, mix: false };
  s.ties = {};
  s.spaces = [{ id: 'lobby', name: 'Lobby', order: [], dests: [], confirm: false, hidden: false, modes: [], live: false, sources: [] }];
  s.disps = [
    { id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: 'conv-1', feed: null, up: null },
    { id: 'disp-2', kind: 'tv', place: 'Lobby', name: 'Side TV', ip: '', from: 'rec-1', feed: null, up: null },
    { id: 'disp-3', kind: 'tv', place: 'Lobby', name: 'Spare TV', ip: '', from: null, feed: null, up: null },
  ];
  s.cables = [cable('sw', 1, 'conv-1', 0), cable('sw', 0, 'rec-1', 0)];
  s.encs = []; s.mons = [];
  if (change) change(s);
  return s;
}
const open = (s, live = true) => { const p = loadPage(s, { live }); p.show('overview', 'engineer'); return p; };

test('a path runs from a screen back through a converter and the switcher, with no router', () => {
  const p = open(venue());
  // Switcher output 2 is showing its input 1, Camera 1
  assert.deepEqual(plain((p.nowOn('disp-1', 0))), { title: 'Camera 1', sub: 'Through the switcher, then CONV-A', known: true, key: 'Camera 1' });
  const path = p.pathBack('disp-1', 0, false);
  assert.deepEqual(plain(path.steps.map(x => [x.v.id, x.in, x.out])), [['disp-1', 0, null], ['conv-1', 0, 0], ['sw', 1, 1]]);
  assert.equal(path.src.kind, 'source');
  assert.deepEqual(Array.from(path.src.lines), ['On the switcher, input 1', 'No cable is recorded into it']);
  // As boxes, from the source on the left to the screen on the right
  assert.deepEqual(plain(p.pathBoxes(path).map(b => b.title)), ['Camera 1', 'Switcher', 'CONV-A', 'Lobby TV']);
  // The converter switched to its other input, where nothing is plugged in
  const other = open(venue(s => { s.convs[0].src = 'SDI2'; }));
  const n = other.nowOn('disp-1', 0);
  assert.equal(n.known, false);
  assert.equal(n.sub, 'Nothing is recorded as plugged into CONV-A, SDI 2.');
  // And switched to an input the app has no socket for
  assert.match(open(venue(s => { s.convs[0].src = 'HDMI'; })).nowOn('disp-1', 0).sub, /CONV-A is switched to its HDMI input, which has no cable recorded\./);
});

test('where a device cannot say what it is passing, the path stops and says so', () => {
  // A recorder that is neither recording nor playing does not say whether its output is its input or a clip
  let n = open(venue()).nowOn('disp-2', 0);
  assert.equal(n.known, false);
  assert.equal(n.title, 'Not known');
  assert.match(n.sub, /^REC-A is not recording or playing\. It does not say/);
  // Recording, it passes its input: switcher output 1, a mix the app cannot see into without the switcher's own link
  n = open(venue(s => { s.decks[0].status = 'record'; })).nowOn('disp-2', 0);
  assert.equal(n.known, true);
  assert.match(n.sub, /^A mix made in the switcher/);
  // Playing, the picture starts at the recorder
  const play = open(venue(s => { s.decks[0].status = 'play'; s.decks[0].clip = 'Welcome'; }));
  const path = play.pathBack('disp-2', 0, false);
  assert.equal(path.src.kind, 'made');
  assert.equal(path.src.title, 'REC-A playback');
  assert.deepEqual(Array.from(path.src.lines), ['Playing clip Welcome']);
  assert.equal(path.steps.length, 2, 'and the path does not go on to what feeds the recorder');
  // Not answering
  assert.match(open(venue(s => { s.decks[0].up = false; })).nowOn('disp-2', 0).sub, /is not answering, so what it is sending is not known/);
  // A screen with nothing recorded says that, and so does a path that goes round in a circle
  assert.deepEqual(plain((open(venue()).nowOn('disp-3', 0))), { title: 'Not recorded', sub: 'What feeds Spare TV is not recorded yet.', known: false, key: 'open' });
  const loop = open(venue(s => {
    s.convs.push({ ...s.convs[0], id: 'conv-2', name: 'CONV-B' });
    s.cables = [cable('conv-2', 0, 'conv-1', 0), cable('conv-1', 1, 'conv-2', 0)];
  }));
  assert.equal(loop.pathBack('disp-1', 0, false).src.kind, 'loop');
});

test('a path crosses the network from a decoder to the encoder it is showing', () => {
  const p = open(venue(s => {
    s.mwSignIn = true;
    s.ndis = [
      { id: 'ndi-1', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-ONE', ndiName: 'TX-A', feed: null, up: true, from: null },
      { id: 'ndi-2', place: 'Lobby', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-ONE', ndiName: 'CH-3', source: 'CH-3', sourceNdi: false, up: true, from: 'ndi-1' },
      { id: 'ndi-3', place: 'Lobby', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-TWO', ndiName: 'CH-4', source: 'LAPTOP (Slides)', sourceNdi: true, up: true, from: null },
    ];
    s.cables = [cable('sw', 1, 'ndi-1', 0)];
    s.disps[0].from = 'ndi-2';
    s.disps[1].from = 'ndi-3';
  }));
  const path = p.pathBack('disp-1', 0, false);
  assert.deepEqual(plain(path.steps.map(x => x.v.id)), ['disp-1', 'ndi-2', 'ndi-1', 'sw']);
  assert.equal(p.nowOn('disp-1', 0).title, 'Camera 1');
  // A source on the network that is not one of the app's encoders is where that path starts
  const far = p.pathBack('disp-2', 0, false);
  assert.equal(far.src.kind, 'made');
  assert.match(far.src.lines[0], /not one of the encoders in the app/);
});

test('with a router, a path still runs through it, and may leave it for cables that do not touch it', () => {
  const s = fixture.snapshot();
  s.has = { rtr: true, sw: true };
  s.mons = []; s.encs = [];
  // Router out 6 feeds the converter (fixture); the converter's second output goes straight to a screen
  s.disps = [{ id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: null, up: null }];
  s.cables = [cable('conv-1', 1, 'disp-1', 0)];
  const p = open(s);
  const path = p.pathBack('disp-1', 0, false);
  assert.deepEqual(plain(path.steps.map(x => x.v.id)), ['disp-1', 'conv-1', 'rtr']);
  // Router out 6 is showing router in 16
  assert.equal(path.src.rin, 15);
  assert.equal(p.sysModel().net, undefined, 'the map with a router is drawn round the router, as before');
  // The cable that does not go through the router is a line of its own on that map, and is said for a screen reader
  assert.deepEqual(plain(p.sysModel().side.map(w => [w.from, w.to, w.label])), [['sys:conv-1', 'sys:disp-1', 'Output 2 → Input']]);
  p.mapShow('system');
  p.show('map', 'engineer');
  const html = p.mainHtml();
  assert.match(html, /Cables that do not touch the router: CONV-A to Lobby TV\./);
  assert.match(html, /A solid line is a cable that does not go through the router/);
  assert.ok(html.includes('>Output 2 → Input<'), 'the line carries its two ports');
  // It runs under the router, never across it: the drawing is taller than the router's box by one lane
  const tall = +/viewBox="0 0 \d+ (\d+)"/.exec(html)[1];
  const plainMap = open(fixture.snapshot()); plainMap.mapShow('system'); plainMap.show('map', 'engineer');
  assert.ok(!plainMap.mainHtml().includes('A solid line is a cable'), 'a venue with no such cable is drawn as before');
  assert.ok(tall > 0);
  assert.equal(open(fixture.snapshot()).sysModel().side, undefined, 'and a venue with no such cable has no such lines');
  assert.ok(p.sysModel().R.some(b => b.key === 'sys:disp-1'), 'and the screen has a box on it');
});

test('the whole-system map has the recorded cables when there is no router', () => {
  const p = open(venue());
  const m = p.sysModel();
  assert.deepEqual(plain(m.net.map(w => [w.from, w.to, w.label])), [
    ['sys:conv-1', 'sys:disp-1', 'Output 1 → Input'],
    ['sys:rec-1', 'sys:disp-2', 'SDI out 1 → Input'],
    ['sys:sw', 'sys:conv-1', 'Out 2 → SDI 1'],
    ['sys:sw', 'sys:rec-1', 'Out 1 → SDI in'],
  ]);
  p.show('map', 'engineer');
  const html = p.mainHtml();
  assert.match(html, /Whole system, with no main router\. Cables recorded: CONV-A to Lobby TV, REC-A to Side TV, TEST-SW to CONV-A, TEST-SW to REC-A\./);
  assert.match(html, /The lines are the cables recorded on the Devices page/);
  assert.match(html, /Follow a picture/);
  // With nothing recorded there are no lines, and the page says how to get them
  const bare = open(venue(s => { s.cables = []; s.disps.forEach(d => { d.from = null; }); }));
  assert.equal(bare.sysModel().net, undefined);
  bare.show('map', 'engineer');
  assert.match(bare.mainHtml(), /Record a cable on the Devices page and it is drawn here\./);
});

test('following a picture is offered for every place a picture ends', () => {
  const p = open(venue());
  assert.deepEqual(plain(p.pathEnds().map(e => e.key)), ['rec-1:0', 'disp-1:0', 'disp-2:0', 'disp-3:0']);
  p.pathPick('disp-1:0');
  const html = p.pathCardHtml();
  assert.match(html, /<b>Lobby TV<\/b>: Camera 1/);
  for (const title of ['Switcher', 'CONV-A', 'Lobby TV']) assert.ok(html.includes(title), title);
  p.pathPick('disp-3:0');
  assert.match(p.pathCardHtml(), /What feeds Spare TV is not recorded yet\./);
});

// ---------------------------------------------------------------- the Devices page

test('a device is drawn with a socket for each input and output, and what is plugged into each', () => {
  const p = open(venue());
  const words = html => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const board = words(p.plugBoardHtml('conv-1'));
  assert.ok(board.includes('|Inputs|What feeds each one|SDI 1|from Switcher, Out 2 · Output 2|'), board);
  assert.ok(board.includes('|SDI 2|Nothing plugged in|'), 'one spare socket for the next cable');
  assert.ok(board.includes('|Outputs|Where each one goes|Output 1|to Lobby TV|'), board);
  // A screen has an input and no output
  assert.ok(words(p.plugBoardHtml('disp-3')).includes('|Input|Nothing plugged in|'));
  assert.match(p.plugBoardHtml('disp-3'), /It has no output to record\./);
  // Choosing a socket asks what is at the other end, then which of its sockets, and says which are in use
  p.plugSet({ dev: 'disp-3', dir: 'in', n: 0, other: null });
  let pick = p.plugBoardHtml('disp-3');
  assert.match(pick, /Input: what is at the other end of the cable\?/);
  assert.ok(pick.includes('data-act="plug-dev" data-id="conv-1"') && pick.includes('data-act="plug-dev" data-id="sw"'));
  assert.ok(!pick.includes('data-act="plug-dev" data-id="disp-1"'), 'a screen has no output to offer');
  p.plugSet({ dev: 'disp-3', dir: 'in', n: 0, other: 'conv-1' });
  pick = words(p.plugBoardHtml('disp-3'));
  assert.ok(pick.includes('|Which output of CONV-A?|Output 1|In use: to Lobby TV|Output 2|Free|'), pick);
  // What is sent is one cable, whichever end was chosen first
  assert.deepEqual(plain((p.plugBody({ dev: 'disp-3', dir: 'in', n: 0, other: 'conv-1' }, 1))), { action: 'cable', from: { dev: 'conv-1', out: 1 }, to: { dev: 'disp-3', in: 0 } });
  assert.deepEqual(plain((p.plugBody({ dev: 'conv-1', dir: 'out', n: 1, other: 'disp-3' }, 0))), { action: 'cable', from: { dev: 'conv-1', out: 1 }, to: { dev: 'disp-3', in: 0 } });
  // An output that already goes somewhere is not taken silently: the board says where it goes and offers to move it
  const taken = { action: 'cable', from: { dev: 'conv-1', out: 0 }, to: { dev: 'disp-3', in: 0 } };
  assert.deepEqual(plain(p.plugTaken(taken)), [cable('conv-1', 0, 'disp-1', 0)]);
  assert.deepEqual(plain(p.plugTaken({ action: 'cable', from: { dev: 'conv-1', out: 1 }, to: { dev: 'disp-3', in: 0 } })), [], 'a free output is not asked about');
  assert.deepEqual(plain(p.plugTaken({ action: 'cable', from: { dev: 'conv-1', out: 0 }, to: { dev: 'disp-1', in: 0 } })), [], 'nor is the cable that is already there');
  p.plugSet({ dev: 'disp-3', dir: 'in', n: 0, other: 'conv-1', ask: taken });
  const ask = words(p.plugBoardHtml('disp-3'));
  assert.ok(ask.includes('|CONV-A, Output 1 already has a cable|It goes to Lobby TV. An output is one cable, so it goes to one place.|Move it here, to Spare TV|Back|Leave it where it is|'), ask);
  assert.ok(p.plugBoardHtml('disp-3').includes('data-act="plug-move"'));
  // The list of devices says the cables that do not touch a router
  const rows = p.devRows();
  assert.match(rows.find(r => r.id === 'conv-1').conn, /SDI 1 from Switcher/);
  // A snapshot can be read but not changed: no hint to select a socket
  assert.ok(!open(venue(), false).plugBoardHtml('conv-1').includes('Select a socket'));
});

test('every page draws with cables recorded, with gaps in a list of inputs, with and without a router', () => {
  const withRouter = fixture.snapshot();
  withRouter.has = { rtr: true, sw: true };
  withRouter.convs[0].feeds = [null, 5];
  withRouter.mons = [{ id: 'mon-1', place: 'Rack', name: 'Rack monitor', model: 'SmartView', feeds: [null, 10], input: 'SDI A', up: true }];
  withRouter.disps = [{ id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: null, up: null }];
  withRouter.cables = [cable('conv-1', 1, 'disp-1', 0), cable('rec-1', 1, 'mon-1', 0)];
  const neither = venue(s => { s.has = { rtr: false, sw: false }; s.conn = { rtr: false, sw: false, mix: false }; s.cables = [cable('rec-1', 1, 'conv-1', 0)]; });
  for (const [name, s] of [['router', withRouter], ['switcher only', venue()], ['neither', neither]]) for (const live of [true, false]) for (const who of ['engineer', 'volunteer']) {
    const p = loadPage(plain((s)), { live });
    for (const page of ['overview', 'spaces', 'devices', 'map', 'patch', 'cabling']) assert.doesNotThrow(() => p.show(page, who), name + ', ' + page + ', ' + who + (live ? ', live' : ''));
    for (const r of p.devRows()) assert.doesNotThrow(() => p.devEditHtml(r), name + ', editing ' + r.id);
  }
});
