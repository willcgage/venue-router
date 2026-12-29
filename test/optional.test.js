// The main router and the main switcher are each optional. These tests run the server and the page for a venue with
// only a router, only a switcher, and neither, and add and remove each one. Everything here is made up: the devices are
// the pretend ones in this folder, on this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { startApp, startBare } = require('./helpers');
const { startHub } = require('./pretend-hub');
const { loadPage } = require('./page');
const fixture = require('./fixture');

const LOOP = { VENUE_TEST_LOOPBACK: '1' };
// Waits for the feed to say what the test is waiting for
async function feedWhen(app, ok, what) {
  const until = Date.now() + 8000;
  let f = null;
  for (;;) {
    try { f = await app.feed(); if (ok(f)) return f; } catch (e) {}
    if (Date.now() > until) throw new Error('The feed never showed ' + what + '.');
    await new Promise(r => setTimeout(r, 100));
  }
}
const backups = app => fs.readdirSync(app.dir).filter(n => /^backup-/.test(n));

// ---------------------------------------------------------------- the server

test('a venue with only a router runs, and nothing about a switcher is asked or offered', async t => {
  const app = await startApp({ switcher: false });
  t.after(app.stop);
  const f = await app.feed();
  assert.deepEqual(f.has, { rtr: true, sw: false });
  assert.deepEqual(f.rtr.inL, fixture.router().inL);
  assert.deepEqual(f.sw.inL, [], 'a switcher that is not there has no inputs');
  assert.equal(f.sw.mix, null);
  assert.equal(f.conn.rtr, true);
  assert.equal(f.conn.sw, false);
  assert.equal((await app.get('/')).status, 200);
  assert.match((await app.get('/')).text, /VENUE_LIVE/, 'the page itself is served, not the waiting page');
  assert.doesNotMatch(app.log(), /main switcher/i, 'a switcher that is not there is never reported as not answering');
  // Normal service is the router's routes, with nothing for the switcher
  assert.equal((await app.post('/normal')).status, 204);
  assert.deepEqual(app.file('normal-service.json').RR, fixture.router().route);
  assert.deepEqual(app.file('normal-service.json').SR, []);
  // Renaming a switcher input, and a cable to a switcher, both say there is none
  await app.post('/auth/pin', { pin: '482915' });
  const cookie = (await app.post('/auth/login', { pin: '482915' })).cookie;
  let r = await app.post('/labels', { dev: 'sw', changes: [{ dir: 'in', port: 1, from: 'Camera 1', to: 'Wide' }] }, { cookie });
  assert.equal(r.status, 422);
  assert.match(r.text, /no main switcher/i);
  r = await app.post('/devices', { action: 'tie-add', dir: 'to', a: 0, b: 1 }, { cookie });
  assert.equal(r.status, 422);
  assert.match(r.text, /needs both/);
  assert.deepEqual(app.atemCalls(), [], 'nothing was ever asked of a switcher');
  assert.deepEqual(app.sw.state.connects, 0, 'the pretend switcher was never connected to');
});

test('a venue with only a switcher runs, and nothing that needs a router is done', async t => {
  const app = await startApp({ router: false, spaces: [{ id: 'hall', name: 'Hall', order: [], confirm: false, hidden: false, modes: [], live: true, sources: [] }], ports: null });
  t.after(app.stop);
  const f = await app.feed();
  assert.deepEqual(f.has, { rtr: false, sw: true });
  assert.deepEqual(f.sw.inL, fixture.switcher().inL);
  assert.equal(f.conn.mix, true);
  assert.deepEqual(f.rtr.outL, []);
  assert.match((await app.get('/')).text, /VENUE_LIVE/);
  // Normal service is what the router sends to each screen, so there is nothing to save
  let r = await app.post('/normal');
  assert.equal(r.status, 422);
  assert.match(r.text, /no main router/i);
  assert.equal(fs.existsSync(path.join(app.dir, 'normal-service.json')), false);
  // A live change has no router to go to
  r = await app.post('/route', { space: 'hall', out: 0, src: 0 });
  assert.notEqual(r.status, 204);
  // A router output cannot be recorded on a device
  r = await app.post('/devices', { action: 'screen-add', kind: 'tv', name: 'Hall TV', place: 'Hall' });
  assert.equal(r.status, 204);
  r = await app.post('/devices', { action: 'disp-src', id: 'disp-1', src: 'out:3' });
  assert.equal(r.status, 422);
  assert.match(r.text, /no main router/i);
  assert.equal(app.rtr.state.connects, 0, 'the pretend router was never connected to');
  assert.deepEqual(app.rtr.state.writes, []);
});

