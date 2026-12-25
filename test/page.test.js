// The page's own logic, run outside a browser on a made-up venue: following a picture, naming ports, the cabling
// read from labels, and the spreadsheet round trip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');
const fixture = require('./fixture');

const plain = x => JSON.parse(JSON.stringify(x));          // values made inside the page belong to another realm
const row = (rows, no) => rows.filter(r => r.no === no)[0];
const target = (rows, no) => row(rows, no).target;
const needsRename = (rows, no) => row(rows, no).checks.indexOf('Rename') >= 0;

test('a picture is followed from screen back to source', () => {
  const p = loadPage(fixture.snapshot());
  // Green Room (out 9) takes switcher output 2, which is on switcher input 1, which is fed by Camera A
  assert.deepEqual(plain(p.trace(8).map(h => h.port)), ['Router out 9', 'Router in 2', 'Switcher out 2', 'Switcher in 1', 'Router out 1', 'Router in 9']);
  assert.equal(p.describe(8).title, 'Camera A');
  // Foyer (out 8) takes Camera A straight from the router
  assert.deepEqual(plain(p.trace(7).map(h => h.port)), ['Router out 8', 'Router in 9']);
  assert.equal(p.describe(7).title, 'Camera A');
  // Lobby TV (out 7) takes switcher output 1, which is a mix made in the switcher
  const lobby = plain(p.trace(6));
  assert.equal(lobby[lobby.length - 1].internal, true);
  // A recorder's playback is where a path ends
  const viaDeck = loadPage({ ...fixture.snapshot(), rtr: { ...fixture.snapshot().rtr, route: fixture.router().route.map((v, o) => (o === 9 ? 6 : v)) } });
  const hops = plain(viaDeck.trace(9));
  assert.equal(hops[hops.length - 1].deck, 'rec-1');
});

test('the standard name follows where the cable goes', () => {
  const p = loadPage(fixture.snapshot());
  const ins = p.portRows('rtr', 'in'), outs = p.portRows('rtr', 'out');

  // Tied to the switcher: the switcher port, then the switcher's own name for it
  assert.equal(target(ins, 1), 'SW Out 1 - PGM out');
  assert.equal(needsRename(ins, 1), false);
  assert.equal(target(ins, 2), 'SW Out 2', 'a switcher output with no name of its own adds nothing');
  assert.equal(target(outs, 1), 'SW IN 1 - Camera 1');
  assert.equal(needsRename(outs, 1), false);
  assert.equal(target(outs, 2), 'SW IN 2 - Camera 2', 'a tie named without its switcher port gets one');
  assert.equal(needsRename(outs, 2), true);
  assert.equal(target(outs, 3), 'SW IN 3 - Graphics', 'the switcher is the master for a tie');
  assert.equal(target(outs, 4), 'SW IN 4');

  // To a recorder or converter: left as it is
  for (const [rows, no] of [[ins, 7], [ins, 8], [outs, 5], [outs, 6]]) {
    assert.equal(target(rows, no), row(rows, no).l);
    assert.equal(needsRename(rows, no), false);
  }

  // Which ports are on a wall plate is the list an Engineer saved, and nothing else
  assert.equal(p.portsText(p.platePorts('in')), '3-4, 6, 10-16');
  assert.equal(p.portsText(p.platePorts('out')), '8, 11-16');

  // On a wall plate: the equipment and the plate, in the order the signal travels. An input reads equipment then
  // plate; an output reads plate then equipment. With nothing known to be plugged in, the plate alone
  assert.equal(target(ins, 3), 'Podium RTR-IN-3', 'a leading port number is dropped');
  assert.equal(row(ins, 4).l, 'RTR-IN-4 Stage camera');
  assert.equal(target(ins, 4), 'Stage camera RTR-IN-4', 'an input label written plate first is turned round');
  assert.equal(needsRename(ins, 4), true);
  assert.equal(row(ins, 4).plate, 'RTR-IN-4');
  assert.equal(target(ins, 6), 'Handheld camera RTR-IN-6', 'what the register says is connected is used');
  assert.equal(target(ins, 10), 'RTR-IN-10');
  assert.equal(needsRename(ins, 10), false);
  assert.equal(target(outs, 8), 'RTR-OUT-8 Foyer');
  assert.equal(row(outs, 8).plate, 'RTR-OUT-8');

  // Anywhere else, such as equipment in the rack: just what it is for, with no plate name put in front
  assert.equal(target(ins, 5), 'Playback 2', 'a status note is dropped');
  assert.equal(needsRename(ins, 5), true);
  assert.equal(target(ins, 9), 'Camera A');
  assert.equal(needsRename(ins, 9), false);
  assert.equal(target(outs, 7), 'Lobby TV');
  assert.equal(needsRename(outs, 7), false);
  assert.equal(row(outs, 7).plate, '');

  assert.equal(p.renameCount(), ins.concat(outs).filter(r => r.checks.indexOf('Rename') >= 0).length);
  assert.ok(plain(p.findings()).some(f => /not named to the standard/.test(f.t)));
});

test('the standard can be overridden, and is off until plates are set', () => {
  const reg = fixture.ports();
  reg.rtr.out[6] = { want: 'Lobby' };
  reg.rtr.in[8] = { want: 'Same' };
  reg.rtr.in[9] = { want: 'same' };
  reg.sw = { in: { 1: { want: 'A camera name that is far too long' } }, out: {} };
  const p = loadPage({ ...fixture.snapshot(), ports: reg });
  assert.equal(target(p.portRows('rtr', 'out'), 7), 'Lobby', 'a new label replaces the standard name');
  const ins = p.portRows('rtr', 'in');
  assert.ok(row(ins, 9).checks.indexOf('Name used twice') >= 0);
  assert.ok(row(ins, 10).checks.indexOf('Name used twice') >= 0);
  assert.ok(row(p.portRows('sw', 'in'), 1).checks.indexOf('Over 20 characters') >= 0);
  assert.equal(p.portRows('sw', 'in').length, 4, 'a switcher lists its real inputs only');

  const off = loadPage(fixture.snapshot({ withPorts: false }));
  assert.equal(off.renameCount(), 0);
  assert.ok(off.portRows('rtr', 'in').every(r => r.target === ''));

  // A port not known to feed a recorder, and not on a plate, keeps its own name
  const loose = loadPage(fixture.snapshot({ deviceLinks: false }));
  assert.equal(target(loose.portRows('rtr', 'out'), 5), 'REC-IN-01');
});

test('an engineer can say which ports have wall plates', () => {
  const reg = fixture.ports();
  reg.plates.outOn = '1-7';      // includes ties and a recorder input, which are never plates
  reg.plates.inOn = 'none';
  const p = loadPage({ ...fixture.snapshot(), ports: reg });
  const ins = p.portRows('rtr', 'in'), outs = p.portRows('rtr', 'out');
  assert.equal(target(outs, 7), 'RTR-OUT-7 Lobby TV', 'a port in the range gets its plate name');
  assert.equal(target(outs, 8), 'Foyer', 'a port left out of the range loses it, even if its label looks like a plate port');
  assert.equal(target(outs, 1), 'SW IN 1 - Camera 1', 'a tie stays a tie inside a plate range');
  assert.equal(row(outs, 1).plate, '');
  assert.equal(target(outs, 5), 'REC-IN-01', 'a recorder port stays as it is inside a plate range');
  assert.equal(target(ins, 4), 'Stage camera', 'with no input plates, a plate name is taken off');
  assert.equal(p.portsText(p.platePorts('in')), '');

  assert.equal(p.portsText(p.parsePorts('66-96, 113–120; 5 5  200 9-7', 120)), '5, 7-9, 66-96, 113-120', 'either dash, any separator, reversed ranges, nothing past the last port');
  assert.equal(p.portsText(p.parsePorts('none', 120)), '');
  assert.equal(p.portsText(p.parsePorts('camera, stage', 120)), '');
});

test('a port is unnamed only when its label is empty, and a plate is called by what is recorded on it', () => {
  const p = loadPage(fixture.snapshot());
  assert.equal(p.plainIn('RTR-IN-6'), false);
  assert.equal(p.inName(5), 'Handheld camera');
  assert.equal(p.plainIn('RTR-IN-10'), false, 'a plate marking is a name: the port is cabling, not unnamed');
  assert.equal(p.plainOut('RTR-OUT-12'), false);
  // Unnamed means empty. Wording is never read as a placeholder, and a plate marking counts only in the pattern the Engineer set
  assert.equal(p.plainOut('SW IN 4'), false);
  assert.equal(p.plainOut('Output 12'), false);
  assert.equal(p.plainIn('Input 3'), false);
  assert.equal(p.plainOut(''), true);
  assert.equal(p.plainIn('  '), true);
  const none = fixture.snapshot(); none.ports.plates = { in: '', out: '' };
  const q = loadPage(none);
  assert.equal(q.plainOut('RTR-OUT-12'), false, 'with no plate pattern set, no wording is read as a plate');
  assert.equal(q.plainOut(''), true);
});

test('cabling is never worked out from the wording of a label', () => {
  // The fixture's router has outputs named REC-IN-01 and TRNX-IN-1A, and a recorder and a converter with nothing set
  const unset = loadPage(fixture.snapshot({ deviceLinks: false }));
  const rec = unset.devRows().filter(r => r.id === 'rec-1')[0], conv = unset.devRows().filter(r => r.id === 'conv-1')[0];
  assert.equal(rec.sug, null);
  assert.equal(conv.sug, null);
  assert.equal(rec.unset, true, 'it is shown as still to set, not filled in');
  // A label is shown as it is: a number someone typed in front of a name is part of the name
  assert.equal(unset.clean('91: Side screen'), '91: Side screen');
  assert.equal(unset.clean('RTR-OUT-12 Side screen'), 'Side screen', 'the plate marking set on the Ports page is taken off');
  assert.equal(unset.clean('RTR-OUT-12'), 'RTR-OUT-12');
  const none = fixture.snapshot(); none.ports.plates = { in: '', out: '' };
  assert.equal(loadPage(none).clean('RTR-OUT-12 Side screen'), 'RTR-OUT-12 Side screen', 'with no marking set, nothing is taken off');
});

test('the whole-system view has every device in it', () => {
  const m = loadPage(fixture.snapshot()).sysModel();
  const left = plain(m.L.map(b => b.title)), right = plain(m.R.map(b => b.title));
  assert.ok(left.indexOf('TEST-SW') >= 0 && left.indexOf('CONV-A') >= 0 && left.indexOf('REC-A') >= 0);
  assert.ok(right.indexOf('Lobby') >= 0);
  assert.equal(m.rtr.title, 'TEST-RTR');
  assert.equal(m.L.filter(b => b.title === 'REC-A')[0].feed, 'Out 5');
  assert.equal(m.L.filter(b => b.title === 'CONV-A')[0].ret, 'In 8');
});

test('the port list survives a trip through a spreadsheet', () => {
  const p = loadPage(fixture.snapshot());
  const csv = p.portsCsv(), rows = plain(p.parseCsv(csv));
  assert.deepEqual(rows[0].slice(0, 5), ['Device', 'Direction', 'Port', 'Plate', 'Hardware label']);
  assert.equal(rows.length, 1 + 16 + 16 + 4 + 2, 'router inputs and outputs, switcher real inputs and outputs');
  assert.equal(plain(p.readPortsCsv(csv, 'same.csv')).changes.length, 0, 'an untouched export changes nothing');

  // Edit it the way a spreadsheet would: sorted differently, one field with a comma, one mangled into a date
  const head = rows[0], col = name => head.indexOf(name);
  const body = rows.slice(1).reverse();
  const find = (dev, dir, port) => body.filter(r => r[0] === dev && r[1] === dir && r[2] === String(port))[0];
  find('Router', 'Input', 9)[col('Plate is in')] = 'Stage, left side';
  find('Router', 'Input', 9)[col('Status')] = 'Spare';
  find('Router', 'Output', 7)[col('New label')] = '1-Feb';
  find('Switcher', 'Input', 2)[col('Connected')] = 'Wide shot';
  find('Router', 'Input', 3)[col('Hardware label')] = 'typed into the wrong column';
  find('Router', 'Input', 4)[col('Status')] = 'Broken';
  body.push(['Router', 'Sideways', '3'], ['Nowhere', 'Input', '1']);
  const edited = [head].concat(body).map(r => r.map(p.csvCell).join(';')).join('\n');   // semicolons and bare newlines, as some spreadsheets save

  const back = plain(p.readPortsCsv(edited, 'edited.csv'));
  assert.equal(back.error, undefined);
  assert.deepEqual(back.changes.map(c => c.label).sort(), ['Router input 9', 'Router output 7', 'Switcher input 2']);
  const cam = back.changes.filter(c => c.label === 'Router input 9')[0];
  assert.equal(cam.rec.room, 'Stage, left side');
  assert.equal(cam.rec.status, 'spare');
  assert.equal(cam.port, 8);
  assert.equal(back.changes.filter(c => c.label === 'Switcher input 2')[0].dev, 'sw');
  assert.equal(back.warn.length, 4, 'skipped rows, a changed hardware label, a date, an unknown status');

  assert.ok(p.readPortsCsv('just,some,text\n1,2,3', 'x.csv').error);
});

test('sorting and port lists read naturally', () => {
  const p = loadPage(fixture.snapshot());
  assert.equal(p.ranges([0, 1, 2, 5, 8, 9]), '1–3, 6, 9, 10');
  const list = [{ v: 'Camera 10' }, { v: '' }, { v: 'Camera 2' }, { v: 'camera 1' }], get = x => x.v;
  assert.deepEqual(plain(p.sortRows(list, { k: 'v', dir: 1 }, get)).map(get), ['camera 1', 'Camera 2', 'Camera 10', '']);
  assert.deepEqual(plain(p.sortRows(list, { k: 'v', dir: -1 }, get)).map(get), ['Camera 10', 'Camera 2', 'camera 1', ''], 'empty stays last either way');
  assert.equal(p.sortRows(list, null, get), list);
});

test('a patch panel is one more step in a path, and its open jacks are counted', () => {
  const panels = [{ id: 'a', name: 'Video patch A', place: 'Rack room', jacks: [
    { label: 'TV1', to: 'Wall plate behind the lobby TV', patch: { dir: 'out', port: 6 } },   // router out 7, Lobby TV
    { label: 'STAGE-L', to: 'Stage left floor box', patch: { dir: 'in', port: 8 } },          // router in 9, Camera A
    { label: 'TV2', to: '', patch: null },
    { label: '', to: '', patch: { dir: 'out', port: 6 } },                                    // a second jack on the same port
  ] }];
  const p = loadPage({ ...fixture.snapshot(), panels });

  assert.equal(p.patchOf('out', 6).jack.label, 'TV1');
  assert.equal(p.patchOf('out', 9), null);
  assert.deepEqual(plain(p.panelStats(p.patchOf('out', 6).panel)), { open: 1, clash: 2, diff: 0 });

  // The port list says where a patched port really goes
  assert.equal(row(p.portRows('rtr', 'out'), 7).auto, 'Video patch A · TV1, to Wall plate behind the lobby TV');
  assert.equal(row(p.portRows('rtr', 'in'), 9).auto, 'Video patch A · STAGE-L, to Stage left floor box');
  assert.equal(row(p.portRows('rtr', 'out'), 1).auto, 'Switcher in 1 · Camera 1', 'a tie is still a tie');

  // Foyer (out 8) shows Camera A, which comes in through the panel: source, panel, router, screen
  const foyer = plain(p.chainBoxes(p.trace(7), { d: 7 }));
  assert.deepEqual(foyer.map(b => b.title), ['Camera A', 'Video patch A', 'Router', '8: Foyer'].map((t, i) => (i === 3 ? foyer[3].title : t)));
  assert.deepEqual(foyer[1].lines, ['Jack 2 · STAGE-L', 'To Stage left floor box']);
  // Lobby TV (out 7) leaves through the panel: the panel is the last step before the screen
  const lobby = plain(p.chainBoxes(p.trace(6), { d: 6 }));
  assert.equal(lobby[lobby.length - 2].title, 'Video patch A');
  assert.deepEqual(lobby[lobby.length - 2].lines, ['Jack 1 · TV1', 'To Wall plate behind the lobby TV']);

  // With no panels recorded, nothing changes
  const none = loadPage(fixture.snapshot());
  assert.equal(plain(none.chainBoxes(none.trace(7), { d: 7 })).length, foyer.length - 1);
});