test('a venue with neither is still a record, and still watches its other devices', async t => {
  const app = await startApp({ router: false, switcher: false, spaces: null, ports: null, rooms: [{ id: 'room-chapel', place: 'Chapel' }] });
  t.after(app.stop);
  let f = await feedWhen(app, x => x.rooms.length === 1, 'the room switcher');
  assert.deepEqual(f.has, { rtr: false, sw: false });
  assert.deepEqual(f.conn, { rtr: false, sw: false, mix: false });
  assert.equal(f.rooms[0].place, 'Chapel', 'a room switcher is still watched');
  assert.match((await app.get('/')).text, /VENUE_LIVE/);
  assert.match(app.log(), /no main router or switcher/);
  // The record: a space, a screen in it, a patch panel
  assert.equal((await app.post('/spaces', [{ id: 'hall', name: 'Hall', order: [], confirm: false, hidden: false, modes: [], live: false, sources: [] }])).status, 204);
  assert.equal((await app.post('/devices', { action: 'screen-add', kind: 'projector', name: 'Hall projector', place: 'Hall' })).status, 204);
  assert.equal((await app.post('/panels', [{ id: 'p1', name: 'Rack panel', place: 'Rack room', jacks: [{ label: 'A1', to: 'Stage box' }] }])).status, 204);
  f = await feedWhen(app, x => x.disps.length === 1 && x.panels.length === 1, 'the screen and the panel');
  assert.equal(f.spaces[0].name, 'Hall');
  assert.deepEqual(f.spaces[0].dests, []);
  assert.equal(f.disps[0].name, 'Hall projector');
  assert.equal(app.file('venue.json').core.router, null);
  assert.equal(app.file('venue.json').core.switcher, null);
  // A search with no network named has nowhere to look, and says so instead of failing
  assert.equal((await app.get('/scan')).status, 400);
  assert.equal(app.rtr.state.connects + app.sw.state.connects, 0);
});

test('a main router and a main switcher can be added where there is none, and each removed again', async t => {
  const app = await startApp({ router: false, switcher: false, spaces: null, ports: null, env: LOOP });
  t.after(app.stop);
  const rtrAt = '127.0.0.1:' + app.rtr.port, swAt = '127.0.0.1:' + app.sw.port;
  const dev = body => app.post('/devices', body);

  // Add the router
  assert.equal((await dev({ action: 'add', role: 'router', ip: rtrAt, place: 'Rack room' })).status, 204);
  let f = await feedWhen(app, x => x.has.rtr && x.rtr.inL.length, 'the router');
  assert.deepEqual(f.has, { rtr: true, sw: false });
  assert.deepEqual(f.rtr.outL, fixture.router().outL);
  assert.equal(f.places.rtr, 'Rack room');
  assert.equal(app.file('venue.json').core.router, rtrAt);
  assert.match(app.log(), /added a main router/);
  // Add the switcher
  assert.equal((await dev({ action: 'add', role: 'switcher', ip: swAt })).status, 204);
  f = await feedWhen(app, x => x.has.sw && x.conn.mix && x.sw.inL.length, 'the switcher');
  assert.deepEqual(f.has, { rtr: true, sw: true });
  assert.deepEqual(f.sw.inL, fixture.switcher().inL);
  // With both, a cable between them can be recorded
  assert.equal((await dev({ action: 'tie-add', dir: 'to', a: 0, b: 1 })).status, 204);
  assert.deepEqual(app.file('venue.json').ties.toSwitcher, [[0, 1]]);

  // Removing needs the confirmation, and names what it is
  let r = await dev({ action: 'remove', id: 'sw' });
  assert.equal(r.status, 422);
  assert.match(r.text, /Confirm/);
  assert.equal((await app.feed()).has.sw, true, 'nothing happened without it');
  assert.equal((await dev({ action: 'remove', id: 'sw', confirm: true })).status, 204);
  f = await feedWhen(app, x => !x.has.sw, 'the switcher gone');
  assert.deepEqual(f.sw.inL, []);
  assert.equal(f.conn.mix, false);
  assert.deepEqual(f.ties, { toSwitcher: [], toRouter: [] }, 'the cables to it went with it');
  assert.equal(f.has.rtr, true, 'the router is untouched');
  assert.deepEqual(f.rtr.outL, fixture.router().outL);
  assert.equal(app.file('venue.json').core.switcher, null);
  assert.equal((await dev({ action: 'remove', id: 'sw', confirm: true })).status, 422, 'there is none to remove a second time');

  assert.equal((await dev({ action: 'remove', id: 'rtr', confirm: true })).status, 204);
  f = await feedWhen(app, x => !x.has.rtr, 'the router gone');
  assert.deepEqual(f.has, { rtr: false, sw: false });
  assert.deepEqual(f.rtr.outL, []);
  assert.equal(app.file('venue.json').core.router, null);
  assert.equal(backups(app).length, 2, 'the files were copied aside before each removal');
  assert.match(app.log(), /removed the main router from the app\. Nothing was sent to it/);

  assert.deepEqual(app.rtr.state.writes, [], 'adding and removing wrote nothing to the router');
  assert.deepEqual(app.sw.state.writes, [], 'nor to the switcher');
  assert.deepEqual(app.atemCalls(), []);
  // It is still up, and the page is still served
  assert.match((await app.get('/')).text, /VENUE_LIVE/);
});

test('removing the main router clears what was recorded against its ports, keeps the rest, and writes nothing to it', async t => {
  const app = await startApp({
    decks: [{ id: 'rec-1', place: 'Rack', ip: '10.255.255.1', feed: 4, returns: [6] }],
    disps: [{ id: 'disp-9', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: 9 }],
    panels: [{ id: 'p1', name: 'Rack panel', place: 'Rack', jacks: [{ label: 'A1', to: 'Stage box', patch: { dir: 'in', port: 2 } }, { label: 'A2', rtr: { dir: 'out', port: 7 } }] }],
  });
  t.after(app.stop);
  assert.equal((await app.post('/normal')).status, 204);
  let f = await app.feed();
  assert.ok(f.spaces[0].dests.length, 'the space has screens to begin with');
  assert.ok(f.ties.toSwitcher.length);
  const swPortsBefore = (await app.post('/ports', { set: [{ dev: 'sw', dir: 'in', port: 1, connected: 'Camera 1 body' }] })).status;
  assert.equal(swPortsBefore, 204);

  assert.equal((await app.post('/devices', { action: 'remove', id: 'rtr', confirm: true })).status, 204);
  f = await feedWhen(app, x => !x.has.rtr, 'the router gone');
  assert.deepEqual(f.has, { rtr: false, sw: true });
  assert.deepEqual(f.ties, { toSwitcher: [], toRouter: [] });
  assert.equal(f.decks[0].feed, null);
  assert.deepEqual(f.decks[0].returns, []);
  assert.ok(f.disps.length, 'the screens are still recorded');
  assert.ok(f.disps.every(d => d.feed === null), 'without their router outputs');
  assert.deepEqual(f.ports.rtr, { in: {}, out: {} });
  assert.deepEqual(f.ports.plates, { in: '', out: '' });
  assert.equal(f.ports.sw.in[1].connected, 'Camera 1 body', "the switcher's own port records stay");
  assert.equal(f.panels[0].jacks[0].label, 'A1', 'the panel and its jacks stay');
  assert.equal(f.panels[0].jacks[0].to, 'Stage box');
  assert.equal(f.panels[0].jacks[0].patch, null, 'without the router ports they were patched to');
  assert.equal(f.panels[0].jacks[1].rtr, undefined);
  assert.equal(f.spaces[0].name, 'Lobby', 'the space stays');
  assert.deepEqual(f.spaces[0].dests, []);
  assert.equal(f.spaces[0].live, false);
  assert.equal(f.normal, null);
  assert.equal(f.places.rtr, undefined);
  assert.equal(f.places.sw, 'Rack');
  assert.deepEqual(f.sw.inL, fixture.switcher().inL, 'the switcher is still watched');
  assert.equal(f.conn.mix, true);
  // The copy made first holds everything as it was
  const kept = backups(app).filter(n => /before-removing-main-router$/.test(n));
  assert.equal(kept.length, 1);
  const was = JSON.parse(fs.readFileSync(path.join(app.dir, kept[0], 'venue.json'), 'utf8'));
  assert.equal(was.decks[0].feed, 4);
  assert.ok(was.ties.toSwitcher.length);
  assert.ok(fs.existsSync(path.join(app.dir, kept[0], 'ports.json')));
  assert.deepEqual(app.rtr.state.writes, [], 'removing the router sent nothing to the router');
  assert.deepEqual(app.atemCalls(), [], 'and nothing to the switcher');
});

test('removing the main switcher clears its ties and port records, and leaves the router and its records alone', async t => {
  const app = await startApp({ decks: [{ id: 'rec-1', place: 'Rack', ip: '10.255.255.1', feed: 4, returns: [6] }] });
  t.after(app.stop);
  assert.equal((await app.post('/ports', { set: [{ dev: 'sw', dir: 'in', port: 1, connected: 'Camera 1 body' }] })).status, 204);
  assert.equal((await app.post('/normal')).status, 204);
  assert.equal((await app.post('/devices', { action: 'remove', id: 'sw', confirm: true })).status, 204);
  const f = await feedWhen(app, x => !x.has.sw, 'the switcher gone');
  assert.deepEqual(f.has, { rtr: true, sw: false });
  assert.deepEqual(f.ties, { toSwitcher: [], toRouter: [] });
  assert.deepEqual(f.ports.sw, { in: {}, out: {} });
  assert.deepEqual(f.ports.plates, fixture.ports().plates, 'the wall plate markings are about router ports, and stay');
  assert.equal(f.ports.rtr.in[5].connected, 'Handheld camera');
  assert.equal(f.decks[0].feed, 4);
  assert.deepEqual(f.normal.RR, fixture.router().route, "Normal service keeps the router's side");
  assert.deepEqual(f.normal.SR, []);
  assert.equal(f.places.sw, undefined);
  assert.deepEqual(f.rtr.outL, fixture.router().outL);
  assert.equal(backups(app).filter(n => /before-removing-main-switcher$/.test(n)).length, 1);
  assert.deepEqual(app.rtr.state.writes, []);
  assert.deepEqual(app.sw.state.writes, [], 'removing the switcher sent nothing to it');
  assert.deepEqual(app.atemCalls(), []);
});