test('a panel with a saved normal marks every jack that is patched differently', () => {
  const out = port => ({ dir: 'out', port }), inp = port => ({ dir: 'in', port });
  const panels = [{ id: 'a', name: 'Video patch A', place: 'Rack room',
    jacks: [
      { label: 'TV1', to: 'Lobby TV plate', patch: out(6) },        // as normal
      { label: 'TV2', to: 'Foyer TV plate', patch: out(8) },        // moved: normally out 8 (index 7)
      { label: 'TV3', to: '', patch: null },                        // unplugged: normally out 10
      { label: 'STAGE-L', to: 'Stage left', patch: inp(8) },        // plugged in where nothing normally goes
      { label: 'SPARE', to: '', patch: null },                      // open, as normal
    ],
    normal: [out(6), out(7), out(9), null, null] }];
  const p = loadPage({ ...fixture.snapshot(), panels });
  const panel = p.patchOf('out', 6).panel;
  assert.deepEqual([0, 1, 2, 3, 4].map(k => p.jackDiffers(panel, k)), [false, true, true, true, false]);
  assert.deepEqual(plain(p.panelStats(panel)), { open: 2, clash: 0, diff: 3 });
  assert.ok(plain(p.findings()).some(f => f.nav === 'panels' && /Video patch A: 3 jacks are not patched as normal/.test(f.t)));

  // In a path, a jack that is not as normal says so
  const moved = plain(p.chainBoxes(p.trace(8), { d: 8 }));
  const box = moved.filter(b => b.title === 'Video patch A')[0];
  assert.ok(box.lines.indexOf('Not the normal patch') >= 0);
  assert.equal(box.warn, true);
  const fine = plain(p.chainBoxes(p.trace(6), { d: 6 })).filter(b => b.title === 'Video patch A')[0];
  assert.equal(fine.lines.indexOf('Not the normal patch'), -1);

  // Until a normal is saved, nothing is marked
  const unsaved = loadPage({ ...fixture.snapshot(), panels: [{ ...panels[0], normal: undefined }] });
  assert.equal(unsaved.panelStats(unsaved.patchOf('out', 6).panel).diff, 0);
  assert.ok(!plain(unsaved.findings()).some(f => f.nav === 'panels'));
});

test('patch panels are drawn on the whole-system view, on the side their patches are on', () => {
  const panels = [{ id: 'a', name: 'Video patch A', place: 'Rack room', jacks: [
    { label: 'TV1', to: 'Lobby TV plate', patch: { dir: 'out', port: 6 } },
    { label: 'TV2', to: '', patch: { dir: 'out', port: 7 } },
    { label: 'STAGE-L', to: 'Stage left', patch: { dir: 'in', port: 8 } },
    { label: 'SPARE', to: '', patch: null },
  ], normal: [{ dir: 'out', port: 6 }, null, { dir: 'in', port: 8 }, null] }, { id: 'b', name: 'Empty panel', place: '', jacks: [{ label: '', to: '', patch: null }] }];
  const m = loadPage({ ...fixture.snapshot(), panels }).sysModel();
  const left = plain(m.L.filter(b => b.title === 'Video patch A')), right = plain(m.R.filter(b => b.title === 'Video patch A'));
  assert.equal(left.length, 1);
  assert.equal(right.length, 1);
  assert.equal(left[0].ret, 'In 9');
  assert.equal(left[0].feed, undefined);
  assert.equal(right[0].feed, 'Out 7, 8');
  assert.equal(right[0].warn, true, 'TV2 is not as normal');
  assert.equal(left[0].warn, false);
  assert.ok(right[0].lines.some(l => /1 jack is not as normal/.test(l)));
  assert.ok(right[0].lines.some(l => /1 jack open/.test(l)));
  assert.equal(right[0].detail.length, 2);
  assert.ok(!plain(m.L.concat(m.R)).some(b => b.title === 'Empty panel'), 'a panel with nothing patched has nothing to draw');

  // An input that comes in through a panel is shown on the panel, not counted again as a loose source
  const without = loadPage(fixture.snapshot()).sysModel();
  assert.equal(parseInt(m.L[0].title, 10), parseInt(without.L[0].title, 10) - 1);
});

test('a wall plate can carry its own marking', () => {
  const reg = fixture.ports();
  reg.plates.outOn = '7-9, 12';
  reg.rtr.out[6] = { plate: 'TV-LOBBY', room: 'Lobby' };          // router out 7, labelled "Lobby TV"
  reg.rtr.out[7] = { plate: 'FOYER' };                            // router out 8, labelled "8: Foyer"
  reg.rtr.out[8] = { plate: 'GR1', connected: 'GR1 confidence' }; // router out 9, labelled "Green Room"
  const p = loadPage({ ...fixture.snapshot(), ports: reg });
  const outs = p.portRows('rtr', 'out');

  assert.equal(row(outs, 7).plate, 'TV-LOBBY');
  assert.equal(target(outs, 7), 'TV-LOBBY Lobby TV', 'its own marking goes in front, like any plate name');
  assert.equal(target(outs, 8), 'FOYER', 'when the marking and the description say the same thing, it is said once');
  assert.equal(target(outs, 9), 'GR1 confidence', 'a description that already starts with the marking is not given it twice');
  assert.equal(row(outs, 12).plate, 'RTR-OUT-12', 'a plate with no marking of its own uses the usual one');

  // The sheet for the label maker: every wall plate, then every patch panel jack with something recorded
  const withPanel = loadPage({ ...fixture.snapshot(), ports: reg, panels: [{ id: 'a', name: 'Video patch A', place: 'Rack room', jacks: [
    { label: 'TV-LOBBY', to: 'Lobby TV plate', patch: { dir: 'out', port: 6 } }, { label: '', to: '', patch: null }, { label: 'SPARE-2', to: '', patch: null }] }] });
  const sheet = plain(withPanel.plateSheetRows());
  assert.deepEqual(sheet.plates.filter(r => r.own).map(r => r.mark).sort(), ['FOYER', 'GR1', 'TV-LOBBY']);
  assert.equal(sheet.plates[0].where, 'Lobby', 'plates with a place recorded come first');
  const lobby = sheet.plates.filter(r => r.mark === 'TV-LOBBY')[0];
  assert.deepEqual([lobby.what, lobby.port], ['Lobby TV', 'Router out 7']);
  assert.ok(sheet.plates.some(r => r.mark === 'RTR-IN-4' && r.what === 'Stage camera' && r.port === 'Router in 4'));
  assert.deepEqual(sheet.jacks.map(j => [j.jack, j.label, j.patch]), [[1, 'TV-LOBBY', 'Router out 7 · Lobby TV'], [3, 'SPARE-2', 'Open']], 'a jack with nothing recorded is left off');
});

test('an information button carries its text and says what it is about', () => {
  const p = loadPage(fixture.snapshot());
  const html = p.info('demo', 'About the demo', ['First point.', 'Second point.']);
  assert.ok(html.includes('<button type="button" class="infobtn" data-info="demo" aria-expanded="false" aria-label="About the demo">i</button>'));
  assert.match(html, /role="note"/);
  assert.equal(html.split('class="ip"').length - 1, 2);
  assert.ok(!/<p[ >]/.test(html), 'no paragraph tags, because the button often sits inside a paragraph or heading');
  assert.equal(p.info('demo', 'About the demo', 'One sentence.').split('class="ip"').length - 1, 1);
});

test('labels can be saved as a file for a label maker, and sized to fit when printed', () => {
  const reg = fixture.ports();
  reg.plates.outOn = '7';
  reg.rtr.out[6] = { room: 'Lobby', connected: 'Lobby TV', plate: 'TV-LOBBY' };
  const p = loadPage({ ...fixture.snapshot(), ports: reg, panels: [{ id: 'a', name: 'Video patch A', place: 'Rack room', jacks: [
    { label: 'MON1', to: 'Control room', patch: { dir: 'out', port: 6 } }, { label: '', to: 'Somewhere', patch: null }] }] });
  const rows = p.parseCsv(p.labelsCsv(false));
  assert.deepEqual(plain(rows[0]), ['Label', 'Kind', 'Where', 'For', 'Wired to']);
  assert.deepEqual(plain(rows.filter(r => r[0] === 'TV-LOBBY')), [['TV-LOBBY', 'Wall plate', 'Lobby', 'Lobby TV', 'Router out 7']]);
  assert.deepEqual(plain(rows.filter(r => r[1] === 'Patch panel jack')), [['MON1', 'Patch panel jack', 'Video patch A, Rack room, jack 1', 'Control room', 'Router out 7 · Lobby TV']], 'a jack with no label is left out: there is nothing to print');
  const own = p.parseCsv(p.labelsCsv(true)).filter(r => r[1] === 'Wall plate');
  assert.deepEqual(plain(own.map(r => r[0])), ['TV-LOBBY'], 'only plates with their own marking, when asked');

  // text fills the height of a short marking and shrinks to the width for a long one
  assert.ok(Math.abs(p.labelFont('MON1', 38, 13) - 13 * 0.62) < 0.01);
  const long = p.labelFont('RTR-OUT-120 STAGE LEFT', 38, 13);
  assert.ok(long < 13 * 0.62 && long * 0.62 * 'RTR-OUT-120 STAGE LEFT'.length <= 34.01, 'a long marking still fits across the label');
});

test('the Plate column of a spreadsheet is read back in, only for ports that have a plate', () => {
  const p = loadPage(fixture.snapshot());
  const file = cells => 'Device,Direction,Port,Plate\r\n' + cells.map(c => c.join(',')).join('\r\n') + '\r\n';
  const got = p.readPortsCsv(file([['Router', 'Output', 8, 'FOYER'], ['Router', 'Output', 12, 'RTR-OUT-12'], ['Router', 'Output', 13, ''], ['Router', 'Output', 1, 'WRONG']]), 'x.csv');
  assert.equal(got.error, undefined);
  assert.deepEqual(plain(got.changes.map(c => [c.dir, c.port, c.rec.plate, c.diffs])), [['out', 7, 'FOYER', [{ name: 'Plate', from: 'RTR-OUT-8', to: 'FOYER' }]]],
    'the usual marking and an empty cell change nothing');
  assert.ok(got.warn.some(w => /no wall plate/.test(w)), 'a marking on a port tied to the switcher is left out, and said so');

  // the usual marking clears an own one
  const reg = fixture.ports();
  reg.rtr.out[7] = { plate: 'FOYER' };
  const back = loadPage({ ...fixture.snapshot(), ports: reg }).readPortsCsv(file([['Router', 'Output', 8, 'RTR-OUT-8']]), 'x.csv');
  assert.deepEqual(plain(back.changes.map(c => [c.port, c.rec.plate])), [[7, '']]);
});

test('the rename card stays off the page until it has something to say', () => {
  const fresh = loadPage(fixture.snapshot({ withPorts: false }));
  assert.equal(fresh.renameShown('rtr'), false, 'no plates set up: nothing is proposed, so no card');
  assert.equal(fresh.renameShown('sw'), false);
  const setUp = loadPage(fixture.snapshot());
  assert.equal(setUp.renameShown('rtr'), true, 'with the naming check on, the router card is there');
  assert.equal(setUp.renameShown('sw'), false, 'no switcher input has a new label waiting');
  const reg = fixture.ports();
  reg.sw = { in: { 1: { want: 'Cam 1 wide' } }, out: {} };
  assert.equal(loadPage({ ...fixture.snapshot(), ports: reg }).renameShown('sw'), true);
  const undoable = loadPage({ ...fixture.snapshot({ withPorts: false }), renames: [{ id: 'a', t: 1, dev: 'rtr', undo: false, changes: [{ dir: 'in', port: 2, from: 'a', to: 'b' }] }] });
  assert.equal(undoable.renameShown('rtr'), true, 'a rename that can be undone keeps the card');
});

test('a snapshot that only knows where recorders and converters are still puts them on the whole-system map', () => {
  const snap = fixture.snapshot();
  snap.decks = [{ id: 'rec-1', place: 'Rack', feed: 4, returns: [6] }];
  snap.convs = [{ id: 'conv-1', place: 'Rack', feeds: [5], returns: [7] }];
  const keys = JSON.stringify(plain(loadPage(snap).sysModel()));
  assert.ok(keys.includes('sys:rec-1') && keys.includes('sys:conv-1'));
});

test('a router port brought out as its own jack is not a second patch, and a panel is drawn in rows', () => {
  const panels = [{ id: 'a', name: 'Rack patch', place: 'Rack room', row: 3, block: 2, jacks: [
    { label: 'LINE-1', to: 'Lobby', patch: { dir: 'out', port: 6 } },     // patched to router out 7
    { label: 'LINE-2', to: 'Foyer', patch: null },
    { label: '', to: '', patch: null, none: true },                       // no jack fitted
    { label: 'OUT-7', to: '', patch: null, rtr: { dir: 'out', port: 6 } },   // router out 7's own jack
    { label: 'OUT-8', to: '', patch: null, rtr: { dir: 'out', port: 7 } },   // router out 8's own jack, nothing plugged in
  ] }];
  const p = loadPage({ ...fixture.snapshot(), panels });
  const panel = p.patchOf('out', 6).panel;

  assert.equal(p.patchOf('out', 6).jack.label, 'LINE-1', 'the patch belongs to the line, not to the router jack');
  assert.equal(p.rtrJack('out', 6).jack.label, 'OUT-7');
  assert.equal(p.rtrJack('in', 6), null);
  // Open: the unpatched line and the router jack with nothing in it. Not the empty position, and no clash.
  assert.deepEqual(plain(panel.jacks.map(j => p.jackOpen(j))), [false, true, false, false, true]);
  assert.deepEqual(plain(p.panelStats(panel)), { open: 2, clash: 0, diff: 0 });
  assert.match(p.jackSays(panel.jacks[0]), /^patched to Router out 7 .*, through OUT-7$/);
  assert.match(p.jackSays(panel.jacks[3]), /^the jack for Router out 7 .*, patched to LINE-1$/);
  assert.match(p.jackSays(panel.jacks[4]), /nothing plugged in$/);
  assert.equal(p.jackSays(panel.jacks[2]), 'no jack fitted');
  // A signal path names the router jack the patch cable comes from
  assert.deepEqual(plain(p.panelBox(p.patchOf('out', 6)).lines), ['Jack 1 · LINE-1', 'To Lobby', 'Patch cable from OUT-7']);
});