test('first-time setup takes a router, a switcher or neither, and saves only what was chosen', async t => {
  const dirs = [];
  const fresh = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-')); dirs.push(d); return d; };
  const hub = await startHub(fixture.router());
  t.after(async () => { await hub.close(); dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })); });
  const core = d => JSON.parse(fs.readFileSync(path.join(d, 'venue.json'), 'utf8')).core;

  // Neither
  let dir = fresh(), app = await startBare(dir);
  t.after(() => app.stop());
  const form = (await app.get('/')).text;
  assert.match(form, /Set up Venue Router/);
  assert.match(form, /Start without either/);
  assert.doesNotMatch(form, /required/, 'neither address is demanded');
  let r = await app.post('/setup', {});
  assert.equal(r.status, 400, 'an empty form is not a choice');
  assert.match(JSON.parse(r.text).message, /Start without either/);
  assert.equal(fs.existsSync(path.join(dir, 'venue.json')), false);
  r = await app.post('/setup', { router: '8.8.8.8' });
  assert.equal(r.status, 400, 'only an address on your own network');
  r = await app.post('/setup', { skip: true });
  assert.equal(JSON.parse(r.text).ok, true);
  await app.gone;
  assert.deepEqual(core(dir), { router: null, switcher: null });
  // Started again, it is the app, not setup, and it stays that way
  app = await startBare(dir);
  const f = await app.feed();
  assert.deepEqual(f.has, { rtr: false, sw: false });
  assert.doesNotMatch((await app.get('/')).text, /Set up Venue Router/);
  await app.stop();

  // A router and no switcher. The address is checked by reading its greeting.
  dir = fresh(); app = await startBare(dir, LOOP);
  r = await app.post('/setup', { router: '127.0.0.1:' + hub.port, switcher: '' });
  assert.equal(JSON.parse(r.text).ok, true, r.text);
  await app.gone;
  assert.deepEqual(core(dir), { router: '127.0.0.1:' + hub.port, switcher: null });

  // A switcher and no router, at an address where nothing answers: offered to save without checking
  dir = fresh(); app = await startBare(dir);
  r = await app.post('/setup', { switcher: '10.255.255.1' });
  assert.equal(JSON.parse(r.text).ok, false);
  assert.equal(JSON.parse(r.text).canForce, true);
  r = await app.post('/setup', { switcher: '10.255.255.1', force: true });
  assert.equal(JSON.parse(r.text).ok, true);
  await app.gone;
  assert.deepEqual(core(dir), { router: null, switcher: '10.255.255.1' });
  assert.deepEqual(hub.state.writes, [], 'setup only reads a greeting');
});

test('a saved setup wins over addresses typed on the command line, even one with no router or switcher', async t => {
  const dirs = [];
  const fresh = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-')); dirs.push(d); return d; };
  const hub = await startHub(fixture.router());
  let app = null;
  t.after(async () => { if (app) await app.stop(); await hub.close(); dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })); });
  const core = d => JSON.parse(fs.readFileSync(path.join(d, 'venue.json'), 'utf8')).core;
  const at = '127.0.0.1:' + hub.port;

  // Nothing saved yet: a typed address is used, and saved
  let dir = fresh();
  app = await startBare(dir, {}, [at]);
  let f = await feedWhen(app, x => x.has.rtr && x.rtr.inL.length, 'the typed router');
  assert.deepEqual(f.has, { rtr: true, sw: false });
  assert.deepEqual(core(dir), { router: at, switcher: null });
  await app.stop();
  // Saved now: a different typed address changes nothing
  app = await startBare(dir, {}, ['10.255.255.1', '10.255.255.2']);
  f = await feedWhen(app, x => x.has.rtr && x.rtr.inL.length, 'the saved router');
  assert.deepEqual(f.has, { rtr: true, sw: false }, 'no switcher appeared from the command line');
  assert.deepEqual(core(dir), { router: at, switcher: null });
  assert.match(app.log(), /already saved/);
  await app.stop();

  // A setup that deliberately has neither stays that way, which is what a removal on the Devices page leaves
  dir = fresh();
  fs.writeFileSync(path.join(dir, 'venue.json'), JSON.stringify({ core: { router: null, switcher: null } }));
  app = await startBare(dir, {}, [at, '10.255.255.2']);
  f = await app.feed();
  assert.deepEqual(f.has, { rtr: false, sw: false });
  assert.deepEqual(core(dir), { router: null, switcher: null }, 'the file was not written over');
  await app.stop();
  // And after the router is removed in the app, typing it again at the next start does not bring it back
  dir = fresh();
  app = await startBare(dir, {}, [at]);
  await feedWhen(app, x => x.has.rtr && x.rtr.inL.length, 'the typed router');
  assert.equal((await app.post('/devices', { action: 'remove', id: 'rtr', confirm: true })).status, 204);
  await feedWhen(app, x => !x.has.rtr, 'the router gone');
  await app.stop();
  app = await startBare(dir, {}, [at]);
  f = await app.feed();
  assert.equal(f.has.rtr, false, 'removed stays removed');
  assert.deepEqual(hub.state.writes, []);
});

test('nothing is recorded against a main router or switcher that is not in the app', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-'));
  fs.writeFileSync(path.join(dir, 'venue.json'), JSON.stringify({ core: { router: null, switcher: null } }));
  const app = await startBare(dir);
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  // A port record, as an import or an older page might send it
  assert.equal((await app.post('/ports', { set: [{ dev: 'rtr', dir: 'out', port: 3, connected: 'Made-up screen' }, { dev: 'sw', dir: 'in', port: 1, connected: 'Made-up camera' }] })).status, 204);
  // A patch panel whose jacks name router ports
  assert.equal((await app.post('/panels', [{ id: 'p1', name: 'Rack panel', place: 'Rack', normal: [{ dir: 'out', port: 2 }, null],
    jacks: [{ label: 'A1', to: 'Stage box', patch: { dir: 'out', port: 2 } }, { label: 'A2', rtr: { dir: 'in', port: 4 } }] }])).status, 204);
  // A space set for live changes, with sources and a quick setting
  assert.equal((await app.post('/spaces', [{ id: 'hall', name: 'Hall', order: [1, 2], live: true, sources: [0, 1], modes: [{ name: 'Sunday', set: [['rtr', 1, 0], ['sw', 0, 1]] }] }])).status, 204);
  const f = await app.feed();
  assert.deepEqual(f.ports.rtr, { in: {}, out: {} });
  assert.deepEqual(f.ports.sw, { in: {}, out: {} });
  assert.deepEqual(f.panels[0].jacks.map(j => [j.label, j.to, j.patch, j.rtr]), [['A1', 'Stage box', null, undefined], ['A2', '', null, undefined]], 'labels and ends are kept, router ports are not');
  assert.equal(f.panels[0].normal, undefined);
  const hall = f.spaces.find(s => s.id === 'hall');
  assert.equal(hall.name, 'Hall');
  assert.equal(hall.live, false);
  assert.deepEqual(hall.sources, []);
  assert.deepEqual(hall.modes, []);
});

test('a screen can be recorded on an output of any device, and is a screen in its space without a router', async t => {
  const app = await startApp({ router: false });
  t.after(() => app.stop());
  const post = b => app.post('/devices', b);
  assert.ok((await post({ action: 'screen-add', kind: 'tv', name: 'Foyer TV', place: 'Foyer' })).status < 300);
  const id = (await feedWhen(app, x => x.disps.some(d => d.name === 'Foyer TV'), 'the new screen')).disps.find(d => d.name === 'Foyer TV').id;
  // On the second output of the main switcher
  assert.ok((await post({ action: 'disp-src', id, src: 'dev:sw|1' })).status < 300);
  let f = await feedWhen(app, x => x.disps.some(d => d.id === id && d.from), 'the screen on a switcher output');
  assert.deepEqual([f.disps.find(d => d.id === id).from, f.disps.find(d => d.id === id).feed], ['sw|1', null]);
  // An output the switcher does not have, and a device that is not in the app, are refused
  assert.ok((await post({ action: 'disp-src', id, src: 'dev:sw|99' })).status >= 400);
  assert.ok((await post({ action: 'disp-src', id, src: 'dev:made-up-1' })).status >= 400);
  // The page says what it is on and what that output carries, and counts it as a screen in its room
  f.spaces = [{ id: 'foyer', name: 'Foyer', order: [], dests: [], confirm: false, hidden: false, modes: [], live: false, sources: [] }];
  const p = loadPage(f);
  const d = p.spaceDisps(p.grp('foyer'));
  assert.equal(d.length, 1);
  const from = JSON.parse(JSON.stringify(p.dispFrom(d[0])));
  assert.equal(from.text, 'Switcher out 2 · ' + f.sw.outL[1]);
  assert.equal(from.now, f.sw.inL[f.sw.route[1]]);
  assert.equal(p.spaceScreensText(p.grp('foyer')), '1 screen');
  // Taking the switcher out of the app leaves the screen, with nothing recorded as feeding it
  assert.equal((await post({ action: 'remove', id: 'sw', confirm: true })).status, 204);
  f = await feedWhen(app, x => !x.has.sw, 'the switcher gone');
  assert.equal(f.disps.find(x => x.id === id).from, null);
});

test('the offline snapshot is written for a venue with only a router, and for one with neither', async t => {
  // Not the Sync kind: the pretend router answers from this same process
  const run = require('node:util').promisify(require('node:child_process').execFile);
  const dirs = [];
  const hub = await startHub(fixture.router());
  t.after(async () => { await hub.close(); dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })); });
  const take = async (core, typed = []) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-')); dirs.push(dir);
    if (core) fs.writeFileSync(path.join(dir, 'venue.json'), JSON.stringify({ core }));
    const said = (await run(process.execPath, [path.join(__dirname, '..', 'capture.js'), ...typed, '--data=' + dir], { timeout: 20000 })).stdout;
    const snap = JSON.parse(fs.readFileSync(path.join(dir, 'venue-snapshot.json'), 'utf8'));
    return { said, snap, page: loadPage(snap) };
  };
  const at = '127.0.0.1:' + hub.port;
  const r = await take({ router: at, switcher: null });
  assert.deepEqual(r.snap.has, { rtr: true, sw: false });
  assert.ok(r.snap.rtr.inL.length > 0);
  assert.deepEqual(r.snap.sw.inL, []);
  assert.match(r.said, /Switcher: none in the app/);
  assert.deepEqual(JSON.parse(JSON.stringify(r.page.has())), { rtr: true, sw: false });
  // A saved setup with neither wins over typed addresses, and still makes a snapshot
  const n = await take({ router: null, switcher: null }, [at]);
  assert.deepEqual(n.snap.has, { rtr: false, sw: false });
  assert.deepEqual(n.snap.rtr.inL, []);
  n.page.show('overview', 'engineer');
  assert.match(n.page.mainHtml(), /No main router or switcher/);
  assert.deepEqual(hub.state.writes, []);
});