test('patch panels go out to a spreadsheet file and come back, showing every change first', () => {
  const panels = [{ id: 'a', name: 'Rack patch', place: 'Rack room', row: 3, block: 2, jacks: [
    { label: 'LINE-1', to: 'Lobby', patch: { dir: 'out', port: 6 } },
    { label: 'LINE-2', to: 'Foyer', patch: null },
    { label: '', to: '', patch: null, none: true },
    { label: 'OUT-7', to: '', patch: null, rtr: { dir: 'out', port: 6 } },
  ], normal: [{ dir: 'out', port: 6 }, null, null, null] }];
  const p = loadPage({ ...fixture.snapshot(), panels });
  const csv = p.panelsCsv();
  const rows = plain(p.parseCsv(csv));
  assert.deepEqual(rows[0], ['Panel', 'Where', 'Jacks in a row', 'Jacks in a block', 'Jack', 'Label', 'This position is', 'Goes to', 'Patched to']);
  assert.deepEqual(rows.slice(1), [
    ['Rack patch', 'Rack room', '3', '2', '1', 'LINE-1', 'Line', 'Lobby', 'Router out 7'],
    ['Rack patch', 'Rack room', '3', '2', '2', 'LINE-2', 'Line', 'Foyer', 'Open'],
    ['Rack patch', 'Rack room', '3', '2', '3', '', 'No jack', '', ''],
    ['Rack patch', 'Rack room', '3', '2', '4', 'OUT-7', 'Router out 7', '', ''],
  ]);

  // The same file back in changes nothing
  assert.deepEqual(plain(p.readPanelsCsv(csv).changes), []);

  // On a computer with no panels, the file makes the whole panel. The saved normal does not travel.
  const fresh = loadPage(fixture.snapshot());
  const made = plain(fresh.readPanelsCsv(csv));
  assert.deepEqual(made.added, ['Rack patch']);
  assert.deepEqual(made.changes, [{ label: 'Rack patch', diffs: [{ name: 'New panel', from: '', to: '4 jacks, Rack room' }] }]);
  const want = JSON.parse(JSON.stringify(panels[0]));
  delete want.normal;
  assert.deepEqual({ ...made.next[0], id: 'a' }, want);

  // An edited file: one patch moved, one unreadable, a jack past the end, a row with no jack number
  const edited = plain(p.readPanelsCsv('Panel,Jack,Label,Patched to\r\nrack patch,1,LINE-1,Open\r\nRack patch,2,LINE-2,out 8\r\nRack patch,4,OUT-7,the big one\r\nRack patch,6,LINE-6,\r\nRack patch,,x,\r\n'));
  assert.deepEqual(edited.changes, [
    { label: 'Rack patch · jack 1', diffs: [{ name: 'Patched to', from: 'Router out 7', to: 'Open' }] },
    { label: 'Rack patch · jack 2', diffs: [{ name: 'Patched to', from: 'Open', to: 'Router out 8' }] },
    { label: 'Rack patch · jack 6', diffs: [{ name: 'Label', from: '', to: 'LINE-6' }] },
  ]);
  assert.equal(edited.warn.length, 2);
  assert.match(edited.warn[0], /jack 4: "the big one" is not a router port/);
  assert.match(edited.warn[1], /1 row has no panel name or no jack number/);
  const next = edited.next[0];
  assert.equal(next.jacks.length, 6);
  assert.deepEqual(next.jacks[3], panels[0].jacks[3], 'a column the file lacks, and a cell that cannot be read, leave the jack as it was');
  assert.equal(next.jacks[2].none, true);
  assert.deepEqual(next.normal, [{ dir: 'out', port: 6 }, null, null, null, null, null], 'the saved normal is kept and grows with the panel');
  assert.equal(next.row, 3);

  assert.match(p.readPanelsCsv('Name,Jack\r\nA,1\r\n').error, /needs a "Panel" column/);
  // Two lines on one router port are pointed out before saving
  assert.ok(plain(p.readPanelsCsv('Panel,Jack,Patched to\r\nRack patch,2,Router out 7\r\n')).warn.some(w => /Router out 7 is on both Rack patch jack 1 and Rack patch jack 2/.test(w)));
});

test('a path carries on from one room switcher into another that feeds it', () => {
  const rooms = [
    { id: 'a', place: 'Hall', model: 'ATEM One', inL: ['Black', 'Cam', 'Screens'], outL: ['Output', 'Program'], route: [2, 1] },
    { id: 'b', place: 'Hall', model: 'ATEM Two', inL: ['Black', 'Slides', 'Wide Shot'], outL: ['Output 1', 'Output 2'], route: [1, 2] },
  ];
  // Output 2 of b is cabled to input 2 of a
  const p = loadPage({ ...fixture.snapshot(), rooms, roomLinks: [{ from: 'b', out: 1, to: 'a', input: 2 }] });
  const [a, b] = p.rooms();

  // a's Output shows its input 2, which is b's Output 2, which is showing Wide Shot
  const hops = plain(p.roomTrace(a, 0));
  assert.deepEqual(hops.map(h => [h.dev, h.label, h.port]), [
    ['a', 'Output', 'Switcher output'], ['a', 'Screens', 'Switcher input 2'],
    ['b', 'Output 2', 'Switcher output'], ['b', 'Wide Shot', 'Switcher source'],
  ]);
  assert.deepEqual(plain(p.chainBoxes(p.roomTrace(a, 0), { room: a, out: 0 })).map(x => x.title),
    ['Wide Shot', 'Hall · Two switcher', 'Hall · One switcher', 'Output']);
  // An input with no link still ends at the switcher, as before
  assert.equal(plain(p.roomTrace(a, 1)).pop().port, 'Switcher source');
  assert.equal(plain(p.roomTrace(b, 0)).pop().label, 'Slides');

  // Both ends say what they are cabled to in the port list
  assert.equal(row(p.portRows('a', 'in'), 2).auto, 'Hall · Two switcher out 2 · Output 2');
  assert.equal(row(p.portRows('b', 'out'), 2).auto, 'Hall · One switcher in 2 · Screens');
  assert.equal(row(p.portRows('a', 'in'), 1).auto, '');

  // A link to a switcher that is not there is ignored
  const gone = loadPage({ ...fixture.snapshot(), rooms: [rooms[0]], roomLinks: [{ from: 'b', out: 1, to: 'a', input: 2 }] });
  assert.equal(plain(gone.roomTrace(gone.rooms()[0], 0)).pop().port, 'Switcher source');

  // Two switchers cabled into each other do not go round for ever
  const ring = loadPage({ ...fixture.snapshot(), rooms, roomLinks: [{ from: 'b', out: 1, to: 'a', input: 2 }, { from: 'a', out: 0, to: 'b', input: 2 }] });
  const round = plain(ring.roomTrace(ring.rooms()[0], 0));
  assert.equal(round.length, 5);
  assert.equal(round[4].label, 'Loop back to Output');
});