// ---------------------------------------------------------------- the page

const none = () => ({ model: null, name: null, inL: [], outL: [], route: [], lock: [], own: [], take: [], present: null });
// The made-up venue as the server would send it with one or both main devices missing
function snap({ rtr = true, sw = true } = {}) {
  const s = fixture.snapshot({ deviceLinks: rtr, withPorts: rtr });
  s.has = { rtr, sw };
  s.conn = { rtr, sw, mix: sw };
  s.spaces = [{ id: 'lobby', name: 'Lobby', order: [], dests: rtr ? [6] : [], confirm: false, hidden: false, modes: [], live: false, sources: [] }];
  s.disps = [{ id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: rtr ? 6 : null, up: null }];
  s.encs = [{ id: 'enc-1', place: 'Rack', name: 'Stream', model: 'Streaming Encoder', ip: '10.0.0.30', feed: rtr ? 9 : null, status: 'Idle', up: true }];
  s.mons = [{ id: 'mon-1', place: 'Rack', name: 'Rack monitor', model: 'SmartView', feeds: rtr ? [10] : [], input: 'SDI A', up: true }];
  s.panels = [{ id: 'p1', name: 'Rack panel', place: 'Rack', jacks: [{ label: 'A1', to: 'Stage box', patch: rtr ? { dir: 'in', port: 2 } : null }] }];
  if (!rtr) { s.rtr = none(); delete s.places.rtr; }
  if (!sw) { s.sw = { ...none(), mix: null }; delete s.places.sw; }
  if (!rtr || !sw) s.ties = { toSwitcher: [], toRouter: [] };
  return s;
}
const CASES = [['both', {}], ['router only', { sw: false }], ['switcher only', { rtr: false }], ['neither', { rtr: false, sw: false }]];
const PAGES = ['overview', 'map', 'floor', 'patch', 'ports', 'panels', 'cabling', 'devices', 'spaces', 'teams', 'settings'];

test('every page draws in all four cases, for an engineer and for a volunteer, live and from a snapshot', () => {
  for (const [name, opt] of CASES) for (const live of [false, true]) {
    const p = loadPage(snap(opt), { live });
    for (const page of PAGES) {
      assert.doesNotThrow(() => p.show(page, 'engineer'), name + ', ' + page + (live ? ', live' : ''));
      assert.ok(p.mainHtml().length > 40, name + ', ' + page + ' drew something');
      assert.doesNotMatch(p.mainHtml(), /undefined|NaN/, name + ', ' + page + ' has no hole in its text');
    }
    assert.doesNotThrow(() => p.show('overview', 'volunteer'), name + ', volunteer');
    assert.doesNotMatch(p.mainHtml(), /undefined|NaN/);
  }
});

test('status dots show only the equipment there is', () => {
  const dots = opt => { const p = loadPage(snap(opt), { live: true }); p.show('overview', 'engineer'); return p.healthHtml(); };
  assert.match(dots({}), /Router/);
  assert.match(dots({}), /Switcher/);
  assert.match(dots({ sw: false }), /Router/);
  assert.doesNotMatch(dots({ sw: false }), /Switcher/);
  assert.doesNotMatch(dots({ rtr: false }), /Router/);
  assert.match(dots({ rtr: false }), /Switcher/);
  assert.equal(dots({ rtr: false, sw: false }), '');
});

test('a snapshot from before this was optional is read as having both', () => {
  const p = loadPage(fixture.snapshot());
  assert.deepEqual({ ...p.has() }, { rtr: true, sw: true });
  assert.equal(p.coreAddHtml(), '');
});

test('without a router, pages about router ports say so in one sentence and point at Devices', () => {
  for (const opt of [{ rtr: false }, { rtr: false, sw: false }]) {
    const p = loadPage(snap(opt), { live: true });
    for (const page of ['patch', 'cabling']) {
      p.show(page, 'engineer');
      assert.match(p.mainHtml(), /No main router/, page);
      assert.match(p.mainHtml(), /data-nav="devices"/, page);
      assert.doesNotMatch(p.mainHtml(), /<table/, page + ' has no empty table');
    }
    p.show('overview', 'engineer');
    assert.match(p.mainHtml(), /No main router/);
    assert.doesNotMatch(p.mainHtml(), /save-normal/, 'Normal service is not offered');
    assert.match(p.mainHtml(), /Lobby/, 'the spaces are still there');
    p.show('overview', 'volunteer');
    assert.match(p.mainHtml(), /Here is what is recorded/);
    assert.doesNotMatch(p.mainHtml(), /not answering/, 'missing equipment is not reported as broken');
    p.show('spaces', 'engineer');
    assert.doesNotMatch(p.mainHtml(), /data-sp-live/, 'live changes are not offered');
    assert.match(p.mainHtml(), /cannot change screens on the live system/);
  }
  // With a router and no switcher these pages are as they always were
  const r = loadPage(snap({ sw: false }), { live: true });
  r.show('patch', 'engineer');
  assert.match(r.mainHtml(), /<table/);
  r.show('overview', 'engineer');
  assert.match(r.mainHtml(), /save-normal/);
  r.show('spaces', 'engineer');
  assert.match(r.mainHtml(), /data-sp-live/);
});

test('the Ports page and the map offer only the devices there are', () => {
  const opts = o => JSON.parse(JSON.stringify(loadPage(snap(o)).mapOpts().map(x => x[0])));
  assert.deepEqual(opts({}), ['system', 'rooms', 'all', 'rtr', 'sw']);
  assert.deepEqual(opts({ sw: false }), ['system', 'rooms', 'all', 'rtr']);
  assert.deepEqual(opts({ rtr: false }), ['system', 'sw']);
  assert.deepEqual(opts({ rtr: false, sw: false }), ['system']);
  const ports = o => { const p = loadPage(snap(o), { live: true }); p.show('ports', 'engineer'); return p.mainHtml(); };
  const offered = h => (/<select id="port-dev">(.*?)<\/select>/.exec(h) || ['', ''])[1];
  assert.match(offered(ports({})), /Router.*Switcher/);
  assert.match(offered(ports({ sw: false })), /Router/);
  assert.doesNotMatch(offered(ports({ sw: false })), /Switcher/);
  assert.doesNotMatch(offered(ports({ rtr: false })), /Router/);
  assert.match(offered(ports({ rtr: false })), /Switcher/);
  assert.match(ports({ rtr: false, sw: false }), /No main router or switcher/);
  assert.doesNotMatch(ports({ rtr: false, sw: false }), /<table/);
});

test('the screens map has no switcher column, tick-box or filter when there is no switcher', () => {
  const cols = s => JSON.parse(JSON.stringify(loadPage(s).mapModel().cols));
  const bare = snap({ sw: false }); bare.convs = [];
  assert.deepEqual(cols(snap({})), ['src', 'r1', 'sw', 'r2']);
  assert.deepEqual(cols(bare), ['src', 'r2'], 'source, router, screen');
  // A converter still sits between two router ports, so its column stays, under its own name
  const conv = snap({ sw: false }); conv.convs = [{ id: 'conv-1', place: 'Rack', name: 'Scaler', model: 'Teranex', ip: '10.0.0.40', feeds: [11], returns: [12], up: true }];
  assert.deepEqual(cols(conv), ['src', 'r1', 'sw', 'r2']);
  const map = s => { const p = loadPage(s, { live: true }); p.show('map', 'engineer'); return p.mainHtml(); };
  assert.match(map(snap({})), /id="map-sw"/);
  assert.match(map(snap({})), /id="map-paths"/);
  assert.doesNotMatch(map(bare), /id="map-sw"|id="map-paths"|Through the switcher/);
  assert.match(map(conv), /id="map-sw"[^>]*>Converter</);
  assert.doesNotMatch(map(conv), /id="map-paths"/);
});

test('the whole-system map lists the devices without cabling when there is no router', () => {
  const p = loadPage(snap({ rtr: false }));
  const m = p.sysModel();
  assert.equal(m.rtr.title, 'No main router');
  const boxes = m.L.concat(m.R);
  assert.ok(boxes.some(b => b.key === 'sys:sw'), 'the switcher is on it');
  assert.ok(boxes.some(b => b.key === 'sys:enc-1'), 'so is every other device');
  assert.ok(boxes.every(b => b.feed == null && b.ret == null), 'no line is drawn to a router that is not there');
  assert.ok(boxes.every(b => !b.key.includes('src')), 'and no box for sources plugged into it');
  assert.ok(boxes.every(b => b.detail.every(d => !/router/i.test(d[0]))), 'nothing is headed for the router');
  assert.deepEqual(JSON.parse(JSON.stringify(boxes.filter(b => b.key.startsWith('sys:g:')).map(b => b.tag))), ['Space · 1 screen'], 'the screen recorded in the room is counted, router or not');
  // With a router and no switcher the router is in the middle as usual, with no word about a switcher
  const r = loadPage(snap({ sw: false })).sysModel();
  assert.notEqual(r.rtr.title, 'No main router');
  assert.ok(!r.L.some(b => b.key === 'sys:sw'));
  assert.ok(r.rtr.detail.every(d => !/switcher/i.test(d[0])));
});