test('a signed-in decoder is followed to the encoder it is showing, and on to the router', () => {
  const ndis = [
    { id: 'ndi-1', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', ndiName: 'TX-A', feed: 6, up: true },
    { id: 'ndi-2', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', ndiName: 'TX-AB', feed: null, up: true },
    { id: 'ndi-3', place: 'Lobby', name: 'Lobby decoder', signIn: 'ok', kind: 'decoder', source: 'UNIT-1 (TX-A)', sourceNdi: true, up: true },
    { id: 'ndi-4', place: 'Office', name: '', signIn: 'ok', kind: 'decoder', source: 'UNIT-2 (TX-AB)', sourceNdi: true, up: true },
    { id: 'ndi-5', place: 'Hall', name: '', signIn: 'ok', kind: 'decoder', source: 'LAPTOP (Slides)', sourceNdi: true, up: true },
    { id: 'ndi-6', place: 'Foyer', name: '', signIn: 'failed', up: true },
    { id: 'ndi-7', place: 'Gym', name: '', up: true },
  ];
  const p = loadPage({ ...fixture.snapshot(), ndis, mwSignIn: true });
  const n = p.ndis();

  // The decoder's source names the encoder; the longer of two matching names wins
  assert.equal(p.ndiFrom(n[2]).id, 'ndi-1');
  assert.equal(p.ndiFrom(n[3]).id, 'ndi-2');
  assert.equal(p.ndiFrom(n[4]), null);
  assert.equal(p.ndiFrom(n[0]), null, 'an encoder is not showing anything');

  // Names: yours first, then the unit's own NDI name, then what kind of unit it is
  assert.deepEqual(n.map(x => p.ndiName(x)), ['TX-A', 'TX-AB', 'Lobby decoder', 'NDI decoder in Office', 'NDI decoder in Hall', 'NDI converter in Foyer', 'NDI converter in Gym']);

  const picture = p.describe(6).title;
  assert.deepEqual(plain(p.ndiLines(n[2])), ['Showing "UNIT-1 (TX-A)"', 'That is TX-A, fed by router out 7', 'Picture: ' + picture]);
  assert.deepEqual(plain(p.ndiLines(n[3])), ['Showing "UNIT-2 (TX-AB)"', 'That is TX-AB, whose router output is not set']);
  assert.deepEqual(plain(p.ndiLines(n[4])), ['Showing "LAPTOP (Slides)"', 'Not one of the encoders listed here']);
  assert.deepEqual(plain(p.ndiLines(n[0])), ['Sends as "TX-A"', 'Fed by router out 7, showing ' + picture, 'Shown on Lobby decoder']);
  assert.match(p.ndiLines(n[5])[0], /refused the sign-in/);
  assert.match(p.ndiLines(n[6])[0], /Not signed in yet/);
  assert.ok(plain(p.findings()).some(f => f.nav === 'devices' && /1 Magewell unit refused the saved sign-in/.test(f.t)));

  // What the server works out wins: it sees a preset's address, which the page never does. A decoder's own NDI name is
  // the source it shows, so it is never used as the decoder's name; the name the unit was given is.
  const real = loadPage({ ...fixture.snapshot(), mwSignIn: true, ndis: [
    { id: 'ndi-1', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-ONE', ndiName: 'TX-A', feed: 6, up: true, from: null },
    { id: 'ndi-2', place: 'Lobby', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-ONE', ndiName: 'CH-3', source: 'CH-3', sourceNdi: false, presetUrl: 'ndi://10.0.0.7:5961', up: true, from: 'ndi-1' },
    { id: 'ndi-3', place: 'Hall', name: '', signIn: 'ok', kind: 'decoder', unit: '', ndiName: 'CH-1', source: 'CH-1', sourceNdi: false, presetUrl: 'rtsp://10.0.0.9/a', up: true, from: null },
  ] });
  const rn = real.ndis();
  assert.deepEqual(rn.map(x => real.ndiName(x)), ['ENC-ONE', 'DEC-ONE', 'NDI decoder in Hall']);
  assert.equal(real.ndiFrom(rn[1]).id, 'ndi-1');
  assert.deepEqual(plain(real.ndiLines(rn[1])), ['Showing "CH-3"', 'That is ENC-ONE, fed by router out 7', 'Picture: ' + picture]);
  assert.deepEqual(plain(real.ndiLines(rn[2])), ['Showing "CH-1"', 'A preset saved on the unit, pointing at rtsp://10.0.0.9/a. Not matched to an encoder listed here']);
  assert.deepEqual(plain(real.ndiLines(rn[0])), ['Sends as "TX-A"', 'Fed by router out 7, showing ' + picture, 'Shown on DEC-ONE']);

  // With no sign-in saved, a unit is status only, as before
  const off = loadPage({ ...fixture.snapshot(), ndis: [{ id: 'ndi-1', place: 'Rack', name: '', up: true }] });
  assert.match(off.ndiLines(off.ndis()[0])[0], /^Status only/);
  assert.ok(!plain(off.findings()).some(f => /Magewell/.test(f.t)));
});

test('an encoder is fed by the router output set for it, and is never matched to a label', () => {
  const snap = fixture.snapshot();
  snap.rtr.outL[4] = 'TX 1';            // the router writes it one way
  snap.rtr.outL[5] = 'RTR-OUT-6 TX-2';  // or after a plate name
  snap.rtr.outL[2] = 'TX-3'; snap.rtr.outL[3] = 'tx 03';   // two outputs with one encoder's name: not guessed
  const ndis = [
    { id: 'ndi-1', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-A', ndiName: 'TX-01', feed: null, up: true, from: null },
    { id: 'ndi-2', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-B', ndiName: 'TX-02', feed: null, up: true, from: null },
    { id: 'ndi-3', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-C', ndiName: 'TX-03', feed: null, up: true, from: null },
    { id: 'ndi-4', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-D', ndiName: 'TX-01', feed: 7, up: true, from: null },
    { id: 'ndi-5', place: 'Lobby', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-A', source: 'P1', sourceNdi: false, up: true, from: 'ndi-1' },
  ];
  const p = loadPage({ ...snap, ndis, mwSignIn: true });
  const n = p.ndis();
  assert.equal(p.ndiFeed(n[0]), null, 'an output labelled with its name is not taken to be its feed');
  assert.equal(p.ndiFeed(n[1]), null);
  assert.equal(p.ndiFeed(n[2]), null);
  assert.deepEqual(plain(p.ndiFeed(n[3])), { o: 7, by: 'set' }, 'what was set on the Devices page always wins');
  assert.equal(p.ndiFeed(n[4]), null, 'a decoder is not fed by the router');
  assert.match(p.ndiLines(n[2])[1], /is not set\. Set it on the Devices page/);
});

test('an encoder is a pass-through, and the decoders showing it are listed as decoders', () => {
  const snap = fixture.snapshot();
  snap.rtr.outL[12] = 'TX 1';
  const ndis = [
    { id: 'ndi-1', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-A', ndiName: 'TX-01', feed: 12, up: true, from: null },
    { id: 'ndi-2', place: 'Rack', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-B', ndiName: 'TX-02', feed: 13, up: true, from: null },
    { id: 'ndi-3', place: 'Office', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-B', source: 'P1', sourceNdi: false, up: true, from: 'ndi-1' },
    { id: 'ndi-4', place: 'Atrium', name: 'Atrium left', signIn: 'ok', kind: 'decoder', unit: 'DEC-A', source: 'P1', sourceNdi: false, up: true, from: 'ndi-1' },
    { id: 'ndi-5', place: 'Gym', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-C', source: 'LAPTOP (Slides)', sourceNdi: true, up: false, from: null },
  ];
  const p = loadPage({ ...snap, ndis, mwSignIn: true });
  const n = p.ndis();
  assert.equal(p.ndiOut(12).id, 'ndi-1');
  assert.equal(p.ndiOut(13).id, 'ndi-2', 'set by hand');
  assert.equal(p.ndiOut(6), null);
  assert.deepEqual(plain(p.ndiShownOn(n[0])).map(x => x.id), ['ndi-3', 'ndi-4']);

  // The displays, in order of place, each with its picture and the way it gets there
  const picture = p.describe(12).title;
  assert.deepEqual(plain(p.ndiDisplays()), [
    { id: 'ndi-4', name: 'Atrium left', place: 'Atrium', up: true, picture, known: true, via: 'ENC-A', out: 12 },
    { id: 'ndi-5', name: 'DEC-C', place: 'Gym', up: false, picture: '"LAPTOP (Slides)"', known: false, via: '', out: null },
    { id: 'ndi-3', name: 'DEC-B', place: 'Office', up: true, picture, known: true, via: 'ENC-A', out: 12 },
  ]);
  assert.match(p.ndiDisplaysHtml(false), /Decoders on the network/);
  assert.match(p.ndiDisplaysHtml(true), /Screens on the network/);

  // The port list calls the output what it is
  assert.equal(row(p.portRows('rtr', 'out'), 13).auto, 'ENC-A, an NDI encoder, shown on 2 decoders');
  // A signal path does not end at the encoder: it carries on to the displays
  const two = plain(p.chainBoxes(p.trace(12), { d: 12 })).slice(-2);
  assert.deepEqual(two.map(b => [b.kind, b.tag, b.title]), [['dev', 'Rack · NDI encoder', 'ENC-A'], ['end', 'On the network', '2 decoders']]);
  assert.deepEqual(two[1].lines, ['DEC-B · Office', 'Atrium left · Atrium']);
  const none = plain(p.chainBoxes(p.trace(13), { d: 13 })).slice(-1)[0];
  assert.deepEqual([none.title, none.lines], ['No decoder', ['No decoder is showing this encoder']]);
  // An ordinary screen is still a screen
  assert.match(plain(p.chainBoxes(p.trace(6), { d: 6 })).slice(-1)[0].tag, /Other screen$/);
  assert.equal(p.ndiUnder(6, false), '');
  assert.match(p.ndiUnder(12, false), /shown on 2 decoders/);

  // With no decoders there is nothing to list
  assert.equal(loadPage(fixture.snapshot()).ndiDisplaysHtml(false), '');
});

test('both maps run on past an encoder to the displays showing it', () => {
  const snap = fixture.snapshot();
  snap.rtr.outL[12] = 'TX 1';
  snap.rtr.outL[13] = 'TX 2';
  snap.spaces = [{ id: 'net', name: 'Network feeds', dests: [12, 13, 6], confirm: false, hidden: false, modes: [] }];
  const ndis = [
    { id: 'ndi-1', place: 'Network feeds', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-A', ndiName: 'TX-01', model: 'Pro Convert SDI TX', fw: '1.0', feed: 12, up: true, from: null },
    { id: 'ndi-2', place: 'Network feeds', name: '', signIn: 'ok', kind: 'encoder', unit: 'ENC-B', ndiName: 'TX-02', feed: 13, up: true, from: null },
    { id: 'ndi-3', place: 'Office', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-B', source: 'P1', sourceNdi: false, up: true, from: 'ndi-1' },
    { id: 'ndi-4', place: 'Atrium', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-A', source: 'P1', sourceNdi: false, up: false, from: 'ndi-1' },
    { id: 'ndi-5', place: 'Gym', name: '', signIn: 'ok', kind: 'decoder', unit: 'DEC-C', source: 'LAPTOP (Slides)', sourceNdi: true, up: true, from: null },
    { id: 'ndi-6', place: 'Store', name: '', up: true },
  ];
  const p = loadPage({ ...snap, ndis, mwSignIn: true });
  const picture = p.describe(12).title;

  // System map: the encoder's output gives way to a row for each display on it. An encoder nobody shows stays, marked.
  const rows = plain(p.mapModel().screens);
  assert.deepEqual(rows.map(r => [r.key, r.label, r.d]), [
    ['d12:ndi-3', 'DEC-B · Office', 12], ['d12:ndi-4', 'DEC-A · Atrium', 12],
    ['d13', rows[2].label, 13], ['d6', rows[3].label, 6],
  ]);
  assert.match(rows[2].label, /\(encoder, no decoder\)$/);
  assert.doesNotMatch(rows[3].label, /encoder/);
  assert.equal(rows[0].c.r2.key, rows[1].c.r2.key, 'both displays hang off the one router output');
  // The path for one display ends at that display
  const end = plain(p.chainBoxes(p.trace(12), { d: 12, ndi: 'ndi-4' })).slice(-2);
  assert.deepEqual(end.map(b => [b.tag, b.title, !!b.warn]), [['Network feeds · NDI encoder', 'ENC-A', false], ['Atrium · Display', 'DEC-A', true]]);

  // Whole system: each encoder is a box fed by the router, with its displays one step beyond it
  const m = plain(p.sysModel());
  const enc = m.R.find(b => b.key === 'sys:ndi-1');
  assert.deepEqual([enc.tag, enc.title, enc.feed, enc.lines], ['Network feeds · NDI encoder', 'ENC-A', 'Out 13', ['Sends as "TX-01"', 'Carrying ' + picture, 'Shown on 2 decoders']]);
  assert.deepEqual(enc.kids.map(k => [k.key, k.tag, k.title, k.lines]), [
    ['sys:ndi-3', 'Office · Display', 'DEC-B', [picture]], ['sys:ndi-4', 'Atrium · Display', 'DEC-A', [picture]],
  ]);
  const idle = m.R.find(b => b.key === 'sys:ndi-2');
  assert.deepEqual([idle.feed, idle.kids, idle.lines[2]], ['Out 14', [], 'No decoder is showing it']);
  // A display showing something else, and a unit that is not signed in, are still drawn
  const other = m.R.find(b => b.key === 'sys:ndi-other');
  assert.deepEqual([other.lines, other.feed, other.kids.map(k => k.title), other.kids[0].lines], [['LAPTOP (Slides)'], null, ['DEC-C'], ['Showing "LAPTOP (Slides)"']]);
  const rest = m.R.find(b => b.key === 'sys:ndi');
  assert.equal(rest.title, '1 NDI converter');
  // The encoders' outputs are accounted for, so they are not also listed as loose outputs
  assert.ok(!m.R.some(b => b.key === 'sys:other' && b.lines.some(l => /^TX /.test(l))));

  // With no NDI units, nothing of this is drawn
  const none = plain(loadPage(fixture.snapshot()).sysModel());
  assert.ok(!none.R.some(b => /^sys:ndi/.test(b.key) || b.kids));
});

test('an output with no name of its own is called after the monitor it feeds', () => {
  const snap = fixture.snapshot();
  snap.rtr.outL[10] = 'RTR-OUT-11'; snap.rtr.outL[11] = 'RTR-OUT-12'; snap.rtr.outL[12] = 'RTR-OUT-13'; snap.rtr.outL[13] = 'Booth TV';
  snap.mons = [
    { id: 'mon-1', name: 'SCOPE-A', model: 'Scope', place: 'Booth', feeds: [10, 11], input: null, up: true },
    { id: 'mon-2', name: 'VIEW-B', model: 'View', place: 'Booth', feeds: [12], input: 'SDI 1', up: true },
    { id: 'mon-3', name: 'VIEW-C', model: 'View', place: 'Booth', feeds: [13], input: 'SDI 1', up: true },
  ];
  snap.spaces = [{ id: 'booth', name: 'Booth', dests: [10, 11, 12, 13], confirm: false, hidden: false, modes: [] }];
  const p = loadPage(snap);
  // Two feeds to one monitor are told apart by its input; one feed needs no more than the monitor's name
  assert.deepEqual([10, 11, 12, 13].map(o => p.outName(o)), ['SCOPE-A · SDI 1', 'SCOPE-A · SDI 2', 'VIEW-B', 'Booth TV']);
  assert.deepEqual(plain(p.mapModel().screens).map(r => r.label), ['SCOPE-A · SDI 1', 'SCOPE-A · SDI 2', 'VIEW-B', 'Booth TV']);
  // An output with a name of its own keeps it, and the line under it says which monitor is on it
  assert.deepEqual(plain(p.mapModel().screens).map(r => r.sub || ''), ['', '', '', 'VIEW-C']);
  // What you record as connected still comes first
  const reg = fixture.ports(); reg.rtr.out[10] = { connected: 'Left scope' };
  assert.equal(loadPage({ ...snap, ports: reg }).outName(10), 'Left scope');
  // With no monitor recorded, the name is what it was
  assert.equal(loadPage({ ...snap, mons: [] }).outName(10), 'RTR-OUT-11');

  // The whole-system box says what is on each input
  const box = plain(p.sysModel()).R.find(b => b.title === 'SCOPE-A');
  assert.deepEqual(box.lines, ['SDI 1: ' + p.describe(10).title, 'SDI 2: ' + p.describe(11).title]);
  assert.deepEqual(plain(p.sysModel()).R.find(b => b.title === 'VIEW-B').lines, ['SDI 1: ' + p.describe(12).title, 'Switched to SDI 1']);
  // A scope showing two views of one picture has the same output on both inputs: one name, and either input being
  // selected counts as showing it
  const both = { id: 'mon-1', name: 'SCOPE-A', model: 'Scope', place: 'Booth', feeds: [10, 10], input: 'SDI 2', up: true };
  const q = loadPage({ ...snap, mons: [both] });
  assert.equal(q.outName(10), 'SCOPE-A');
  assert.deepEqual(plain(q.monByFeed(10).all), [0, 1]);
  assert.equal(q.monState(10).bad, false);
  assert.deepEqual(plain(q.sysModel()).R.find(b => b.title === 'SCOPE-A').lines.slice(0, 2), ['SDI 1: ' + q.describe(10).title, 'SDI 2: ' + q.describe(10).title]);
  // A second output on a third input still gets told apart
  const three = loadPage({ ...snap, mons: [{ ...both, feeds: [10, 10, 11], input: 'SDI 3' }] });
  assert.deepEqual([10, 11].map(o => three.outName(o)), ['SCOPE-A · SDI 1 and 2', 'SCOPE-A · SDI 3']);
  assert.equal(three.monState(10).bad, true);
  assert.equal(three.monState(11).bad, false);
  assert.deepEqual(plain(loadPage({ ...snap, mons: [{ id: 'mon-9', name: 'LOOSE', place: '', feeds: [], input: null, up: true }] }).sysModel()).R.find(b => b.title === 'LOOSE').lines, ['Input not reported']);
});

test('places already in use are offered, and a near miss or a wrong plate number is caught', () => {
  const snap = fixture.snapshot();
  snap.mons = [{ id: 'mon-1', name: 'M', place: 'Main Hall', feeds: [], input: null, up: true }];
  snap.ndis = [{ id: 'ndi-1', place: 'Front Desk', name: '', up: true }];
  const reg = fixture.ports();
  reg.plates.outOn = '10-16';
  reg.rtr.out[10] = { room: 'Main Hall Booth', want: 'RTR-OUT-11 Left scope' };
  reg.rtr.out[11] = { room: 'Main Hall Booth', want: 'RTR-OUT-11 Right scope' };   // typed with the wrong port's plate
  reg.rtr.out[12] = { room: '', want: 'Side screen' };
  const p = loadPage({ ...snap, ports: reg, panels: [{ id: 'a', name: 'P', place: 'Rack', jacks: [] }] });

  assert.deepEqual(plain(p.placeList()), ['Front Desk', 'Lobby', 'Main Hall', 'Main Hall Booth', 'Rack']);
  assert.equal(p.placeMatch('Main Hall'), null, 'already spelled as in use');
  assert.deepEqual(plain(p.placeMatch('main  hall')), { same: 'Main Hall' });
  assert.deepEqual(plain(p.placeMatch('Front-Desk')), { same: 'Front Desk' });
  assert.deepEqual(plain(p.placeMatch('Mian Hall')), { near: 'Main Hall' });
  assert.deepEqual(plain(p.placeMatch('Front Desks')), { near: 'Front Desk' });
  assert.equal(p.placeMatch('Balcony'), null, 'a new place is simply new');
  assert.equal(p.placeMatch('Rock'), null, 'short names are not second-guessed');

  assert.equal(p.plateNoIn('out', 'RTR-OUT-11 Left scope'), 11);
  assert.equal(p.plateNoIn('out', 'rtr-out-011'), 11);
  assert.equal(p.plateNoIn('out', 'Side screen'), null);
  assert.equal(p.plateNoIn('out', 'RTR-OUT-112'), 112);
  const rows = p.portRows('rtr', 'out');
  assert.ok(!plain(row(rows, 11).checks).some(c => /Plate number/.test(c)));
  assert.ok(plain(row(rows, 12).checks).includes('Plate number is for port 11'));
  assert.ok(!plain(row(rows, 13).checks).some(c => /Plate number/.test(c)));
});

test('the page says plainly where the version stands', () => {
  const at = (update, prefs) => loadPage({ ...fixture.snapshot(), version: '1.2.3', update, prefs: { hideRooms: [], hideFloor: false, hideGear: false, ...prefs } }).updateText();
  assert.equal(at({ latest: '1.3.0', newer: true, url: 'x', checked: 'now', error: '' }), 'Version 1.3.0 is available. This computer is running 1.2.3.');
  assert.equal(at({ latest: '1.2.3', newer: false, url: 'x', checked: 'now', error: '' }), 'This is the latest version, 1.2.3.');
  assert.equal(at({ latest: '', newer: false, url: '', checked: 'now', error: 'GitHub could not be reached.' }), 'The last check did not work: GitHub could not be reached.');
  assert.equal(at({ latest: '', newer: false, url: '', checked: null, error: '' }), 'Not checked yet.');
  assert.equal(at({ latest: '1.3.0', newer: true, url: 'x', checked: 'now', error: '' }, { noUpdateCheck: true }), 'The app is not checking for a newer version.');
  assert.equal(at(undefined), 'Not checked yet.', 'a snapshot from before this was added');
});

test('the cabling page shows each router port as one run, and marks what is missing', () => {
  const panels = [{ id: 'p1', name: 'Video patch A', place: 'Rack', jacks: [
    { label: 'OUT-9', to: '', patch: null, rtr: { dir: 'out', port: 8 } },
    { label: 'OUT-10', to: '', patch: null, rtr: { dir: 'out', port: 9 } },
    { label: 'VID-1', to: 'Balcony wall box', patch: { dir: 'out', port: 8 } },
    { label: 'VID-2', to: '', patch: null },
  ] }];
  const reg = fixture.ports();
  reg.rtr.out = { 6: { room: 'Lobby', connected: 'Lobby screen' }, 7: { connected: 'Side screen' } };
  const p = loadPage({ ...fixture.snapshot(), ports: reg, panels });
  const runs = plain(p.cabRuns('out')), at = no => runs.find(r => r.no === no);
  // Equipment the app already knows about is complete with nothing typed
  assert.equal(at(1).state, 'done');
  assert.equal(at(1).endAuto, 'Switcher in 1 · Camera 1');
  assert.equal(at(5).state, 'done');
  // Recorded in full, and recorded in part
  assert.equal(at(7).state, 'done');
  assert.equal(at(8).state, 'gaps');
  assert.deepEqual(at(8).gaps, ['where']);
  // Through the panel: the port's own jack, the line it is patched to, and where that line goes
  assert.equal(p.cabPanelText(p.cabRuns('out')[8]), 'OUT-9 → VID-1');
  assert.equal(at(9).whereAuto, 'Balcony wall box');
  assert.equal(at(9).endAuto, 'Screen in Lobby');
  assert.equal(at(9).state, 'done');
  // A port's own jack with nothing plugged in, on a port with a plain name, is an unused port and not a gap
  assert.equal(at(10).state, 'unused');
  assert.equal(at(10).plate, '');
  // Once someone has said which ports have plates, a plate port with nothing else recorded is a run with gaps
  const saved = fixture.ports(); saved.plates.outOn = '11-12';
  const q = plain(loadPage({ ...fixture.snapshot(), ports: saved }).cabRuns('out'));
  assert.equal(q[10].state, 'gaps');
  assert.equal(q[10].plate, 'RTR-OUT-11');
  assert.deepEqual(q[10].gaps, ['end', 'where']);
  assert.equal(q[12].state, 'unused');
  // Inputs: a named input with nothing recorded is waiting to be recorded
  const ins = plain(p.cabRuns('in'));
  assert.equal(ins[8].l, 'Camera A');
  assert.equal(ins[8].state, 'todo');
  assert.equal(ins[5].end, 'Handheld camera');
  assert.deepEqual(ins[5].gaps, ['where']);
  assert.equal(ins[6].state, 'done');   // the recorder's playback, known from the Devices page
  assert.match(p.cabHtml(), /A trial page/);
});

test('filling in a run on the cabling page writes to the port register and the patch panels, and nowhere else', () => {
  const panels = [{ id: 'p1', name: 'Video patch A', place: 'Rack', jacks: [
    { label: 'OUT-10', to: '', patch: null, rtr: { dir: 'out', port: 9 } },
    { label: 'VID-1', to: 'Balcony wall box', patch: { dir: 'out', port: 9 } },
    { label: 'VID-2', to: '', patch: { dir: 'out', port: 12 } },
  ] }];
  const reg = fixture.ports();
  reg.plates.outOn = '8, 10-16';
  reg.rtr.out = { 9: { room: 'Balcony', connected: 'Old screen', status: 'fault', notes: 'keep me', want: 'RTR-OUT-10 Balcony' } };
  const p = loadPage({ ...fixture.snapshot(), ports: reg, panels });
  const d = plain(p.cabDraftFor('out', 9));
  assert.deepEqual(d, { line: 'p1:1', to: 'Balcony wall box', plate: true, mark: 'RTR-OUT-10', connected: 'Old screen', signal: '', room: 'Balcony', dev: '', spare: false });
  // Saving it unchanged sends nothing
  assert.deepEqual(plain(p.cabApply('out', 9, d)), { panels: false, body: null });
  // Move it to another line, which was patched to a different port, and change what it ends at
  const res = plain(p.cabApply('out', 9, { ...d, line: 'p1:2', to: 'Booth', connected: 'Booth monitor', room: 'Booth' }));
  assert.equal(res.panels, true);
  const jacks = plain(p.panelsNow())[0].jacks;
  assert.equal(jacks[1].patch, null);
  assert.deepEqual(jacks[2].patch, { dir: 'out', port: 9 });
  assert.equal(jacks[2].to, 'Booth');
  assert.equal(jacks[1].to, 'Balcony wall box');
  // The status, notes and new label that the page does not show are kept as they were
  assert.deepEqual(res.body, { set: [{ dev: 'rtr', dir: 'out', port: 9, room: 'Booth', connected: 'Booth monitor', signal: '', status: 'fault', notes: 'keep me', want: 'RTR-OUT-10 Balcony', plate: '' }] });
  assert.equal(plain(p.cabRuns('out'))[9].end, 'Booth monitor');
  // Unticking the wall plate takes the port off the list of plate ports
  const off = plain(p.cabApply('out', 9, { line: 'p1:2', to: 'Booth', plate: false, mark: '', connected: 'Booth monitor', room: 'Booth' }));
  assert.match(off.body.plates.outOn, /^[\d, -]+$/);
  assert.equal(plain(p.cabRuns('out'))[9].plate, '');
  // A router port's own jack cannot be chosen as the line
  const own = plain(p.cabApply('out', 9, { line: 'p1:0', to: 'x', plate: false, mark: '', connected: 'Booth monitor', room: 'Booth' }));
  assert.equal(own.panels, true);
  assert.equal(plain(p.panelsNow())[0].jacks[0].patch, null);
  assert.equal(plain(p.panelsNow())[0].jacks[2].patch, null);
});

test('a place is a room picked from a list and a location inside it, kept as one line of text', () => {
  const snap = fixture.snapshot(), reg = fixture.ports();
  reg.rtr.out = { 6: { room: 'Main hall FOH' }, 7: { room: 'Main hall, stage left' }, 8: { room: 'Main hall' }, 9: { room: 'Mainly storage' }, 10: { room: 'Annex B booth' } };
  const prefs = { hideRooms: [], hideFloor: false, hideGear: false, roomNames: ['Main hall', 'Annex', 'Annex B'] };
  const p = loadPage({ ...snap, ports: reg, prefs });
  // The rooms are the Spaces; a list of rooms from before the two were one is still honoured
  assert.deepEqual(plain(p.roomList()), ['Annex', 'Annex B', 'Lobby', 'Main hall']);
  assert.deepEqual(plain(p.placeSplit('Main hall FOH')), { room: 'Main hall', loc: 'FOH' });
  assert.deepEqual(plain(p.placeSplit('main hall, stage left')), { room: 'Main hall', loc: 'stage left' });
  assert.deepEqual(plain(p.placeSplit('Main hall')), { room: 'Main hall', loc: '' });
  // A name that only begins with the same letters is not in that room, and the longest room that fits wins
  assert.deepEqual(plain(p.placeSplit('Mainly storage')), { room: '', loc: 'Mainly storage' });
  assert.deepEqual(plain(p.placeSplit('Annex B booth')), { room: 'Annex B', loc: 'booth' });
  assert.deepEqual(plain(p.placeSplit('')), { room: '', loc: '' });
  assert.equal(p.placeJoin('Main hall', ' FOH '), 'Main hall FOH');
  assert.equal(p.placeJoin('Main hall', ''), 'Main hall');
  assert.equal(p.placeJoin('', 'Loading dock'), 'Loading dock');
  // Locations already in use in a room are offered, and places in no room are listed to be fixed
  assert.deepEqual(plain(p.roomLocs('Main hall')), ['FOH', 'stage left']);
  assert.deepEqual(plain(p.placesAdrift()), ['Mainly storage', 'Rack']);
  assert.match(p.roomsCardHtml(), /Places that are in no space/);
  assert.match(p.roomsCardHtml(), /data-act="room-make" data-r="Mainly storage"/);
  // With no older list, the Spaces alone are the rooms: nothing is worked out from the places in use
  const fresh = loadPage({ ...snap, ports: reg });
  assert.deepEqual(plain(fresh.roomList()), ['Lobby']);
  assert.deepEqual(plain(fresh.placeSplit('Main hall FOH')), { room: '', loc: 'Main hall FOH' });
});

test('a room can be placed on the floor plan, and stands for everything recorded in it', () => {
  const snap = fixture.snapshot(), reg = fixture.ports();
  reg.rtr.out = { 9: { room: 'Main hall FOH', connected: 'Booth monitor' }, 10: { room: 'Main hall' }, 6: { room: 'Lobby north wall' } };
  reg.rtr.in = { 8: { room: 'Main hall stage', connected: 'Stage camera' } };
  const prefs = { hideRooms: [], hideFloor: false, hideGear: false, roomNames: ['Main hall', 'Lobby', 'Rack'] };
  const panels = [{ id: 'p1', name: 'Video patch A', place: 'Rack', jacks: [{ label: 'A', to: '', patch: null }] }];
  const mons = [{ id: 'mon-1', name: 'FOH scope', place: 'Main hall FOH', feeds: [], input: null, up: false }];
  const p = loadPage({ ...snap, ports: reg, prefs, panels, mons });
  // Rooms are offered for placing, beside the screens and the equipment
  const rooms = plain(p.floorItems()).filter(i => i.kind === 'room');
  assert.deepEqual(rooms.map(i => [i.key, i.label]), [['room-lobby', 'Lobby'], ['room-mainhall', 'Main hall'], ['room-rack', 'Rack']]);
  // What is in a room, by location, with no location last
  const hall = plain(p.roomContents('Main hall'));
  assert.deepEqual(hall.map(g => g.loc), ['FOH', 'stage', '']);
  assert.deepEqual(hall[0].items.map(i => [i.kind, i.label]), [['device', 'FOH scope'], ['port', 'Booth monitor']]);
  assert.deepEqual(hall[1].items.map(i => [i.kind, i.label, i.sub]), [['port', 'Stage camera', 'Router in 9']]);
  assert.equal(hall[2].items[0].sub, 'Router out 11, nothing recorded as plugged in');
  // The rack holds the core, the recorder and converter, and the patch panel
  assert.deepEqual(plain(p.roomContents('Rack'))[0].items.map(i => i.label), ['Router', 'Switcher', 'REC-A', 'CONV-A', 'Video patch A', 'REC-IN-01']);
  // A space named after the room puts its screens there; one with a location recorded appears once, under it
  const lobby = plain(p.roomContents('Lobby'));
  assert.deepEqual(lobby.map(g => [g.loc, g.items.map(i => i.d)]), [['north wall', [6]], ['', [7, 8]]]);
  // A device that is not answering shows on the room
  assert.deepEqual(plain(p.roomState('Main hall')), { n: 4, drift: 0, down: 1 });
  assert.match(p.roomPanelHtml({ name: 'Main hall', label: 'Main hall' }, ''), /4 things recorded here.*1 not answering.*FOH scope.*Not answering/);
  assert.match(p.roomPanelHtml({ name: 'Annex', label: 'Annex' }, ''), /Nothing is recorded in this room yet/);
});

test('the Cabling page draws the run in the direction the signal travels', () => {
  const p = loadPage(fixture.snapshot());
  const out = p.cabFlowHtml('out'), inp = p.cabFlowHtml('in');
  const steps = h => [...h.matchAll(/<b>([^<]+)<\/b>/g)].map(m => m[1]);
  assert.deepEqual(steps(out), ['Router output', 'Rack panel', 'Wall plate or end of line', 'Ends at', 'Where']);
  assert.deepEqual(steps(inp), ['Router input', 'Rack panel', 'Wall plate or end of line', 'Comes from', 'Where']);
  // Away from the router on outputs, toward it on inputs; and a description for anyone who cannot see the picture
  assert.ok(out.includes('→') && !out.includes('←'));
  assert.ok(inp.includes('←') && !inp.includes('→'));
  assert.match(out, /role="img" aria-label="The signal leaves the router output/);
  assert.match(inp, /role="img" aria-label="The signal comes from the equipment/);
});

test('every setup page opens with a picture of what it records', () => {
  const p = loadPage(fixture.snapshot());
  for (const page of ['cabling', 'ports', 'panels', 'devices', 'spaces', 'floor']) {
    const g = plain(p.guide(page)), h = p.guideHtml(page);
    assert.ok(g.title && g.text && g.say, page + ' has a title, a sentence and a spoken description');
    const boxes = g.steps.filter(s => Array.isArray(s));
    assert.ok(boxes.length >= 3, page + ' has at least three boxes');
    assert.equal(boxes.filter(b => b[2]).length, 1, page + ' highlights one box');
    assert.ok(h.includes('role="img"') && h.includes('>' + g.title + '<'));
    // Nothing in a diagram is a control: it must not look like something to press
    assert.ok(!/<button|data-act|<input|<select/.test(p.flowHtml(g.steps, g.say)), page + ' diagram holds no controls');
    // The card can be put away, leaving a line that brings it back; other pages keep theirs
    assert.match(h, /data-act="guide-hide" data-page="[a-z]+" aria-expanded="true">Hide</);
    p.guideSet(page, true);
    const gone = p.guideHtml(page);
    assert.ok(!gone.includes('role="img"') && /data-act="guide-show"[^>]*aria-expanded="false">Show: /.test(gone));
    p.guideSet(page, false);
    assert.equal(p.guideHtml(page), h);
  }
  assert.equal(p.guideHtml('overview'), '');
  // Pages with an Outputs and Inputs switch turn the arrows round
  assert.ok(p.guideHtml('ports', 'out').includes('→') && !p.guideHtml('ports', 'out').includes('←'));
  assert.ok(p.guideHtml('ports', 'in').includes('←') && !p.guideHtml('ports', 'in').includes('→'));
  assert.deepEqual(plain(p.guide('ports', 'in')).steps.filter(Array.isArray).map(b => b[0]), ['In', 'Hardware label', 'Plate', 'Connected', 'Location']);
});

test('a newer version is said at the top of Engineer view, and nowhere a volunteer looks', () => {
  const snap = fixture.snapshot();
  snap.version = '1.0.0';
  snap.update = { latest: '1.1.0', newer: true, url: 'https://github.com/example/app/releases/tag/v1.1.0', checked: null, error: '' };
  const p = loadPage(snap);
  // Volunteers are not told
  assert.equal(p.updateNoticeHtml(true, 'volunteer'), '');
  // A snapshot file is not the running app, so it has nothing to update
  assert.equal(p.updateNoticeHtml(false, 'engineer'), '');
  const h = p.updateNoticeHtml(true, 'engineer');
  assert.ok(h.includes('Version 1.1.0 is available'));
  assert.ok(h.includes('this computer is running 1.0.0'));
  // "See what is new" opens the notes page inside the app, not another site
  assert.ok(h.includes('data-nav="notes"') && !h.includes('href='));
  assert.match(h, /data-act="upd-dismiss"/);
  // No newer version, or checking switched off: nothing
  const none = loadPage({ ...snap, update: { ...snap.update, newer: false } });
  assert.equal(none.updateNoticeHtml(true, 'engineer'), '');
  const off = loadPage({ ...snap, prefs: { ...(snap.prefs || {}), noUpdateCheck: true } });
  assert.equal(off.updateNoticeHtml(true, 'engineer'), '');
});

test('the release notes page says what a new version will change, and what each installed version changed', () => {
  const snap = fixture.snapshot();
  snap.version = '1.1.0';
  const p = loadPage(snap);
  const notes = [
    { version: '1.1.0', date: '2026-02-03', summary: 'Second.', changes: ['A <b>bold</b> claim', 'Another'] },
    { version: '1.0.0', date: '2026-01-02', summary: 'First.', changes: ['It began'] },
  ];
  const none = { latest: '1.1.0', newer: false, url: '', notes: [] };
  let h = p.notesHtml(notes, none, '1.1.0');
  // Newest first, the running one marked, and nothing about a version to come
  assert.ok(h.indexOf('Version 1.1.0') < h.indexOf('Version 1.0.0'));
  assert.match(h, /Version 1\.1\.0 <span class="chip ok">Running now<\/span>/);
  assert.ok(h.includes('Earlier versions') && !h.includes('Coming in version'));
  // What is written in the notes is shown as text, never as a page
  assert.ok(h.includes('A &lt;b&gt;bold&lt;/b&gt; claim') && !h.includes('<b>bold</b>'));

  // A newer version: its notes come first, marked as not installed
  const newer = { latest: '1.2.0', newer: true, url: 'https://github.com/example/app/releases/tag/v1.2.0', notes: ['Third.', 'Does a new thing', '<script>x</script>'] };
  h = p.notesHtml(notes, newer, '1.1.0');
  assert.ok(h.indexOf('Coming in version 1.2.0') < h.indexOf('Version 1.1.0 <span'));
  assert.ok(h.includes('Not installed yet') && h.includes('Third.') && h.includes('<li>Does a new thing</li>'));
  assert.ok(h.includes('&lt;script&gt;') && !h.includes('<script>'));
  assert.ok(h.includes('href="https://github.com/example/app/releases/tag/v1.2.0"'));
  // An address that is not the project's page is never made into a link; a version with no notes says so
  h = p.notesHtml(notes, { ...newer, url: 'javascript:alert(1)', notes: [] }, '1.1.0');
  assert.ok(!h.includes('href=') && h.includes('No notes were published with this version.'));
  // Before the list has arrived, and with none at all
  assert.ok(p.notesHtml(null, none, '1.1.0').includes('Release notes need the live server.'));
  assert.ok(p.notesHtml([], none, '1.1.0').includes('No release notes came with this version.'));
});

test('after an update the banner says so to an engineer, once there is an older version to compare with', () => {
  const snap = fixture.snapshot();
  snap.version = '1.1.0';
  const p = loadPage(snap);
  const h = p.updatedNoticeHtml(true, 'engineer', '1.0.0');
  assert.ok(h.includes('Venue Router was updated to version 1.1.0. It was 1.0.0.'));
  assert.ok(h.includes('data-act="upd-changed"') && h.includes('data-act="upd-seen"'));
  // Not to a volunteer, not in a snapshot file, and not when nothing changed or nothing was seen before
  assert.equal(p.updatedNoticeHtml(true, 'volunteer', '1.0.0'), '');
  assert.equal(p.updatedNoticeHtml(false, 'engineer', '1.0.0'), '');
  assert.equal(p.updatedNoticeHtml(true, 'engineer', '1.1.0'), '');
  assert.equal(p.updatedNoticeHtml(true, 'engineer', ''), '');
});

test('the notes file has an entry for this version, newest first, and makes the text of a release', () => {
  const path = require('path'), fs = require('fs');
  const notes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'release-notes.json'), 'utf8'));
  const version = require('../package.json').version;
  assert.ok(notes.some(n => n.version === version), 'release-notes.json has no entry for ' + version);
  const num = v => v.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0);
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    assert.match(n.version, /^\d+\.\d+\.\d+$/);
    assert.match(n.date, /^\d{4}-\d\d-\d\d$/, n.version + ' has a date');
    assert.ok(n.summary && n.summary.length <= 200, n.version + ' has a short summary');
    assert.ok(Array.isArray(n.changes) && n.changes.length >= 1 && n.changes.length <= 20 && n.changes.every(c => c && c.length <= 400), n.version + ' has changes');
    if (i) assert.ok(num(notes[i - 1].version) > num(n.version), n.version + ' comes after a newer version');
  }
  const { bodyFor } = require('../deploy/release-body.js');
  assert.equal(bodyFor([{ version: '2.0.0', summary: 'Big.', changes: ['One', 'Two'] }], 'v2.0.0'), 'Big.\n\n- One\n- Two\n');
  assert.equal(bodyFor(notes, 'v0.0.0'), null);
});

test('the run being edited is drawn with its own values, and what is still asked is marked', () => {
  const p = loadPage(fixture.snapshot());
  const row = { dir: 'in', n: 4, no: 5, l: 'CAM 3', plate: 'RTR-IN-05', end: '', endAuto: '', where: '', whereAuto: '' };
  const empty = p.cabRowFlowHtml(row, {});
  const titles = h => [...h.matchAll(/<b>([^<]+)<\/b>/g)].map(m => m[1]);
  assert.deepEqual(titles(empty), ['Router input 5', 'Rack panel', 'Wall plate or end of line', 'Comes from', 'Where']);
  assert.ok(empty.includes('CAM 3') && empty.includes('RTR-IN-05'));
  assert.ok(empty.includes('What sends the picture?'));
  assert.equal(empty.split('st ask').length - 1, 2, 'both unanswered boxes are marked');
  assert.ok(empty.includes('←') && !empty.includes('→'));
  const filled = p.cabRowFlowHtml(row, { connected: 'Handheld camera', room: 'Main hall, stage left' });
  assert.ok(filled.includes('Handheld camera') && filled.includes('Main hall, stage left'));
  assert.ok(!filled.includes('st ask'));
  assert.ok(filled.includes('Handheld camera sends its picture into Router input 5'));
  const out = p.cabRowFlowHtml({ dir: 'out', n: 0, no: 1, l: 'MON 1', endAuto: 'Stage monitor' }, {});
  assert.ok(out.includes('Router output 1') && out.includes('Ends at') && out.includes('Stage monitor') && out.includes('→'));
  assert.ok(!/far end/.test(empty + out));
});

test('the equipment on a run can be picked from the Devices page, and is saved on the device', () => {
  const snap = fixture.snapshot();
  const p = loadPage({ ...snap,
    mons: [{ id: 'mon-1', name: 'SCOPE-A', place: 'Main hall, FOH', feeds: [], up: true }, { id: 'mon-2', name: 'SCOPE-A', place: 'Lobby', feeds: [], up: true }],
    ndis: [{ id: 'ndi-1', kind: 'encoder', name: 'ENC-A', place: 'Rack', feed: 2, up: true }, { id: 'ndi-2', kind: 'decoder', name: 'DEC-A', place: 'Lobby', up: true }],
    ports: { ...snap.ports, rtr: { in: { 20: { connected: 'Handheld camera' }, 21: { connected: 'handheld camera' }, 22: { connected: 'Crane camera' } }, out: { 30: { connected: 'Stage screen' } } } } });
  const vals = (dir, n) => plain(p.cabDevChoices(dir, n)).map(c => c.v);
  // An output can feed a monitor, a recorder's input, a converter's input or an encoder; a decoder is not offered
  assert.deepEqual(vals('out', 12), ['mon:mon-1', 'mon:mon-2', 'deck:rec-1', 'conv:conv-1', 'ndi:ndi-1']);
  // Only what sends a picture back can be on an input
  assert.deepEqual(vals('in', 12), ['deck:rec-1', 'conv:conv-1']);
  // A device with one input says where it is now, because picking it moves it
  const by = v => plain(p.cabDevChoices('out', 12)).find(c => c.v === v);
  assert.equal(by('deck:rec-1').note, 'now on router out 5');
  assert.equal(by('ndi:ndi-1').note, 'now on router out 3');
  assert.equal(by('mon:mon-1').note, '');
  assert.equal(plain(p.cabDevChoices('out', 4)).find(c => c.v === 'deck:rec-1').note, '');
  // The pick is sent as the same change the Devices page makes
  assert.deepEqual(plain(p.cabDevBody('out', 12, 'mon:mon-2')), { action: 'mon-link', id: 'mon-2', op: 'add', port: 12 });
  assert.deepEqual(plain(p.cabDevBody('out', 12, 'deck:rec-1')), { action: 'deck-feed', id: 'rec-1', port: 12 });
  assert.deepEqual(plain(p.cabDevBody('out', 12, 'conv:conv-1')), { action: 'conv-link', id: 'conv-1', list: 'feeds', op: 'add', port: 12 });
  assert.deepEqual(plain(p.cabDevBody('out', 12, 'ndi:ndi-1')), { action: 'ndi-feed', id: 'ndi-1', feed: 12 });
  assert.deepEqual(plain(p.cabDevBody('in', 12, 'deck:rec-1')), { action: 'deck-ret-add', id: 'rec-1', port: 12 });
  assert.deepEqual(plain(p.cabDevBody('in', 12, 'conv:conv-1')), { action: 'conv-link', id: 'conv-1', list: 'returns', op: 'add', port: 12 });
  // Nothing picked, a device that is not in the list, or one that cannot be on an input: nothing is sent
  assert.equal(p.cabDevBody('out', 12, ''), null);
  assert.equal(p.cabDevBody('out', 12, 'mon:gone'), null);
  assert.equal(p.cabDevBody('in', 12, 'mon:mon-1'), null);
  // Two devices with one name are told apart by their place
  const sel = p.cabDevSelectHtml('out', 12, 'mon:mon-2');
  assert.ok(sel.includes('SCOPE-A · Main hall, FOH') && sel.includes('SCOPE-A · Lobby'));
  assert.ok(sel.includes('value="mon:mon-2" selected'));
  assert.ok(sel.includes('REC-A record input · Rack (now on router out 5)'));
  // Names already typed are offered once each, whatever their capitals
  assert.deepEqual(plain(p.cabNames()), ['Crane camera', 'Handheld camera', 'Stage screen']);
  // The picture of the run shows the pick and its place before anything is saved
  const row = { dir: 'out', n: 12, no: 13, l: 'OUT 13', end: '', endAuto: '', where: '', whereAuto: '' };
  const pic = p.cabRowFlowHtml(row, { dev: 'mon:mon-2' });
  assert.ok(pic.includes('SCOPE-A') && pic.includes('Lobby') && !pic.includes('st ask'));
});

test('a run with nothing plugged in can be said so, and then counts as complete', () => {
  const snap = fixture.snapshot();
  const reg = { plates: { in: '', out: 'RTR-OUT-{n}', inOn: '', outOn: '10,11' }, rtr: { in: {}, out: { 10: { notes: 'checked', status: 'fault' } } }, sw: { in: {}, out: {} }, rooms: {} };
  const p = loadPage({ ...snap, ports: reg, panels: [] });
  const run = n => plain(p.cabRuns('out'))[n];
  // A wall plate with nothing said about its end is a gap
  assert.equal(run(9).state, 'gaps');
  assert.deepEqual(run(9).gaps, ['end', 'where']);
  // One press marks it, through the port register's Spare status, and names no equipment
  const res = plain(p.cabMarkEmpty('out', 9));
  assert.equal(res.panels, false);
  assert.deepEqual(res.body.set, [{ dev: 'rtr', dir: 'out', port: 9, room: '', connected: '', signal: '', status: 'spare', notes: '', want: '', plate: '' }]);
  assert.equal(run(9).state, 'done');
  assert.deepEqual(run(9).gaps, []);
  // The picture says so, and asks for nothing more
  const pic = p.cabRowFlowHtml(run(9), plain(p.cabDraftFor('out', 9)));
  assert.ok(pic.includes('Nothing plugged in') && !pic.includes('st ask'));
  assert.ok(pic.includes('has nothing plugged in'));
  // Marking it again changes nothing
  assert.deepEqual(plain(p.cabMarkEmpty('out', 9)), { panels: false, body: null });
  // Unticking it in the form takes Spare off, and the gap is back
  const d = plain(p.cabDraftFor('out', 9));
  assert.equal(d.spare, true);
  assert.equal(plain(p.cabApply('out', 9, { ...d, spare: false })).body.set[0].status, '');
  assert.equal(run(9).state, 'gaps');
  // Another status and its notes are kept when the form is saved without the tick
  const k = plain(p.cabDraftFor('out', 10));
  assert.equal(k.spare, false);
  const kept = plain(p.cabApply('out', 10, { ...k, room: 'Lobby' })).body.set[0];
  assert.equal(kept.status, 'fault');
  assert.equal(kept.notes, 'checked');
  // A pick from Devices is not sent for a run marked empty
  assert.equal(plain(p.cabApply('out', 10, { ...k, spare: true, connected: 'Old screen' })).body.set[0].connected, '');
});

test('a wall plate port is named for the equipment and the plate, in the order the signal travels', () => {
  const reg = fixture.ports();
  reg.plates.outOn = '7-12';
  reg.plates.inOn = '3-4, 6, 10-13';
  reg.rtr.out[6] = { status: 'spare' };                            // router out 7, labelled "Lobby TV", now empty
  reg.rtr.out[8] = { status: 'spare', connected: 'Old screen' };   // out 9, "Green Room": empty wins over an old name
  reg.rtr.out[9] = { connected: 'Side screen' };                   // out 10, labelled with its plate only
  reg.rtr.in[10] = { connected: 'Crane camera' };                  // in 11, labelled with its plate only
  reg.rtr.in[11] = { connected: 'Crane camera' };                  // in 12: the same equipment on a second input
  reg.rtr.in[12] = { connected: 'RTR-IN-13 Organ camera' };        // in 13: typed with the plate in front
  const snap = fixture.snapshot();
  const p = loadPage({ ...snap, ports: reg,
    mons: [{ id: 'mon-1', name: 'SCOPE-A', place: 'Booth', feeds: [10], up: true }, { id: 'mon-2', name: 'SCOPE-B', place: 'Booth', feeds: [11, 11], up: true }] });
  const ins = p.portRows('rtr', 'in'), outs = p.portRows('rtr', 'out');

  // Nothing plugged in: the plate alone, in either direction
  assert.equal(target(outs, 7), 'RTR-OUT-7', 'marked as nothing plugged in: back to the plate');
  assert.equal(needsRename(outs, 7), true);
  assert.equal(target(outs, 9), 'RTR-OUT-9');
  assert.equal(target(ins, 10), 'RTR-IN-10');

  // An output leaves the router: plate, then equipment
  assert.equal(target(outs, 10), 'RTR-OUT-10 Side screen');
  // An input arrives at the router: equipment, then plate
  assert.equal(target(ins, 11), 'Crane camera RTR-IN-11');
  // One piece of equipment on two inputs keeps two different names, because the plate is in each
  assert.equal(target(ins, 12), 'Crane camera RTR-IN-12');
  assert.ok(row(ins, 11).checks.indexOf('Name used twice') < 0 && row(ins, 12).checks.indexOf('Name used twice') < 0);
  // Typed the other way round, it is still said once and in the right order
  assert.equal(target(ins, 13), 'Organ camera RTR-IN-13');

  // A plate-only label with a monitor recorded on it takes the monitor's name, with the input when it has more than one
  assert.equal(snap.rtr.outL[10], 'RTR-OUT-11');
  assert.equal(target(outs, 11), 'RTR-OUT-11 SCOPE-A');
  assert.equal(target(outs, 12), 'RTR-OUT-12 SCOPE-B SDI 1 and 2');

  // A label already in the agreed order asks for nothing, and still reads as a plate port with its plain name
  const done = fixture.snapshot();
  done.rtr.inL[3] = 'Stage camera RTR-IN-4';
  const q = loadPage(done);
  assert.equal(target(q.portRows('rtr', 'in'), 4), 'Stage camera RTR-IN-4');
  assert.equal(needsRename(q.portRows('rtr', 'in'), 4), false);
  assert.equal(row(q.portRows('rtr', 'in'), 4).plate, 'RTR-IN-4', 'a plate at the end of a label is still found');
  assert.equal(q.clean('Stage camera RTR-IN-4'), 'Stage camera', 'the plate is left off the name people see');
  assert.equal(q.clean('RTR-OUT-10 Side screen'), 'Side screen');
  assert.equal(q.offPlate('GR1 confidence', 'GR1'), 'confidence');
  assert.equal(q.offPlate('Stage camera RTR-IN-4', 'RTR-IN-4'), 'Stage camera');
  assert.equal(q.offPlate('Stage camera', 'RTR-IN-4'), 'Stage camera');
});

test('a port has a wall plate only when an Engineer listed it', () => {
  const p = loadPage(fixture.snapshot());
  assert.equal(p.portsText(p.platePorts('out')), '8, 11-16');
  // A marking is set but no ports are listed: no port has a plate, whatever the labels say
  const reg = fixture.ports();
  delete reg.plates.inOn; delete reg.plates.outOn;
  const q = loadPage({ ...fixture.snapshot(), ports: reg });
  assert.equal(q.portsText(q.platePorts('in')), '');
  assert.equal(q.portsText(q.platePorts('out')), '');
  assert.equal(q.plateName('out', 12), '', 'a label that looks like a plate marking does not make one');
  assert.equal(q.cabRuns('out')[12].plate, '');
});

test('equipment with more than one output says which one, and a router name over 40 characters is flagged', () => {
  const reg = fixture.ports();
  reg.plates.inOn = '3-4, 6, 10-14';
  reg.plates.outOn = '8, 10-12';
  reg.rtr.in[10] = { connected: 'Graphics computer', signal: 'Program' };   // in 11
  reg.rtr.in[11] = { connected: 'Graphics computer', signal: 'Fill' };    // in 12
  reg.rtr.in[12] = { connected: 'Graphics computer Key', signal: 'key' };   // in 13: already says it
  reg.rtr.in[13] = { signal: 'Fill' };                                    // in 14: no equipment named
  reg.rtr.in[8] = { connected: 'Camera A', signal: 'SDI B' };               // in 9, in the rack, no plate
  reg.rtr.out[9] = { connected: 'Stage screen', signal: 'HDMI 2' };         // out 10
  reg.rtr.out[10] = { connected: 'A very long name for a confidence monitor', signal: 'SDI 1' }; // out 11
  const p = loadPage({ ...fixture.snapshot(), ports: reg });
  const ins = p.portRows('rtr', 'in'), outs = p.portRows('rtr', 'out');

  // An input: equipment, which output, plate
  assert.equal(target(ins, 11), 'Graphics computer Program RTR-IN-11');
  assert.equal(target(ins, 12), 'Graphics computer Fill RTR-IN-12');
  assert.equal(target(ins, 13), 'Graphics computer Key RTR-IN-13', 'not said twice');
  assert.equal(target(ins, 14), 'RTR-IN-14', 'nothing to add it to: the plate alone');
  // Off a plate it still follows the equipment
  assert.equal(target(ins, 9), 'Camera A SDI B');
  // An output: plate, equipment, which input
  assert.equal(target(outs, 10), 'RTR-OUT-10 Stage screen HDMI 2');

  // The Videohub takes 40 characters. A longer name is flagged, and is not offered for renaming
  assert.equal(target(outs, 11).length > 40, true);
  assert.ok(row(outs, 11).checks.indexOf('Over 40 characters') >= 0);
  assert.ok(row(outs, 10).checks.indexOf('Over 40 characters') < 0);
  const offered = plain(p.renameList('rtr')).map(r => r.dir + r.no);
  assert.ok(offered.indexOf('out10') >= 0 && offered.indexOf('out11') < 0);
  assert.equal(p.renameCount(), offered.length);

  // The cabling form keeps it, sends it, and drops it when the run is marked empty
  const d = plain(p.cabDraftFor('in', 10));
  assert.equal(d.signal, 'Program');
  assert.deepEqual(plain(p.cabApply('in', 10, d)), { panels: false, body: null }, 'saved unchanged, nothing is sent');
  assert.equal(plain(p.cabApply('in', 10, { ...d, signal: ' Preview ' })).body.set[0].signal, 'Preview');
  assert.equal(plain(p.cabApply('in', 10, { ...d, spare: true })).body.set[0].signal, '');
  // The picture of the run says it with the equipment
  const run = plain(p.cabRuns('in'))[11];
  assert.equal(run.signal, 'Fill');
  assert.ok(p.cabRowFlowHtml(run, plain(p.cabDraftFor('in', 11))).includes('Graphics computer Fill'));

  assert.equal(p.withSignal('Graphics computer', 'Fill'), 'Graphics computer Fill');
  assert.equal(p.withSignal('Fill', 'fill'), 'Fill');
  assert.equal(p.withSignal('', 'Fill'), '');
  assert.equal(p.withSignal('Camera A', ''), 'Camera A');
});

test('a router output that feeds the switcher or a converter is not drawn as a screen', () => {
  const p = loadPage(fixture.snapshot({ deviceLinks: true }));
  // Out 2 is tied to switcher input 2: the path ends at the switcher, on that input
  const tie = plain(p.chainBoxes(p.trace(1), { d: 1 }));
  const end = tie[tie.length - 1];
  assert.equal(end.title, 'Switcher');
  assert.equal(end.kind, 'sw');
  assert.equal(end.lines[0], 'In 2 · ' + fixture.switcher().inL[2]);
  assert.equal(end.lines[1], 'Feeds the switcher');
  assert.equal(tie.filter(b => /Screen$/.test(b.tag)).length, 0);
  assert.equal(p.outEndName(1), 'Switcher input 2 (' + fixture.switcher().inL[2] + ')');
  // Out 6 feeds the converter
  const cv = plain(p.chainBoxes(p.trace(5), { d: 5 })).slice(-1)[0];
  assert.match(cv.tag, /Converter$/);
  assert.equal(cv.lines[0], 'Takes this feed in');
  assert.equal(p.outEndName(5), cv.title);
  // A real screen is still a screen, and "is showing" is kept for it
  assert.match(plain(p.chainBoxes(p.trace(7), { d: 7 })).slice(-1)[0].tag, /^Lobby · Other screen$/);
  assert.equal(p.outEndName(7), null);
});

test('a path on the map offers the cabling form for the runs on it', () => {
  const p = loadPage(fixture.snapshot({ deviceLinks: true }));
  // Foyer (out 8) shows Camera A on router in 9: both ends are cable runs
  assert.deepEqual(plain(p.mapCabEnds(7)), [{ dir: 'in', n: 8 }, { dir: 'out', n: 7 }]);
  // Out 2 only reaches the switcher, so the output has no run to fill in
  assert.equal(plain(p.mapCabEnds(1)).filter(e => e.dir === 'out').length, 0);
  // Only an engineer on the live system is offered it
  assert.equal(p.mapCabButtons(7), '');
});

test('Full patch offers the cabling form only to an engineer on the live system', () => {
  const p = loadPage(fixture.snapshot({ deviceLinks: true }));
  // The test page is not a live engineer session: no column, and the empty row spans the five that are there
  assert.equal(p.patchRows().includes('data-act="map-cab"'), false);
});

test('a monitor refusing the connection is said so, with what to do', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  snap.mons = [{ id: 'mon-1', place: 'Booth', name: 'MON-A', feeds: [7], up: false, refusing: true }, { id: 'mon-2', place: 'Booth', name: 'MON-B', feeds: [8], up: false }];
  const p = loadPage(snap);
  assert.equal(plain(p.monState(7)).text, 'MON-A is refusing the connection');
  assert.equal(plain(p.monState(8)).text, 'MON-B is not answering');
  const found = plain(p.findings()).map(f => f.t);
  assert.ok(found.includes('MON-A is refusing the connection. Restart it, or close other software connected to it.'));
  assert.ok(found.includes('MON-B is not answering.'));
});

test('a monitor with two screens says what each one is showing', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  snap.mons = [{ id: 'mon-1', place: 'Booth', name: 'SCOPE-A', feeds: [7, 8], up: true, scopes: [{ mode: 'WaveformLuma', audio: null }, { mode: 'AudioDbvu', audio: 1 }] },
    { id: 'mon-2', place: 'Booth', name: 'MON-B', feeds: [6], up: true, input: 'SDI 1', scopes: [] },
    { id: 'mon-3', place: 'Booth', name: 'SCOPE-C', feeds: [], up: true, scopes: [null, { mode: 'SomethingNew', audio: 3 }] }];
  const p = loadPage(snap);
  assert.deepEqual(plain(p.monScopes(snap.mons[0])), ['Screen A: waveform', 'Screen B: audio meters (VU), channels 3 and 4']);
  assert.deepEqual(plain(p.monScopes(snap.mons[1])), [], 'a monitor that reports no scope says nothing');
  assert.deepEqual(plain(p.monScopes(snap.mons[2])), ['Screen B: SomethingNew'], 'a mode this app does not know is shown as the unit names it');
});

test('a lock says where it was set, and a recorder says when it is full or its card is bad', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  snap.rtr.lock = snap.rtr.outL.map((_, i) => i < 2); snap.rtr.own = snap.rtr.outL.map((_, i) => i === 0); snap.rtr.take = snap.rtr.outL.map((_, i) => i === 3);
  snap.decks = [{ id: 'deck-1', place: 'Rack', name: 'DECK-A', feed: null, returns: [], up: false, refusing: true },
    { id: 'deck-2', place: 'Rack', name: 'DECK-B', feed: null, returns: [], up: true, status: 'stopped', card: 'error' },
    { id: 'deck-3', place: 'Rack', name: 'DECK-C', feed: null, returns: [], up: true, status: 'record', card: 'mounted', blocked: false, remainSec: 7200 },
    { id: 'deck-4', place: 'Rack', name: 'DECK-D', feed: null, returns: [], up: true, status: 'stopped', card: 'empty' }];
  const p = loadPage(snap);
  assert.match(p.lockChip(0), /Locked from here/);
  assert.match(p.lockChip(1), />Locked</);
  assert.equal(p.lockChip(2), '');
  assert.match(p.takeChip(3), /Waits for Take/);
  assert.equal(p.takeChip(0), '');
  assert.deepEqual(snap.decks.map(k => p.deckLine(k)), ['Refusing the connection', 'Card error', 'Recording, 2 h of space left', 'No card']);
  const found = plain(p.findings()).map(f => f.t);
  assert.ok(found.includes('DECK-A is refusing the connection. Too many things are connected to it.'));
  assert.ok(found.includes('DECK-B reports a card error.'));
  // A router that answers with nothing to show is said so
  const snap2 = fixture.snapshot({ deviceLinks: true }); snap2.rtr.present = false;
  assert.ok(plain(loadPage(snap2).findings()).some(f => /reports no router attached/.test(f.t)));
});

test('a streaming encoder says whether the stream is up, and a restart is worded for a recording', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  snap.encs = [{ id: 'enc-1', place: 'Rack', name: 'ENC-A', feed: 7, up: true, status: 'Streaming', bitrate: 6000000, duration: 4500 },
    { id: 'enc-2', place: 'Rack', name: 'ENC-B', feed: null, up: true, status: 'Interrupted' },
    { id: 'enc-3', place: 'Rack', name: 'ENC-C', feed: null, up: true, status: 'Idle' },
    { id: 'enc-4', place: 'Rack', name: 'ENC-D', feed: null, up: false }];
  const p = loadPage(snap);
  assert.deepEqual(snap.encs.map(e => plain(p.encState(e)).text), ['Streaming, 6.0 Mb/s, for 1 h 15 min', 'Stream interrupted', 'Not streaming', 'Not answering']);
  assert.match(p.encChip(7), /ENC-A: Streaming/);
  assert.equal(p.encChip(8), '');
  // The path to that output ends at the encoder, not at a screen
  assert.equal(p.outEndName(7), 'ENC-A');
  const found = plain(p.findings()).map(f => f.t);
  assert.ok(found.includes('ENC-B reports the stream is interrupted.'));
  assert.ok(found.includes('ENC-D is not answering.'));
  // The restart question
  const idle = plain(p.deckRestartAsk({ name: 'DECK-A', status: 'stopped' })), rec = plain(p.deckRestartAsk({ name: 'DECK-A', status: 'record' }));
  assert.deepEqual([idle.rec, idle.yes], [false, 'Restart']);
  assert.match(idle.text, /^Restart DECK-A\?/);
  assert.deepEqual([rec.rec, rec.yes], [true, 'Stop the recording and restart']);
  assert.match(rec.text, /DECK-A is recording\. Restarting it stops the recording/);
});

test('a display is the end of a path: after its decoder, or on a router output of its own', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  snap.ndis = [{ id: 'ndi-1', kind: 'encoder', ndiName: 'TX-A', unit: 'ENC-A', feed: 7, up: true, signIn: 'ok', place: 'Rack' },
    { id: 'ndi-2', kind: 'decoder', unit: 'DEC-A', source: 'P1', from: 'ndi-1', up: true, signIn: 'ok', place: 'Lobby' }];
  snap.disps = [{ id: 'disp-1', place: 'Lobby', name: 'Lobby left', unit: 'DISP-A', model: 'QB00X', from: 'ndi-2', feed: null, power: 'standby', up: true },
    { id: 'disp-2', place: 'Cafe', name: '', unit: '', model: 'QB00X', from: null, feed: 9, power: 'on', up: true },
    { id: 'disp-3', place: 'Hall', name: '', unit: 'DISP-C', model: 'QB00X', from: null, feed: null, up: false }];
  const p = loadPage(snap);
  assert.deepEqual(snap.disps.map(d => p.dispName(d)), ['Lobby left', 'Display in Cafe', 'DISP-C']);
  assert.deepEqual(snap.disps.map(d => plain(p.dispState(d)).text), ['In standby', 'On', 'Not answering']);
  assert.deepEqual(snap.disps.map(d => p.dispSrcText(d)), ['Plugged into DEC-A', 'Router out 10', 'What feeds it is not set']);
  // The decoder's own lines name the screen and its state
  assert.ok(plain(p.ndiLines(snap.ndis[1])).includes('Screen: Lobby left, in standby'));
  assert.match(p.ndiDisplaysHtml(false), /Lobby left, in standby/);
  // A display on a router output is the name at the end of that output
  assert.equal(p.outEndName(9), 'Display in Cafe');
  assert.ok(plain(p.findings()).map(x => x.t).includes('DISP-C is not answering.'));
  const rows = plain(p.devRows()).filter(r => r.role === 'Display');
  assert.deepEqual(rows.map(r => r.conn), ['Plugged into DEC-A', 'Router out 10', 'What feeds it is not set']);
});

test('a display that is on says its input, and displays of one model on different software are pointed out', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  const d = (id, sw, extra) => Object.assign({ id, place: 'Hall', name: id.toUpperCase(), unit: '', model: 'QB00X', from: null, feed: null, power: 'standby', up: true, input: null, sw, swAt: sw ? '2030-01-05T10:00:00.000Z' : '' }, extra);
  snap.disps = [d('a', 'S-1100.8', { power: 'on', input: 'HDMI 3' }), d('b', 'S-1100.8'), d('c', 'S-1000.2'), d('e', ''), d('g', 'S-9', { model: 'QB11Y' })];
  const p = loadPage(snap);
  assert.equal(plain(p.dispState(snap.disps[0])).text, 'On, HDMI 3');
  assert.equal(p.dispWords(snap.disps[0]), 'A, on, HDMI 3');
  assert.equal(p.dispWords(snap.disps[1]), 'B, in standby');
  assert.match(p.dispSwText(snap.disps[1]), /^S-1100\.8, read /);
  assert.match(p.dispSwText(snap.disps[3]), /^Not read yet/);
  // One line for the model with two versions, the commoner first; a model all on one version is not mentioned
  const mixed = plain(p.dispSwMixed());
  assert.deepEqual(mixed.map(x => x.text), ['Samsung QB00X displays are on different software: S-1100.8 (2), S-1000.2 (1).']);
  assert.deepEqual(mixed[0].odd, ['C']);
  assert.ok(plain(p.findings()).map(x => x.t).includes(mixed[0].text));
});

test('anything a person looks at is a screen: listed in Room screens without a Space, and named with its device', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  const inSpace = snap.spaces[0].dests[0];
  const free = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].filter(o => !snap.spaces.some(g => g.dests.includes(o)));
  snap.mons = [];
  snap.disps = [
    { id: 'disp-1', kind: 'display', place: 'Booth', name: 'MV-A', ip: '10.0.0.61', from: null, feed: free[0], power: 'standby', up: true },
    { id: 'disp-2', kind: 'led', place: 'Stage', name: 'Stage wall', ip: '', from: null, feed: free[1], power: null, up: null },
    { id: 'disp-3', kind: 'projector', place: 'Hall', name: 'Hall projector', ip: '', from: null, feed: inSpace, power: null, up: null },
    { id: 'disp-4', kind: 'tv', place: 'Stage', name: 'Stage TV', ip: '', from: null, feed: free[1], power: null, up: null }];
  const p = loadPage(snap);
  assert.deepEqual(snap.disps.map(d => p.dispKind(d)), ['Display', 'LED wall', 'Projector', 'TV']);
  // A screen that is not on the network has no state to report, and is not called "not answering"
  assert.equal(plain(p.dispState(snap.disps[1])).text, 'Not watched');
  assert.deepEqual(plain(p.outScreens(free[1])), ['Stage wall', 'Stage TV']);
  assert.equal(plain(p.findings()).some(f => /Stage wall|Hall projector/.test(f.t)), false);
  const rows = plain(p.mapModel().screens);
  const row = o => rows.filter(r => r.d === o)[0];
  // Not in any Space, and still listed, under the place the screen is in
  assert.equal(row(free[0]).sub, 'MV-A, in standby');
  assert.equal(row(free[0]).g, 'Booth');
  // Two screens on one output are both named
  assert.equal(row(free[1]).sub, 'Stage wall; Stage TV');
  // Where a screen is recorded decides its Space: this one is on an output that used to be listed in a Space by hand
  assert.equal(rows.filter(r => r.d === inSpace).length, 1);
  assert.equal(row(inSpace).g, 'Hall');
  assert.equal(row(inSpace).sub, 'Hall projector');
  // The Overview lists the screens no Space holds, so an Engineer can see what volunteers have not been given
  assert.deepEqual(plain(p.looseScreens()).map(x => x[0]).sort((a, b) => a - b), [free[0], free[1], inSpace].sort((a, b) => a - b));
  assert.match(p.looseScreensHtml(), /Screens not in a space/);
  assert.match(p.looseScreensHtml(), /MV-A, in standby/);
  assert.equal(p.looseScreensHtml().includes('Hall projector'), true, 'Hall is not a Space, so the projector there is in none');
  // An output nobody named is called after the screen on it, and the screen is then not named twice
  const q = loadPage(Object.assign({}, snap, { disps: [Object.assign({}, snap.disps[0], { feed: free[2] })], rtr: Object.assign({}, snap.rtr, { outL: snap.rtr.outL.map((l, o) => o === free[2] ? 'RTR-OUT-' + (o + 1) : l) }) }));
  assert.equal(q.outName(free[2]), 'MV-A');
  assert.deepEqual(plain(q.outScreens(free[2])), ['In standby']);
  const dev = plain(p.devRows()).filter(r => r.id === 'disp-2')[0];
  assert.deepEqual([dev.role, dev.model, dev.ip, dev.up], ['LED wall', 'Not on the network', '', null]);
});

test('the Spaces page says which screen is on a router output, by kind and name', () => {
  const snap = fixture.snapshot({ deviceLinks: true });
  const inSpace = snap.spaces[0].dests[0];
  const free = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].filter(o => !snap.spaces.some(g => g.dests.includes(o)));
  snap.mons = [];
  snap.disps = [
    { id: 'disp-1', kind: 'tv', place: 'Booth', name: '', unit: 'Wall-1', ip: '10.0.0.61', from: null, feed: free[0], power: 'standby', up: true },
    { id: 'disp-2', kind: 'other', place: 'Stage', name: '', ip: '', from: null, feed: free[1], power: null, up: null },
    { id: 'disp-3', kind: 'projector', place: 'Hall', name: 'Hall projector', ip: '', from: null, feed: inSpace, power: null, up: null }];
  const p = loadPage(snap);
  assert.equal(p.outDevices(free[0]), 'TV Wall-1');
  assert.equal(p.outDevices(free[1]), 'Screen', 'a screen nothing else is known about is said by its kind');
  assert.equal(p.outDevices(snap.spaces[0].dests[1]), 'Screen', 'an output moved over from an old Space, with nothing else known about it');
  assert.equal(p.outDevices(inSpace), 'Projector Hall projector');
  assert.equal(p.outDevices(free[2]), '');
  assert.equal(p.dispKind({ kind: 'other' }), 'Other screen');
});

test('a Space is a room: it shows what is recorded as being there, and an output with no device is only cabling', () => {
  const snap = fixture.snapshot(), reg = fixture.ports();
  snap.spaces = [
    { id: 'hall', name: 'Hall', order: [11, 9], confirm: false, hidden: false, modes: [] },
    { id: 'annex', name: 'Hall Annex', order: [], confirm: false, hidden: true, modes: [] }];
  snap.mons = [{ id: 'mon-1', name: 'Booth scope', place: 'Hall booth', feeds: [9], input: null, up: true }];
  snap.disps = [
    { id: 'disp-1', kind: 'tv', place: 'Hall', name: 'Side TV', ip: '', from: null, feed: 11, power: null, up: null },
    { id: 'disp-2', kind: 'projector', place: 'Hall Annex', name: 'Annex projector', ip: '', from: null, feed: 10, power: null, up: null },
    { id: 'disp-3', kind: 'tv', place: 'Hall foyer', name: 'Foyer TV', ip: '', from: 'ndi-9', feed: null, power: null, up: null },
    { id: 'disp-4', kind: 'tv', place: 'Shed', name: 'Shed TV', ip: '', from: null, feed: 12, power: null, up: null }];
  reg.rtr.out = { 13: { room: 'Hall stage left' }, 14: { room: 'Hall stage right', connected: 'Confidence monitor' } };
  const p = loadPage({ ...snap, ports: reg });
  const hall = p.grp('hall'), annex = p.grp('annex');
  // Screens come from where they are recorded, in the order saved for the Space. The longest room name wins.
  assert.deepEqual(plain(hall.dests), [11, 9]);
  assert.deepEqual(plain(annex.dests), [10]);
  assert.equal(p.groupOf(12), undefined, 'a screen whose place is in no Space is in none');
  assert.equal(p.groupOf(13), undefined, 'a router output with only a place recorded is cabling, not a screen');
  const t = plain(p.spaceThings(hall));
  // A screen that is not on a router output is a screen all the same, listed after the ones that are
  assert.deepEqual(t.ends.map(x => x.d), [11, 9, -1]);
  assert.match(t.ends[0].text, /TV Side TV · router out 12$/);
  assert.equal(t.ends[2].text, 'Foyer TV · TV · foyer');
  assert.deepEqual(t.devices.map(x => x.text), ['Booth scope · Monitor · booth', 'Side TV · TV']);
  assert.deepEqual(t.cabling.map(x => x.text), [p.clean(snap.rtr.outL[13]) + ' · Router out 14, nothing recorded as plugged in · stage left', 'Confidence monitor · Router out 15 · stage right']);
  // The path to an output with nothing on it ends at cabling, and says so
  const end = plain(p.chainBoxes(p.trace(13), { d: 13 })).slice(-1)[0];
  assert.deepEqual([end.tag, end.lines[0]], ['Hall stage left · Cabling', 'Nothing recorded as plugged in']);
  assert.equal(plain(p.chainBoxes(p.trace(14), { d: 14 })).slice(-1)[0].tag, 'Hall stage right · Plugged in');
  // A snapshot saved before a Space was a room: its hand-picked outputs are treated as screens recorded there
  const old = loadPage(fixture.snapshot());
  assert.deepEqual(plain(old.grp('lobby').dests), fixture.spaces()[0].dests);
  assert.equal(old.dispKind(old.disps().filter(d => d.place === 'Lobby')[0]), 'Other screen');
});


test('the router and switcher are joined by the cables recorded, whichever ports those are', () => {
  // Router out 12 feeds switcher input 3, and switcher out 2 comes back on router in 15. Nothing is on the first ports.
  const snap = fixture.snapshot();
  snap.ties = { toSwitcher: [[11, 3]], toRouter: [[1, 14]] };
  snap.spaces = [{ id: 'lobby', name: 'Lobby', order: [], confirm: false, hidden: false, modes: [] }];
  snap.disps = [{ id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: 6, power: null, up: null }];
  snap.rtr.route[6] = 14; snap.sw.route[1] = 3; snap.rtr.route[11] = 9;
  const p = loadPage(snap);
  assert.deepEqual([p.swInOf(11), p.outOfSwIn(3), p.swOutOf(14), p.inOfSwOut(1)], [3, 11, 1, 14]);
  assert.deepEqual([p.swInOf(0), p.swOutOf(0), p.outOfSwIn(1)], [null, null, null], 'the first ports are not ties unless recorded');
  // The picture is followed back through those cables: screen, router in 15, switcher out 2, switcher in 3, router out 12, router in 10
  assert.deepEqual(plain(p.trace(6)).map(h => h.port), ['Router out 7', 'Router in 15', 'Switcher out 2', 'Switcher in 3', 'Router out 12', 'Router in 10']);
  assert.equal(p.outEndName(11), 'Switcher input 3 (' + snap.sw.inL[3] + ')');
  assert.equal(p.outEndName(0), null);
  // The Devices page lists each cable with its own remove button, offers the ports still free, and the quick fill
  const html = p.tieEditHtml((k, v) => k + v);
  assert.match(html, /Out 12 → In 3<button type="button" class="xbtn" data-act="tie-rm" data-dir="to" data-port="11"/);
  assert.match(html, /Out 2 → In 15<button type="button" class="xbtn" data-act="tie-rm" data-dir="back" data-port="14"/);
  assert.equal(html.includes('<option value="11">Router out 12'), false, 'an output already tied is not offered again');
  assert.match(html, /data-act="tie-fill" data-dir="to"/);
  assert.match(html, /does not assume which ports are tied/);
  // A snapshot saved with the two old counts still reads as the first ports in order
  const old = loadPage(fixture.snapshot());
  assert.deepEqual([old.swInOf(3), old.swInOf(4), old.swOutOf(1), old.swOutOf(2)], [4, null, 1, null]);
});

test('an output recorded as going to two places is flagged, and is in no Space until it is settled', () => {
  const snap = fixture.snapshot();
  snap.spaces = [{ id: 'lobby', name: 'Lobby', order: [], confirm: false, hidden: false, modes: [] }, { id: 'booth', name: 'Booth', order: [], confirm: false, hidden: false, modes: [] }];
  snap.mons = [{ id: 'mon-1', name: 'Booth scope', place: 'Booth', feeds: [9, 9], input: null, up: true }];
  snap.disps = [{ id: 'disp-1', kind: 'tv', place: 'Lobby', name: 'Lobby TV', ip: '', from: null, feed: 9, power: null, up: null },
    { id: 'disp-2', kind: 'tv', place: 'Lobby', name: 'Desk TV', ip: '', from: null, feed: 10, power: null, up: null },
    { id: 'disp-3', kind: 'other', place: 'Lobby', name: '', ip: '', from: null, feed: 11, power: null, up: null }];
  const p = loadPage(snap);
  assert.deepEqual(plain(p.doubledOuts()), [{ o: 9, who: ['the monitor Booth scope', 'the screen Lobby TV'] }]);
  assert.deepEqual(plain(p.grp('lobby').dests), [10, 11]);
  assert.deepEqual(plain(p.grp('booth').dests), []);
  assert.match(p.doublesHtml(), /Outputs recorded as going to two places/);
  assert.match(p.doublesHtml(), /Router out 10 · [^<]*: the monitor Booth scope and the screen Lobby TV/);
  // A screen carried over and never named is shown, and is not one a volunteer may change
  assert.equal(p.bareOut(11), true);
  assert.equal(p.bareOut(10), false);
  snap.mons = []; 
  assert.equal(loadPage(snap).doublesHtml(), '');
});


test('Start over says what each level clears, with counts, before anything is typed', () => {
  const p = loadPage(fixture.snapshot());
  const spaces = plain(p.resetCounts('spaces')), records = plain(p.resetCounts('records')), factory = plain(p.resetCounts('factory'));
  assert.deepEqual(spaces, ['1 space']);
  assert.equal(records.includes('1 recorder') && records.includes('1 converter') && records.includes('1 space'), true);
  assert.equal(records.includes('6 cables between the router and switcher'), true);
  assert.equal(records.some(x => /screen/.test(x)), false, 'screens that exist only because an old snapshot listed outputs are not counted');
  assert.deepEqual(factory.slice(records.length), ['the main router and switcher addresses']);
  // Nothing is asked for until a level is chosen
  assert.equal(p.resetHtml().includes('reset-word'), false);
  assert.match(p.resetHtml(), /A backup is made first, and nothing is sent to any device/);
  p.resetPickSet('records');
  assert.match(p.resetHtml(), /This will clear:<\/b> 1 space, [^<]*1 recorder/);
  assert.match(p.resetHtml(), /Type RESET to confirm/);
});


test('Backups lists what each one holds, and asks before deleting or putting one back', () => {
  const p = loadPage(fixture.snapshot());
  const list = [{ name: 'backup-2031-03-02-04-00-00-scheduled', why: 'scheduled', at: '2031-03-02T04:00:00Z', devices: 3, spaces: 1, teams: 0, main: true, pin: true },
    { name: 'backup-2031-03-01-10-00-00-before-reset', why: 'before-reset', at: '2031-03-01T10:00:00Z', devices: 0, spaces: 0, teams: 2, main: false, pin: false }];
  assert.equal(p.bkHolds(list[0]), '3 devices, 1 space, 0 teams');
  assert.equal(p.bkHolds(list[1]), 'no main router or switcher, 0 devices, 0 spaces, 2 teams');
  p.bkSet([], null);
  assert.match(p.bkHtml(), /No backups yet/);
  assert.match(p.bkHtml(), /No schedule is set/);
  p.bkSet(list, { every: 'weekly', at: '04:00', day: 3, keep: 6, last: '' });
  let h = p.bkHtml();
  assert.match(h, /Scheduled<\/td>/);
  assert.match(h, /Before a reset<\/td>/);
  assert.match(h, /Set: every Wednesday at 04:00, keeping the newest 6\./);
  assert.equal(h.includes('bk-word'), false, 'nothing is asked for until a backup is chosen');
  p.bkSet(list, null, list[0].name);
  h = p.bkHtml();
  assert.match(h, /Type RESTORE to confirm/);
  assert.match(h, /The setup as it is now is backed up first/);
  p.bkSet(list, null, '', list[1].name);
  assert.match(p.bkHtml(), /Delete it\? <button[^>]*data-act="bk-del-yes" data-name="backup-2031-03-01-10-00-00-before-reset"/);
});


test('the Engineer overview offers to change any router output, and says when it is pretend', () => {
  const p = loadPage(fixture.snapshot());
  assert.equal(p.engLive(), false, 'a snapshot is never the live system');
  const h = p.anyRouteHtml();
  assert.match(h, /Change any router output/);
  assert.match(h, /Pretend\. Nothing reaches the router\./);
  assert.equal((h.match(/<option /g) || []).length, fixture.router().outL.length + fixture.router().inL.length);
  assert.match(h, /Showing now: \d+ · /);
  assert.doesNotMatch(h, /undefined|NaN/);
});


test('the sources an Engineer can allow for a space include every router input, with the ones from the switcher', () => {
  const p = loadPage(fixture.snapshot());
  const h = p.spSourcesHtml({ id: 'lobby', sources: [9] });
  assert.equal((h.match(/data-sp-src=/g) || []).length, fixture.router().inL.length, 'one tick box for each router input');
  assert.match(h, /From the switcher/, 'inputs that come back from the switcher are offered');
  assert.match(h, /type="search"/);
  assert.match(h, /1 of \d+ ticked/);
  assert.equal((h.match(/ checked>/g) || []).length, 1);
  assert.doesNotMatch(h, /undefined|NaN/);
});


test('teams and the app settings each have their own Engineer page, apart from Spaces', () => {
  const p = loadPage(fixture.snapshot());
  const path = require('path'), fs = require('fs');
  const html = fs.readFileSync(path.join(__dirname, '..', 'venue-router.html'), 'utf8');
  for (const page of ['teams', 'settings']) assert.match(html, new RegExp('data-nav="' + page + '" data-eng'), page + ' is in the menu, for Engineers only');
  const fn = name => { const a = html.indexOf('function ' + name + '(){'); return html.slice(a, html.indexOf('\nfunction ', a + 10)); };
  const spaces = fn('renderSpaces'), teams = fn('renderTeams'), settings = fn('renderSettings');
  assert.match(teams, /<h2>Teams<\/h2>/);
  assert.match(teams, /Add a team/);
  for (const part of [/Protect Engineer view/, /Locking a device that is left alone/, /<h2>Updates/, /bkHtml\(\)/, /resetHtml\(\)/]) {
    assert.match(settings, part);
    assert.doesNotMatch(spaces, part, 'the Spaces page no longer holds ' + part);
  }
  assert.ok(settings.indexOf('bkHtml()') < settings.indexOf('resetHtml()'), 'Start over comes last');
  assert.doesNotMatch(spaces, /<h2>Teams<\/h2>/);
  assert.match(spaces, /data-nav="teams">Teams page/, 'a space still points to where its team is set');
  for (const page of ['teams', 'settings']) { p.show(page, 'engineer'); assert.doesNotMatch(p.mainHtml(), /undefined|NaN/); assert.ok(p.mainHtml().length > 100); }
});