test('the Devices page lists what there is, offers to add what is missing, and can remove either one', () => {
  const ids = o => loadPage(snap(o)).devRows().map(r => r.id);
  assert.ok(ids({}).includes('rtr') && ids({}).includes('sw'));
  assert.ok(ids({ sw: false }).includes('rtr') && !ids({ sw: false }).includes('sw'));
  assert.ok(!ids({ rtr: false }).includes('rtr') && ids({ rtr: false }).includes('sw'));
  assert.ok(!ids({ rtr: false, sw: false }).includes('rtr') && !ids({ rtr: false, sw: false }).includes('sw'));
  assert.ok(ids({ rtr: false, sw: false }).includes('enc-1'), 'the other devices are all still listed');

  // Adding
  const add = o => loadPage(snap(o), { live: true }).coreAddHtml();
  assert.equal(add({}), '');
  assert.match(add({ sw: false }), /No main switcher/);
  assert.match(add({ sw: false }), /data-act="core-add" data-role="switcher"/);
  assert.doesNotMatch(add({ sw: false }), /data-role="router"/);
  assert.match(add({ rtr: false }), /data-act="core-add" data-role="router"/);
  const both = add({ rtr: false, sw: false });
  assert.match(both, /No main router or switcher/);
  assert.match(both, /data-role="router"/);
  assert.match(both, /data-role="switcher"/);
  assert.match(both, /Nothing is sent to it/);
  // A snapshot has no server to add to, so it only says there is none
  assert.doesNotMatch(loadPage(snap({ rtr: false })).coreAddHtml(), /core-add/);

  // Removing: offered on each, and it says what goes with it before anything is done
  const p = loadPage(snap({}), { live: true });
  const edit = id => p.devEditHtml(p.devRows().filter(r => r.id === id)[0]);
  assert.match(edit('rtr'), /data-act="core-rm" data-id="rtr"[^>]*>Remove from the app/);
  assert.match(edit('sw'), /data-act="core-rm" data-id="sw"[^>]*>Remove from the app/);
  assert.match(p.coreRmText('rtr'), /cables between it and the switcher/);
  assert.match(p.coreRmText('rtr'), /router outputs and inputs set on each device/);
  assert.match(p.coreRmText('rtr'), /port records/);
  assert.match(p.coreRmText('rtr'), /Nothing is sent to the router/);
  assert.match(p.coreRmText('sw'), /cables between it and the router/);
  assert.match(p.coreRmText('sw'), /Nothing is sent to the switcher/);
  assert.match(p.coreRmText('sw'), /backup/);

  // With no router, a device's panel does not offer router ports to pick, and nothing is marked as still to set
  const q = loadPage(snap({ rtr: false }), { live: true });
  const rows = q.devRows();
  assert.ok(rows.filter(r => r.id !== 'disp-1').every(r => !r.unset), 'nothing is waiting for a router output');
  for (const id of ['enc-1', 'mon-1', 'rec-1', 'conv-1']) {
    const h = q.devEditHtml(rows.filter(r => r.id === id)[0]);
    assert.match(h, /There is no main router in the app/, id);
    assert.doesNotMatch(h, /Router out \d/, id);
  }
  const scr = q.devEditHtml(rows.filter(r => r.id === 'disp-1')[0]);
  // A screen can be on an output of any device, so without a router the others are still offered
  assert.doesNotMatch(scr, /A router output/);
  assert.match(scr, /<optgroup label="A switcher output"><option value="dev:sw\|0">/);
  assert.match(scr, /<optgroup label="Another device">.*value="dev:rec-1".*value="dev:conv-1"/);
  // The one switcher there is says why there are no cables to record
  assert.match(q.devEditHtml(rows.filter(r => r.id === 'sw')[0]), /Cables between the two are recorded here once both are added/);
  assert.doesNotMatch(q.devEditHtml(rows.filter(r => r.id === 'sw')[0]), /tie-add/);
});

test('a venue.json that cannot be read stops the app and is left as it is', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-')), file = path.join(dir, 'venue.json'), damaged = '{ "core": { "router": "10.0.0.12"';
  fs.writeFileSync(file, damaged);
  const app = await startBare(dir);
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  // No first-time setup is offered, which would save an empty setup over the file
  const page = await app.get('/');
  assert.equal(page.status, 503);
  assert.match(page.text, /venue\.json .* cannot be read/);
  assert.equal((await app.post('/setup', { skip: true })).status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), damaged);
  assert.deepEqual(fs.readdirSync(dir), ['venue.json']);
});

test('a main router and switcher that never answer do not keep the app hidden', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-'));
  // Nothing listens on these ports of this computer, so both are refused at once
  fs.writeFileSync(path.join(dir, 'venue.json'), JSON.stringify({ core: { router: '127.0.0.1:1', switcher: '127.0.0.1:2' } }));
  const app = await startBare(dir, { VENUE_START_WAIT_MS: '500' });
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.match((await app.get('/')).text, /Connecting to the router and switcher/);
  const f = await app.feed();
  assert.deepEqual(f.has, { rtr: true, sw: true });
  assert.equal(f.conn.rtr, false);
  assert.equal(f.conn.sw, false);
  assert.doesNotMatch((await app.get('/')).text, /Connecting to the router/);
  // The page draws every view from it, and the Devices page is there to put the address right
  const p = loadPage(f, { live: true });
  for (const v of ['overview', 'map', 'floor', 'patch', 'ports', 'panels', 'cabling', 'spaces', 'teams', 'settings', 'notes', 'devices']) p.show(v, 'engineer');
  assert.match(p.mainHtml(), /Main router<\/td>.*?Not answering.*?data-act="dev-edit" data-id="rtr"/);
  assert.match(p.healthHtml(), /bad/);
});
