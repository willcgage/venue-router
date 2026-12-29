// Live server for Venue Router. It watches, with one exception: an engineer can rename ports on the main router and
// inputs on the main switcher (see setLabels, renameSwitcherInputs and the /labels route). It never changes a route,
// a lock, what a mix is cut to, or any other setting on any device.
// Holds one connection to the router and two to the ATEM (routing and mix state), and pushes every change to the page.
// The main router and the main switcher are each optional: a venue can have both, one, or neither. Without them the app
// still keeps the record of devices, screens, spaces and cabling, and still watches the other devices.
// It never changes a device. Routers and switchers are only listened to. HyperDeck recorders are asked for their
// status, because they report nothing unless asked. Teranex converters and SmartView monitors are only listened to.
// Magewell NDI converters are asked only for what they answer without signing in: that they are there, and on newer
// units the picture format. The app never signs in to them and stores no password for them.
// No route, record, play or settings command is ever sent.
// Usage: node server.js [router-ip] [switcher-ip] [--data=folder]     (PORT and HOST can be set in the environment)
// The two addresses are only used when nothing is saved yet, and can be left out. If nothing is saved yet, the app shows a first-time setup page that asks for them,
// and either or both can be left empty there. They can be added, replaced or removed later on the Devices page.
// --data says where the saved setup lives. Without it, that is this folder.
const net = require('net');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
// The tests swap in a stand-in for the switcher library, because there is no pretend ATEM to connect to.
const { Atem } = require(process.env.VENUE_ATEM_MODULE || 'atem-connection');
const crypto = require('crypto');
const { DATA, args, file: dataFile } = require('./data-dir');
// What each kind of device is, and the one shape a cable is recorded in. The page is given the same file.
const Kinds = require('./device-kinds');

// Where to listen. config.json (written by the install scripts) can set host and port; the environment overrides it.
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(dataFile('config.json'), 'utf8').replace(/^﻿/, '')); } catch (e) {}
const PORT = +(process.env.PORT || cfg.port || 8787);
const HOST = process.env.HOST || cfg.host || '127.0.0.1';
const log = msg => console.log(new Date().toISOString().replace('T', ' ').slice(0, 19) + '  ' + msg);
// A save is written beside the file and then moved over it, so a power cut in the middle leaves the old file whole.
function writeFile(file, data) { fs.writeFileSync(file + '.tmp', data); fs.renameSync(file + '.tmp', file); }

// Videohub Ethernet Protocol listener. Reads the status dump and every later update block.
//
// A connection can die without either end being told, for instance when the network drops for a while. The protocol
// has a question for that, PING, which changes nothing and is answered with ACK. It is sent every HUB_PING_MS. Once a
// device has answered one, a later PING that brings nothing back within HUB_PING_WAIT_MS means the connection is dead:
// it is dropped and made again. A device that has never answered a PING is left alone, in case it does not know the
// question.
const HUB_PING_MS = +process.env.VENUE_HUB_PING_MS || 10000, HUB_PING_WAIT_MS = +process.env.VENUE_HUB_PING_WAIT_MS || 5000;
function hub(ip, onChange) {
  // own: the lock was set from this computer's address. take: a change to that output waits for the Take button.
  // present: false when the device says no router is attached, 'update' when it says its software must be updated.
  const st = { model: null, name: null, inL: [], outL: [], route: [], lock: [], own: [], take: [], present: null, up: false };
  let buf = '', closed = false, sock = null, waiting = null;
  // The device answers in the order it was asked, so answers are matched to questions by a queue: 'ping' or 'rename'
  let asked = [], pingKnown = false, pingWait = null;
  const ping = setInterval(() => {
    if (!sock || !st.up || asked.indexOf('ping') >= 0) return;
    const s = sock;
    asked.push('ping');
    s.write('PING:\n\n');
    clearTimeout(pingWait);
    pingWait = setTimeout(() => { if (pingKnown && sock === s && asked.indexOf('ping') >= 0) { log('Router connection to ' + ip + ' went silent; connecting again.'); s.destroy(); } }, HUB_PING_WAIT_MS);
  }, HUB_PING_MS);
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; clearInterval(ping); clearTimeout(pingWait); if (sock) sock.destroy(); } });
  // One of the two things this app can change on a router: which input one output shows. It is only ever called
  // for a screen in a Space where an Engineer has turned live changes on, after every check in liveRoute.
  Object.defineProperty(st, 'setRoute', { enumerable: false, value: (out, inp) => new Promise((resolve, reject) => {
    if (!sock || !st.up) return reject(new Error('The router is not answering.'));
    if (waiting) return reject(new Error('Another change is still being sent. Try again in a moment.'));
    const t = setTimeout(() => { waiting = null; reject(new Error('The router did not confirm the change.')); }, 5000);
    waiting = ok => { clearTimeout(t); ok ? resolve() : reject(new Error('The router refused the change.')); };
    asked.push('route');
    sock.write('VIDEO OUTPUT ROUTING:\n' + out + ' ' + inp + '\n\n');
  }) });
  // The other: new names for ports. list is [{port, to}], counted from 0.
  // The device answers ACK or NAK, then reports the new labels itself, which is what updates st.
  Object.defineProperty(st, 'setLabels', { enumerable: false, value: (dir, list) => new Promise((resolve, reject) => {
    if (!sock || !st.up) return reject(new Error('The router is not answering.'));
    if (waiting) return reject(new Error('Another rename is still being sent. Try again in a moment.'));
    const t = setTimeout(() => { waiting = null; reject(new Error('The router did not confirm the change.')); }, 5000);
    waiting = ok => { clearTimeout(t); ok ? resolve() : reject(new Error('The router refused the change.')); };
    asked.push('rename');
    sock.write((dir === 'in' ? 'INPUT LABELS:' : 'OUTPUT LABELS:') + '\n' + list.map(c => c.port + ' ' + c.to).join('\n') + '\n\n');
  }) });
  function block(lines) {
    const head = lines[0].replace(/:$/, '');
    if (head === 'ACK' || head === 'NAK') {
      // Any answer to a PING shows the device is there. Only ACK shows it knows the question.
      if (asked.shift() === 'ping') { if (head === 'ACK') pingKnown = true; return; }
      if (waiting) { const w = waiting; waiting = null; w(head === 'ACK'); }
      return;
    }
    const each = fn => lines.slice(1).forEach(l => { const m = l.match(/^(\d+) (.*)$/); if (m) fn(+m[1], m[2]); });
    if (head === 'INPUT LABELS') each((i, v) => (st.inL[i] = v));
    else if (head === 'OUTPUT LABELS') each((i, v) => (st.outL[i] = v));
    else if (head === 'VIDEO OUTPUT ROUTING') each((i, v) => (st.route[i] = +v));
    else if (head === 'VIDEO OUTPUT LOCKS') each((i, v) => { st.lock[i] = v !== 'U'; st.own[i] = v === 'O'; });
    else if (head === 'TAKE MODE') each((i, v) => (st.take[i] = v === 'true'));
    else if (head === 'VIDEOHUB DEVICE') lines.slice(1).forEach(l => {
      const m = l.match(/^(.*?): (.*)$/);
      if (m && m[1] === 'Device present') st.present = m[2] === 'true' ? true : m[2] === 'false' ? false : 'update';
      if (m && m[1] === 'Model name') st.model = m[2];
      if (m && m[1] === 'Friendly name') st.name = m[2];
    });
    else return;
    onChange();
  }
  function connect() {
    if (closed) return;
    // An address may carry its own port, as in 127.0.0.1:19990. The tests use that to reach their pretend devices.
    const at = String(ip).split(':');
    const s = sock = net.connect({ host: at[0], port: +at[1] || 9990 });
    s.setKeepAlive(true, 10000);
    s.on('connect', () => { st.up = true; buf = ''; asked = []; onChange(); });
    s.on('data', d => {
      buf += d.toString('utf8').replace(/\r/g, '');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const lines = buf.slice(0, i).split('\n').filter(Boolean);
        buf = buf.slice(i + 2);
        if (lines.length) block(lines);
      }
    });
    s.on('error', () => {});
    s.on('close', () => { st.up = false; if (closed) return; onChange(); setTimeout(connect, 3000); });
  }
  connect();
  return st;
}

// What stands in for the main router or the main switcher when the venue has none. It has the same shape as a real
// one with nothing in it, connects to nothing, and refuses anything that would be sent.
function absentHub() {
  const st = { model: null, name: null, inL: [], outL: [], route: [], lock: [], own: [], take: [], present: null, up: false };
  const none = () => Promise.reject(new Error('There is no such device in the app.'));
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => {} });
  Object.defineProperty(st, 'setRoute', { enumerable: false, value: none });
  Object.defineProperty(st, 'setLabels', { enumerable: false, value: none });
  return st;
}

// HyperDeck recorders, over the HyperDeck Ethernet Protocol (TCP 9993).
// Unlike a router, a HyperDeck says nothing unless asked. This sends status questions and a request to be told
// about changes. It never sends record, play, stop or any other command that changes the recorder.
//
// It asks to be told about transport changes only: record, play, stop, a different clip or format. Those arrive the
// moment they happen and not otherwise. It does not ask to be told about slot changes, because while recording a
// HyperDeck sends one of those every second as the time left counts down (seen on HyperDeck Studio 4K Pro, software
// 9.0.2). Time and space left are asked for every DECK_ASK_MS instead, and the screens are only told when the time
// left moves into a different minute. That is right for an overview. A page for running the recorders would want the
// slot updates back, for that page only.
const DECK_ASK_MS = +process.env.VENUE_DECK_ASK_MS || 20000, DECK_RETRY_MS = +process.env.VENUE_DECK_RETRY_MS || 3000;
function deck(ip, onChange) {
  // card: what the recorder says about the card in use: empty, mounting, error or mounted. blocked: it cannot be
  // recorded to. refLocked: whether the recorder is locked to reference. refusing: it turned this app away because too
  // many things are connected to it already ("120 connection failed").
  const st = { model: null, name: null, status: null, clip: null, format: null, inFormat: null, slot: null, remainSec: null, remainBytes: null, totalBytes: null,
    card: null, blocked: null, refLocked: null, refusing: false, up: false };
  let buf = '', closed = false, sock = null, heard = 0;
  // Every question here gets an answer, so a recorder that has said nothing for more than two rounds of questions
  // is a connection that died without closing. It is dropped and made again.
  const poll = setInterval(() => {
    if (!sock || !st.up) return;
    if (Date.now() - heard > DECK_ASK_MS * 2.5) { log('Recorder connection to ' + ip + ' went silent; connecting again.'); sock.destroy(); return; }
    sock.write('slot info\r\ntransport info\r\n');
  }, DECK_ASK_MS);
  // What the screens show. Time left counts in whole minutes here, so a second ticking by is not a change.
  const shown = () => JSON.stringify([st.model, st.name, st.status, st.clip, st.format, st.inFormat, st.slot, st.up, st.totalBytes, st.card, st.blocked, st.refLocked, st.refusing, st.remainSec === null ? null : Math.floor(st.remainSec / 60)]);
  let last = '';
  const tell = () => { const now = shown(); if (now !== last) { last = now; onChange(); } };
  // The one command here that changes a recorder. It is only ever sent when an Engineer asks for it on the Devices
  // page and confirms; see "deck-reboot" in deviceChange, which is where recording is checked.
  Object.defineProperty(st, 'reboot', { enumerable: false, value: () => {
    if (!sock || !st.up) throw new Error('The recorder is not answering, so it cannot be restarted from here.');
    sock.write('reboot\r\n');
  } });
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; clearInterval(poll); if (sock) sock.destroy(); } });
  function block(lines) {
    while (lines.length && !/:$/.test(lines[0])) lines.shift();   // one-line replies such as "200 ok"
    const m = /^(\d{3}) /.exec(lines[0] || '');
    if (!m) return;
    const kv = {};
    lines.slice(1).forEach(l => { const i = l.indexOf(': '); if (i > 0) kv[l.slice(0, i)] = l.slice(i + 2).trim(); });
    if (m[1] === '204' || m[1] === '500') { if (kv.model) st.model = kv.model; if (kv.name) st.name = kv.name; }
    else if (m[1] === '208' || m[1] === '508') {
      if (kv.status) st.status = kv.status;
      if ('clip id' in kv) st.clip = kv['clip id'];
      if (kv['video format']) st.format = kv['video format'];
      if (kv['input video format']) st.inFormat = kv['input video format'];
      if (kv['slot name']) st.slot = kv['slot name'];
      if (kv['reference locked']) st.refLocked = kv['reference locked'] === 'true';
    } else if (m[1] === '202' || m[1] === '502') {
      if (kv['recording time']) st.remainSec = +kv['recording time'];
      if (kv['remaining size']) st.remainBytes = +kv['remaining size'];
      if (kv['total size']) st.totalBytes = +kv['total size'];
      if (kv.status) st.card = kv.status;
      if (kv.blocked) st.blocked = kv.blocked === 'true';
    } else return;
    tell();
  }
  function connect() {
    if (closed) return;
    // An address may carry its own port
    const at = /^(.*):(\d+)$/.exec(ip);
    const s = sock = net.connect({ host: at ? at[1] : ip, port: at ? +at[2] : 9993 });
    s.setKeepAlive(true, 10000);
    // A recorder greets every connection it takes, so it counts as connected once it has said something, and not
    // before: one that is full says "120 connection failed" and hangs up.
    let refused = false;
    s.on('connect', () => { buf = ''; heard = Date.now(); s.write('notify: transport: true\r\ndevice info\r\ntransport info\r\nslot info\r\n'); });
    s.on('data', d => {
      const text = d.toString('utf8').replace(/\r/g, '');
      heard = Date.now();
      if (refused || /^120 /m.test(text)) { refused = true; return; }
      if (!st.up) { st.up = true; st.refusing = false; tell(); }
      buf += text;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const lines = buf.slice(0, i).split('\n').filter(Boolean);
        buf = buf.slice(i + 2);
        if (lines.length) block(lines);
      }
    });
    s.on('error', () => {});
    s.on('close', () => { st.up = false; if (closed) return; st.refusing = refused; tell(); setTimeout(connect, DECK_RETRY_MS); });
  }
  connect();
  return st;
}

// Teranex converters, over the Teranex Ethernet Protocol (TCP 9800). Listen only: a Teranex sends its whole state
// on connect and each change after that, so nothing is ever sent to it.
function teranex(ip, onChange) {
  const st = { model: null, name: null, src: null, inMode: null, signal: null, outMode: null, pattern: null, locked: null, up: false };
  let buf = '', closed = false, sock = null;
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; if (sock) sock.destroy(); } });
  function block(lines) {
    const head = lines[0].replace(/:$/, ''), kv = {};
    lines.slice(1).forEach(l => { const i = l.indexOf(': '); if (i > 0) kv[l.slice(0, i)] = l.slice(i + 2).trim(); });
    const nm = kv['Friendly name'] || kv.Label;
    if (nm) st.name = nm;
    if (head === 'TERANEX DEVICE') { if (kv['Model name']) st.model = kv['Model name']; }
    else if (head === 'VIDEO INPUT') {
      if (kv['Video source']) st.src = kv['Video source'];
      if (kv['Video mode']) st.inMode = kv['Video mode'];
      if ('Signal present' in kv) st.signal = kv['Signal present'] === 'true';
    } else if (head === 'VIDEO OUTPUT') { if (kv['Video mode']) st.outMode = kv['Video mode']; }
    else if (head === 'TEST PATTERN') { if ('Output' in kv) st.pattern = kv.Output === 'None' ? null : kv.Output; }
    else if (head === 'GENLOCK') { if ('Signal locked' in kv) st.locked = kv['Signal locked'] === 'true'; }
    else if (!nm) return;
    onChange();
  }
  function connect() {
    if (closed) return;
    const s = sock = net.connect({ host: ip, port: 9800 });
    s.setKeepAlive(true, 10000);
    s.on('connect', () => { st.up = true; buf = ''; onChange(); });
    s.on('data', d => {
      buf += d.toString('utf8').replace(/\r/g, '');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const lines = buf.slice(0, i).split('\n').filter(Boolean);
        buf = buf.slice(i + 2);
        if (lines.length) block(lines);
      }
    });
    s.on('error', () => {});
    s.on('close', () => { st.up = false; if (closed) return; onChange(); setTimeout(connect, 3000); });
  }
  connect();
  return st;
}

// SmartView monitors, over the SmartView Ethernet Protocol (TCP 9992). Listen only: a SmartView sends its state on
// connect and each change after that, so nothing is ever sent to it.
const SMARTVIEW_HOLD_MS = +process.env.VENUE_SMARTVIEW_HOLD_MS || 1000, SMARTVIEW_RETRY_MS = +process.env.VENUE_SMARTVIEW_RETRY_MS || 3000;
function smartview(ip, onChange) {
  // refusing: the unit took the connection and hung up at once without sending anything. It is on the network and
  // running, and will not talk to this app; another connection to it is the usual reason.
  const st = { model: null, name: null, input: null, brightness: null, border: null, lut: null, scopes: [], up: false, refusing: false };
  let buf = '', closed = false, sock = null;
  const set = (up, refusing) => { if (st.up === up && st.refusing === refusing) return; st.up = up; st.refusing = refusing; onChange(); };
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; if (sock) sock.destroy(); } });
  function block(lines) {
    const head = lines[0].replace(/:$/, ''), kv = {};
    lines.slice(1).forEach(l => { const i = l.indexOf(': '); if (i > 0) kv[l.slice(0, i)] = l.slice(i + 2).trim(); });
    if (head === 'SMARTVIEW DEVICE') { if (kv.Model) st.model = kv.Model; if (kv.Name) st.name = kv.Name; }
    else if (head === 'MONITOR A') {
      if (kv.MonitorInput) st.input = kv.MonitorInput;
      if ('Brightness' in kv) st.brightness = +kv.Brightness;
      if ('Border' in kv) st.border = /^none$/i.test(kv.Border) ? null : kv.Border;
      if ('Lut' in kv) st.lut = /^none$/i.test(kv.Lut) ? null : kv.Lut;
    } else if (head !== 'MONITOR B') return;
    // A SmartScope says what each of its screens is showing: a scope, audio meters or the picture. scopes[0] is
    // screen A and scopes[1] is screen B; a unit that does not say stays an empty list.
    const scr = head === 'MONITOR A' ? 0 : head === 'MONITOR B' ? 1 : -1;
    if (scr >= 0 && (kv.ScopeMode || 'AudioChannel' in kv)) {
      const was = st.scopes[scr] || { mode: null, audio: null };
      st.scopes[scr] = { mode: kv.ScopeMode || was.mode, audio: 'AudioChannel' in kv && /^\d+$/.test(kv.AudioChannel) ? +kv.AudioChannel : was.audio };
      if (scr === 1 && !st.scopes[0]) st.scopes[0] = null;
    }
    onChange();
  }
  function connect() {
    if (closed) return;
    // An address may carry its own port, which the tests use to reach their pretend monitors
    const at = String(ip).split(':');
    const s = sock = net.connect({ host: at[0], port: +at[1] || 9992 });
    // A connection counts once the unit has sent something or has kept it open for a moment. One that is taken and
    // dropped straight away is a refusal, and is not shown as connected in between tries.
    let took = false, kept = false, hold = null;
    const good = () => { kept = true; clearTimeout(hold); set(true, false); };
    s.setKeepAlive(true, 10000);
    s.on('connect', () => { took = true; buf = ''; hold = setTimeout(good, SMARTVIEW_HOLD_MS); });
    s.on('data', d => {
      good();
      buf += d.toString('utf8').replace(/\r/g, '');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const lines = buf.slice(0, i).split('\n').filter(Boolean);
        buf = buf.slice(i + 2);
        if (lines.length) block(lines);
      }
    });
    s.on('error', () => {});
    s.on('close', () => { clearTimeout(hold); if (closed) { st.up = false; return; } set(false, took && !kept); setTimeout(connect, SMARTVIEW_RETRY_MS); });
  }
  connect();
  return st;
}

let mix = null, mixUp = false;
function readMix(s) {
  const name = id => (s.inputs[id] ? s.inputs[id].longName : 'Source ' + id);
  const src = id => ({ id, name: name(id) });
  return {
    me: s.video.mixEffects.filter(Boolean).map(m => ({
      pgm: src(m.programInput), pvw: src(m.previewInput),
      keys: Object.values(m.upstreamKeyers || {}).filter(Boolean).map(k => ({ n: k.upstreamKeyerId + 1, onAir: !!k.onAir, fill: src(k.fillSource) })),
    })),
    dsk: Object.values(s.video.downstreamKeyers || {}).filter(Boolean).map((k, i) => ({ n: i + 1, onAir: !!k.onAir, fill: k.sources ? src(k.sources.fillSource) : null })),
  };
}

// Streaming and recording state of an ATEM that has those features, such as an ATEM Mini Pro.
// The stream address and stream key are deliberately never read out of the switcher's state.
function readLive(s) {
  const SS = { 1: 'idle', 2: 'connecting', 4: 'streaming', 32: 'stopping' }, RS = { 0: 'idle', 1: 'recording', 128: 'stopping' };
  const st = s.streaming, rc = s.recording;
  return {
    stream: st && st.status ? { state: SS[st.status.state] || 'unknown', error: !!st.status.error, service: st.service ? st.service.serviceName || null : null, bitrate: st.stats ? Math.round((st.stats.encodingBitrate || 0) / 100000) / 10 : 0 } : null,
    rec: rc && rc.status ? { state: RS[rc.status.state] || 'unknown', error: !!rc.status.error, disk: !!(rc.disks && Object.keys(rc.disks).length) } : null,
  };
}

// venue.json says where each device is, which rooms have their own switcher, and how rooms are cabled to the core.
const VENUE_FILE = dataFile('venue.json');
let venue = { places: {}, core: {}, rooms: [], decks: [], convs: [], mons: [], ndis: [], encs: [], disps: [], links: [], roomLinks: [] };
// setUp: the file says which main router and switcher there are, even if that is "none". Without that the app has
// never been set up, and first-time setup is shown.
let setUp = false;
let venueText = null;
try { venueText = fs.readFileSync(VENUE_FILE, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { console.log('No venue.json found, so no rooms are shown.'); }
// A file that is there but cannot be read is not a new install: carrying on would save an empty setup over it.
if (venueText !== null) {
  try { const v = JSON.parse(venueText); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not a setup'); setUp = !!(v.core && typeof v.core === 'object'); venue = { ...venue, ...v }; }
  catch (e) { damagedSetup(); return; }
}
function damagedSetup() {
  const msg = 'venue.json in ' + DATA + ' cannot be read, so Venue Router has not started and has left the file alone. Correct the file, or copy venue.json back from a backup folder beside it, and start Venue Router again.';
  log(msg);
  http.createServer((req, res) => { res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(msg); }).listen(PORT, HOST);
}
// roomLinks: one room switcher cabled into another, as { from, out, to, input }: output "out" of switcher "from" goes
// to input "input" of switcher "to". Both counted as the switcher reports them, from 0.
// cables: every cable that has no older place of its own in this file, as { from: { dev, out }, to: { dev, in } }.
// device-kinds.js reads the older records (ties, links, roomLinks, feed, feeds, returns, a screen's from) as the same shape.
venue.cables = Kinds.clean(venue.cables);
venue.roomLinks = (Array.isArray(venue.roomLinks) ? venue.roomLinks : []).filter(l => l && typeof l.from === 'string' && typeof l.to === 'string' && l.from !== l.to && Number.isInteger(l.out) && l.out >= 0 && Number.isInteger(l.input) && l.input >= 0);
// Each of the two is an address, or null when the venue has none. Once a setup is saved it is the only word on this,
// including one that deliberately has no router or switcher. Addresses typed on the command line are used only when
// nothing is saved yet: otherwise a start with typed addresses would undo a removal on the Devices page, or a reset.
const core = setUp ? { router: (venue.core || {}).router || null, switcher: (venue.core || {}).switcher || null } : { router: args[0] || null, switcher: args[1] || null };
if (setUp && args.length) console.log('A setup is already saved, so the addresses typed on the command line were not used. Change the main router or switcher on the Devices page.');
// Nothing saved yet: show the first-time setup page instead of the app. Once it has saved what the Engineer chose it
// starts the app again in a fresh process and this one only waits for it.
if (!setUp && !args.length) { firstTimeSetup(); return; }
let listsReady = false;
function saveVenue() {
  // A cable to a device that has since left the app goes with it
  if (listsReady) { const ids = new Set(Kinds.devices(shape()).map(v => v.id)); venue.cables = venue.cables.filter(c => ids.has(c.from.dev) && ids.has(c.to.dev)); }
  writeFile(VENUE_FILE, JSON.stringify({ ...venue, core }, null, 2) + '\n');
}
// Addresses given on the command line are remembered, so later starts (and the install scripts) need none.
if (!setUp && args.length) saveVenue();
// Reads a SmartView monitor's greeting on its own port. Sends nothing.
function probeMon(ip, ms) {
  return new Promise(resolve => {
    let text = '', done = false;
    const s = net.connect({ host: ip, port: 9992 });
    const finish = () => {
      if (done) return; done = true; s.destroy();
      const m = text.match(/^Model: (.*)$/m), n = text.match(/^Name: (.*)$/m);
      resolve({ ip, model: /SMARTVIEW DEVICE/.test(text) && m ? m[1].trim() : null, name: n ? n[1].trim() : null });
    };
    s.setTimeout(ms, finish);
    s.on('data', d => { text += d.toString('utf8'); if (/Name: .*\r?\n/.test(text)) finish(); });
    s.on('error', finish); s.on('close', finish);
  });
}
// Reads a HyperDeck's greeting on its own port. Sends nothing.
function probeDeck(ip, ms) {
  return new Promise(resolve => {
    let text = '', done = false;
    const s = net.connect({ host: ip, port: 9993 });
    const finish = () => { if (done) return; done = true; s.destroy(); const m = text.match(/^model: (.*)$/m); resolve({ ip, model: m ? m[1].trim() : null }); };
    s.setTimeout(ms, finish);
    s.on('data', d => { text += d.toString('utf8'); if (/model: .*\r?\n/.test(text)) finish(); });
    s.on('error', finish); s.on('close', finish);
  });
}
const isDeck = d => !!d.model && /hyperdeck/i.test(d.model);
// Reads a Teranex converter's greeting on its own port. Sends nothing.
function probeConv(ip, ms) {
  return new Promise(resolve => {
    let text = '', done = false;
    const s = net.connect({ host: ip, port: 9800 });
    const finish = () => { if (done) return; done = true; s.destroy(); const m = text.match(/^Model name: (.*)$/m); resolve({ ip, model: /TERANEX DEVICE/.test(text) && m ? m[1].trim() : null }); };
    s.setTimeout(ms, finish);
    s.on('data', d => { text += d.toString('utf8'); if (/Model name: .*\r?\n/.test(text)) finish(); });
    s.on('error', finish); s.on('close', finish);
  });
}

// Blackmagic Streaming Encoder HD and 4K, over the Streaming Encoder Control REST API (http, port 80).
//
// Two questions are asked, and nothing is ever sent that changes the encoder: what the product is, and the state of
// the stream (idle, connecting, streaming, interrupted, with its bitrate, format and how long it has run).
// The API can also hand out the stream key and the sign-in for the streaming service, from
// /livestreams/0/activePlatform and the platform lists. Those are never asked for. As a second guard, only the named
// fields below are copied out of an answer, so nothing else a device sends can reach a browser or a file.
const ENC_ASK_MS = +process.env.VENUE_ENC_ASK_MS || 5000;
const ENC_STATES = ['Idle', 'Connecting', 'Streaming', 'Flushing', 'Interrupted'];
function encAsk(ip, path, ms) {
  return new Promise(resolve => {
    const at = String(ip).split(':');
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const req = http.get({ host: at[0], port: +at[1] || 80, path: '/control/api/v1' + path, timeout: ms, headers: { Accept: 'application/json' } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', d => { text += d; if (text.length > 20000) req.destroy(); });
      res.on('end', () => { let body = null; try { body = JSON.parse(text); } catch (e) {} finish({ code: res.statusCode, body: body && typeof body === 'object' ? body : null }); });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish({ code: 0, body: null }));
    req.on('close', () => finish({ code: 0, body: null }));
  });
}
const encText = v => (typeof v === 'string' ? v.slice(0, 60) : null);
async function probeEnc(ip, ms) {
  const p = await encAsk(ip, '/system/product', ms);
  const model = p.code === 200 && p.body ? encText(p.body.productName) : null;
  return { ip, model, name: p.code === 200 && p.body ? encText(p.body.deviceName) : null, isEnc: /streaming encoder/i.test(model || '') };
}
function streamEncoder(ip, onChange) {
  const st = { model: null, name: null, status: null, bitrate: null, format: null, duration: null, up: false };
  let closed = false, timer = null, last = '';
  // Bitrate moves all the time and duration every second. The screens are told when the state changes, when the
  // bitrate moves by half a megabit, and once a minute for the duration.
  const shown = () => JSON.stringify([st.model, st.name, st.status, st.format, st.up, st.bitrate === null ? null : Math.round(st.bitrate / 500000), st.duration === null ? null : Math.floor(st.duration / 60)]);
  const tell = () => { const now = shown(); if (now !== last) { last = now; onChange(); } };
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; clearTimeout(timer); } });
  async function ask() {
    if (closed) return;
    if (!st.model) { const p = await probeEnc(ip, 3000); if (p.model) { st.model = p.model; st.name = p.name; } }
    const r = await encAsk(ip, '/livestreams/0', 3000);
    if (closed) return;
    if (r.code === 200 && r.body) {
      st.up = true;
      st.status = ENC_STATES.includes(r.body.status) ? r.body.status : null;
      st.bitrate = Number.isFinite(r.body.bitrate) ? r.body.bitrate : null;
      st.format = encText(r.body.effectiveVideoFormat);
      st.duration = Number.isFinite(r.body.duration) ? r.body.duration : null;
    } else if (r.code === 204) { st.up = true; st.status = 'Idle'; st.bitrate = null; st.duration = null; }
    else st.up = false;
    tell();
    timer = setTimeout(ask, ENC_ASK_MS);
  }
  ask();
  return st;
}

// A Samsung commercial display, over the description it gives to anything on its network at port 8001. One plain
// read, no sign-in: the name it was given, its model, and whether it is on or in standby. Nothing is ever sent to
//
// While a display is on, it is also asked three questions on its control port (Samsung's MDC, TCP 1515): which
// input it is on, its software version and its serial number. A display in standby refuses those, so it is not
// asked. The questions are the fixed list below and nothing else: each is a command code with no data, which is how
// MDC words "tell me". A command that changes anything carries data, and nothing here can build one.
const DISP_ASK_MS = +process.env.VENUE_DISP_ASK_MS || 15000;
const DISP_MDC_MS = +process.env.VENUE_DISP_MDC_MS || 60000;
const DISP_MDC_PORT = +process.env.VENUE_DISP_MDC_PORT || 1515;
const MDC_INPUT = 0x14, MDC_SOFTWARE = 0x0E, MDC_SERIAL = 0x0B;
const MDC_QUESTIONS = Object.freeze([MDC_INPUT, MDC_SOFTWARE, MDC_SERIAL]);
const MDC_INPUTS = { 0x14: 'PC', 0x18: 'DVI', 0x20: 'MagicInfo', 0x21: 'HDMI 1', 0x22: 'HDMI 1', 0x23: 'HDMI 2', 0x24: 'HDMI 2', 0x25: 'DisplayPort', 0x26: 'DisplayPort 2', 0x31: 'HDMI 3', 0x32: 'HDMI 3', 0x33: 'HDMI 4', 0x34: 'HDMI 4', 0x55: 'HDBaseT', 0x60: 'MagicInfo', 0x61: 'Screen mirroring', 0x62: 'Internal or USB', 0x63: 'URL launcher', 0x65: 'Web browser' };
// The one packet this app ever sends to a display: header, question, display id 0, no data, checksum
const mdcQuestion = code => { if (!MDC_QUESTIONS.includes(code)) throw new Error('Not a question this app asks a display.'); return Buffer.from([0xAA, code, 0x00, 0x00, code & 0xFF]); };
const mdcText = b => b.toString('latin1').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 40);
// Asks each question in turn on one connection and gives back what was answered, by question code
function mdcAsk(ip, ms) {
  return new Promise(resolve => {
    const got = {};
    let buf = Buffer.alloc(0), i = -1, wait = null, done = false;
    const sock = net.connect({ host: String(ip).split(':')[0], port: DISP_MDC_PORT });
    const finish = () => { if (done) return; done = true; clearTimeout(wait); clearTimeout(all); sock.destroy(); resolve(got); };
    const all = setTimeout(finish, ms);
    const next = () => { clearTimeout(wait); if (++i >= MDC_QUESTIONS.length) return finish(); sock.write(mdcQuestion(MDC_QUESTIONS[i])); wait = setTimeout(next, 2500); };
    sock.on('connect', next);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]).slice(-600);
      for (;;) {
        const at = buf.indexOf(0xAA);
        if (at < 0) { buf = Buffer.alloc(0); return; }
        if (buf.length < at + 4) return;
        const size = buf[at + 3] + 5;
        if (buf.length < at + size) return;
        const p = buf.slice(at, at + size);
        buf = buf.slice(at + size);
        // An answer is AA FF id length, then 'A' or 'N', the question it answers, and the data
        if (p[1] !== 0xFF || p.length < 7) continue;
        if (p[4] === 0x41) got[p[5]] = p.slice(6, p.length - 1);
        if (i >= 0 && p[5] === MDC_QUESTIONS[i]) next();
      }
    });
    sock.on('error', finish);
    sock.on('close', finish);
  });
}
function dispAsk(ip, ms) {
  return new Promise(resolve => {
    const at = String(ip).split(':');
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const req = http.get({ host: at[0], port: +at[1] || 8001, path: '/api/v2/', timeout: ms, headers: { Accept: 'application/json' } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', d => { text += d; if (text.length > 20000) req.destroy(); });
      res.on('end', () => { let body = null; try { body = JSON.parse(text); } catch (e) {} finish(res.statusCode === 200 && body && typeof body === 'object' ? body : null); });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish(null));
    req.on('close', () => finish(null));
  });
}
// Only these are copied out of what a display says
function dispRead(body) {
  const d = body && body.device && typeof body.device === 'object' ? body.device : null;
  if (!d || !/samsung/i.test(String(d.type || '') + ' ' + String(d.name || ''))) return null;
  const power = String(d.PowerState || '').toLowerCase();
  // A display that was never named reports its family, such as "Samsung QBC Series", which says nothing
  const name = encText(d.name);
  return { model: encText(d.modelName) || encText(d.model), unit: name && !/^samsung\b.*\bseries$/i.test(name.trim()) ? name.trim() : '', power: power === 'on' || power === 'standby' ? power : null };
}
async function probeDisp(ip, ms) { const r = dispRead(await dispAsk(ip, ms)); return { ip, model: r && (r.model || 'Samsung display'), name: r ? r.unit : null, isDisp: !!r }; }
// What kind of screen it is. Only a Samsung display is asked anything; the rest are recorded so a path has an end.
const SCREEN_KINDS = ['display', 'tv', 'led', 'projector', 'monitor', 'other'];
// A screen with no network connection: nothing is asked, so nothing is known of its state
function unwatched() {
  const st = { model: null, unit: '', power: null, up: null, input: null, sw: '', swAt: '', serial: '' };
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => {} });
  return st;
}
function display(ip, onChange, kept, keep) {
  // The software version is only readable while the display is on, so the last one read is kept, with when
  const st = { model: null, unit: '', power: null, up: false, input: null, sw: (kept && kept.sw) || '', swAt: (kept && kept.swAt) || '', serial: '' };
  let closed = false, timer = null, last = '', mdcAt = 0;
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; clearTimeout(timer); } });
  async function ask() {
    if (closed) return;
    const r = dispRead(await dispAsk(ip, 4000));
    if (closed) return;
    if (r) { st.up = true; st.model = r.model || st.model; st.unit = r.unit; st.power = r.power; }
    else { st.up = false; st.power = null; }
    if (st.power !== 'on') st.input = null;
    else if (Date.now() - mdcAt >= DISP_MDC_MS) {
      mdcAt = Date.now();
      const a = await mdcAsk(ip, 9000);
      if (closed) return;
      const inp = a[MDC_INPUT], sw = a[MDC_SOFTWARE] ? mdcText(a[MDC_SOFTWARE]) : '', ser = a[MDC_SERIAL] ? mdcText(a[MDC_SERIAL]) : '';
      st.input = inp && inp.length ? (MDC_INPUTS[inp[0]] || 'input ' + inp[0].toString(16)) : null;
      if (ser) st.serial = ser;
      if (sw) { const fresh = sw !== st.sw || !st.swAt; st.sw = sw; if (fresh) { st.swAt = new Date().toISOString(); if (keep) keep(); } }
    }
    const now = JSON.stringify(st);
    if (now !== last) { last = now; onChange(); }
    timer = setTimeout(ask, DISP_ASK_MS);
  }
  ask();
  return st;
}

// Magewell Pro Convert (an NDI encoder or decoder), over its own web interface. Whether a unit is there and what
// picture it reports need no sign-in. Its model, its NDI name and, for a decoder, the source it is showing do.
//
// With a sign-in saved, the app signs in and asks for "get-summary-info" and, on a decoder, "get-channel" and
// "list-channels", and nothing else.
// It never sends a request that changes a unit: no source is selected, no setting is written.
//
// The sign-in is kept in magewell-auth.json as the user name and the MD5 of the password, which is the form the unit
// itself asks for. It is never put in the feed, never sent to a browser and never written to the log.
const MW_FILE = dataFile('magewell-auth.json');
const MW_POLL_MS = +process.env.VENUE_MW_POLL_MS || 10000;
let mwAuth = null, mwGen = 0;
try { const m = JSON.parse(fs.readFileSync(MW_FILE, 'utf8')); if (m && typeof m.user === 'string' && m.user && /^[0-9a-f]{32}$/.test(m.hash)) mwAuth = { user: m.user, hash: m.hash }; } catch (e) {}
function mwGet(ip, pathName, ms, raw, sid) {
  return new Promise(resolve => {
    // An address may carry its own port
    const at = /^(.*):(\d+)$/.exec(ip);
    const q = http.get({ host: at ? at[1] : ip, port: at ? +at[2] : 80, path: pathName, timeout: ms, headers: sid ? { Cookie: 'sid=' + sid } : {} }, res => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', d => { if (b.length < 20000) b += d; });
      res.on('end', () => {
        if (raw === 'login') { let j = null; try { j = JSON.parse(b); } catch (e) {} const c = /(?:^|[;,\s])sid=([\w-]{8,128})/.exec([].concat(res.headers['set-cookie'] || []).join(',')); return resolve(j ? { status: j.status, sid: c ? c[1] : null } : null); }
        if (raw) return resolve({ server: String(res.headers.server || ''), body: b }); try { resolve(JSON.parse(b)); } catch (e) { resolve(null); } });
    });
    q.on('error', () => resolve(null)); q.on('timeout', () => { q.destroy(); resolve(null); });
  });
}
// Is there a Magewell at this address? Asks its "ping", then reads its front page to be sure of the make.
async function probeNdi(ip, ms) {
  const ping = await mwGet(ip, '/mwapi?method=ping', ms);
  if (!ping || ping.status !== 0) return { ip, model: null };
  const page = await mwGet(ip, '/', ms, true);
  const yes = page && (/magewell/i.test(page.server) || /pro convert|magewell/i.test(page.body));
  return { ip, model: yes ? 'Magewell Pro Convert' : null };
}
// Watches one unit: asks every ten seconds whether it is there and what picture it reports.
function magewell(ip, onChange) {
  // signIn is "off" (none saved), "ok", "failed" (the unit refused the name or password) or "error" (no usable answer)
  // unit is the name the unit has been given; presetUrl is where a decoder's selected preset points, with any sign-in
  // and anything after a "?" taken off before it is kept
  const blank = () => ({ signIn: 'off', kind: null, model: 'Magewell Pro Convert', unit: '', fw: '', ndiName: '', source: '', sourceNdi: null, presetUrl: '' });
  const tidyUrl = u => text(String(u || '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^\/@\s]*@/i, '$1').split('?')[0]);
  const st = { ...blank(), signal: null, up: false };
  let closed = false, timer = null, last = '', misses = 0, busy = false;
  let sid = null, gen = -1, refusedGen = -1;
  const text = v => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
  // What a signed-in unit says about itself. Only ever asks; see the note above mwGet.
  async function details() {
    if (!mwAuth) { sid = null; return blank(); }
    // A refused sign-in is not tried again until the saved sign-in changes, so a wrong password cannot lock a unit out
    if (refusedGen === mwGen) return { ...blank(), signIn: 'failed' };
    if (gen !== mwGen) { sid = null; gen = mwGen; }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!sid) {
        const l = await mwGet(ip, '/mwapi?method=login&id=' + encodeURIComponent(mwAuth.user) + '&pass=' + mwAuth.hash, 4000, 'login');
        if (l && l.status === 36) { refusedGen = mwGen; return { ...blank(), signIn: 'failed' }; }
        if (!l || l.status !== 0 || !l.sid) return { ...blank(), signIn: 'error' };
        sid = l.sid;
      }
      const sum = await mwGet(ip, '/mwapi?method=get-summary-info', 4000, false, sid);
      if (sum && sum.status === 37) { sid = null; continue; }   // the session ran out: sign in once more
      if (!sum || sum.status !== 0) return { ...blank(), signIn: 'error' };
      const dev = sum.device || {}, ndi = sum.ndi || {};
      // An encoder reports the state of its input; a decoder has none
      // "name" is the name the unit was given. One that was never named reports the family name, which says nothing.
      const given = text(dev.name);
      const out = { signIn: 'ok', kind: 'input-state' in dev ? 'encoder' : 'decoder', model: dev.model ? 'Pro Convert ' + text(dev.model) : 'Magewell Pro Convert', unit: /^pro convert$/i.test(given) ? '' : given, fw: text(dev['fw-version']), ndiName: text(ndi.name), source: '', sourceNdi: null, presetUrl: '' };
      let raw = '';
      if (out.kind === 'decoder') {
        const ch = await mwGet(ip, '/mwapi?method=get-channel', 4000, false, sid);
        if (ch && ch.status === 0) {
          out.source = text(ch.name); out.sourceNdi = ch['ndi-name'] === true ? true : ch['ndi-name'] === false ? false : null;
          // A source picked from the unit's own list of presets is known by the preset's name; where it points is in that list
          if (out.source && out.sourceNdi !== true) {
            const list = await mwGet(ip, '/mwapi?method=list-channels', 4000, false, sid);
            const hit = list && list.status === 0 && Array.isArray(list.channels) ? list.channels.find(c => c && c.name === ch.name) : null;
            if (hit && typeof hit.url === 'string') { raw = hit.url.slice(0, 400); out.presetUrl = tidyUrl(hit.url); }
            else if (out.source === st.source) { raw = st.rawUrl; out.presetUrl = st.presetUrl; }
          }
        } else { out.source = st.source; out.sourceNdi = st.sourceNdi; out.presetUrl = st.presetUrl; raw = st.rawUrl; }
      }
      st.rawUrl = raw;
      return out;
    }
    return { ...blank(), signIn: 'error' };
  }
  // The preset's address as the unit gave it, used only here to find which encoder it points at. Never sent anywhere.
  Object.defineProperty(st, 'rawUrl', { enumerable: false, writable: true, value: '' });
  Object.defineProperty(st, 'stop', { enumerable: false, value: () => { closed = true; clearTimeout(timer); } });
  // Asks again now, for when the saved sign-in has just changed
  Object.defineProperty(st, 'kick', { enumerable: false, value: () => { if (closed || busy) return; clearTimeout(timer); poll(); } });
  async function poll() {
    if (closed) return;
    busy = true;
    const ping = await mwGet(ip, '/mwapi?method=ping', 4000);
    const ok = !!ping && ping.status === 0;
    misses = ok ? 0 : misses + 1;
    let signal = st.signal;
    if (ok) {
      const s = await mwGet(ip, '/mwapi?method=get-signal-info', 4000), v = s && s['video-info'];
      signal = v && +v.width ? { w: +v.width, h: +v.height, scan: v.scan === 'interlaced' ? 'i' : 'p', rate: +v['field-rate'] || 0 } : null;
    }
    if (closed) return;
    // One missed answer is not treated as the unit going away
    const more = ok ? await details() : null;
    busy = false;
    if (closed) return;
    st.up = ok || (st.up && misses < 2);
    st.signal = st.up ? signal : null;
    if (more) Object.assign(st, more); else if (!st.up || !mwAuth) Object.assign(st, blank(), mwAuth ? { signIn: st.signIn } : {});
    if (!more) st.rawUrl = '';
    const now = JSON.stringify([st.up, st.signal, st.signIn, st.kind, st.model, st.unit, st.fw, st.ndiName, st.source, st.sourceNdi, st.presetUrl, st.rawUrl]);
    if (now !== last) { last = now; onChange(); }
    timer = setTimeout(poll, MW_POLL_MS);
  }
  poll();
  return st;
}

// Finding devices. A probe connects to the Videohub port, reads the greeting and disconnects. It sends nothing.
// The tests reach their pretend devices on this computer, at 127.0.0.1 with a port. That is let through only when the
// tests ask for it; an address typed by a person is always one on their own network. (Read here and not kept in a
// constant, because first-time setup calls this before the rest of this file has run.)
function isPrivate(ip) {
  if (process.env.VENUE_TEST_LOOPBACK === '1' && /^127\.0\.0\.1:\d{1,5}$/.test(ip || '')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip || '');
  if (!m) return false;
  const a = m.slice(1).map(Number);
  if (a.some(x => x > 255)) return false;
  return a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168);
}
function probe(ip, ms) {
  return new Promise(resolve => {
    let text = '', done = false;
    // An address may carry its own port, as it may for hub()
    const at = String(ip).split(':');
    const s = net.connect({ host: at[0], port: +at[1] || 9990 });
    const finish = () => {
      if (done) return; done = true; s.destroy();
      const get = k => { const m = text.match(new RegExp('^' + k + ': (.*)$', 'm')); return m ? m[1].trim() : null; };
      resolve({ ip, answered: text.includes('PROTOCOL PREAMBLE'), present: get('Device present') === 'true', model: get('Model name'), name: get('Friendly name'), inputs: +get('Video inputs') || 0, outputs: +get('Video outputs') || 0 });
    };
    s.setTimeout(ms, finish);
    s.on('data', d => { text += d.toString('utf8'); if (text.includes('END PRELUDE:') || /Video outputs: \d+/.test(text)) finish(); });
    s.on('error', finish); s.on('close', finish);
  });
}
let scanning = false;

// First-time setup. Runs instead of the app until it has been answered once. It asks for the main router and the main
// switcher, and either or both can be left out: a venue may have neither. It can only be used from the computer the
// app runs on, and it only reads each device's greeting to check the address. It sends nothing.
function firstTimeSetup() {
  const local = req => { const a = req.socket.remoteAddress || ''; return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; };
  const page = body => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Venue Router setup</title>'
    + '<style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:0 auto;padding:2rem 1rem;line-height:1.5;color:#1a1d21;background:#f6f7f9}'
    + '@media(prefers-color-scheme:dark){body{color:#e8eaed;background:#16181c}input{background:#22252b;color:inherit;border-color:#444}}'
    + 'h1{font-size:1.3rem}label{display:block;font-weight:600;margin-top:1rem}input{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.5rem;margin-top:.25rem;border:1px solid #9aa0a6;border-radius:6px}'
    + 'small{display:block;opacity:.75}button{font:inherit;font-weight:600;padding:.55rem 1rem;margin:1.25rem .5rem 0 0;border-radius:6px;border:1px solid #2456c8;background:#2456c8;color:#fff;cursor:pointer}'
    + 'button.alt{background:transparent;color:inherit;border-color:#9aa0a6}#msg{margin-top:1rem;font-weight:600}</style></head><body>' + body + '</body></html>';
  const form = '<h1>Set up Venue Router</h1><p>Venue Router watches your video equipment and keeps a record of how it is cabled. If you have a main video router or a main switcher, enter its network address. Leave a box empty for one you do not have.</p>'
    + '<form id="f"><label for="r">Main video router<small>A Blackmagic Videohub. For example 10.0.0.12. Leave empty if you have none.</small><input id="r" inputmode="decimal" autocomplete="off"></label>'
    + '<label for="s">Main switcher<small>A Blackmagic ATEM. For example 10.0.0.11. Leave empty if you have none.</small><input id="s" inputmode="decimal" autocomplete="off"></label>'
    + '<button type="submit">Check and save</button><button type="button" class="alt" id="skip">Start without either</button><button type="button" class="alt" id="force" hidden>Save without checking</button></form>'
    + '<p><small>You can add, change or remove the router and the switcher later, on the Devices page.</small></p><p id="msg" role="status"></p>'
    + '<script>var $=function(i){return document.getElementById(i)};function send(force,skip){$("msg").textContent=skip?"Saving...":"Checking...";'
    + 'fetch("/setup",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({router:skip?"":$("r").value.trim(),switcher:skip?"":$("s").value.trim(),force:!!force,skip:!!skip})})'
    + '.then(function(x){return x.json()}).then(function(j){$("msg").textContent=j.message;$("force").hidden=!j.canForce;if(j.ok)setTimeout(function(){location.reload()},4000)})'
    + '.catch(function(){$("msg").textContent="Could not reach the app. Try again."})}'
    + '$("f").addEventListener("submit",function(e){e.preventDefault();send(false,false)});$("force").addEventListener("click",function(){send(true,false)});$("skip").addEventListener("click",function(){send(false,true)})</script>';
  const away = '<h1>Venue Router is not set up yet</h1><p>Open it on the computer it is installed on to finish setting it up. This page will work once that is done.</p>';
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  let saved = false;
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (req.method === 'POST' && url === '/setup') {
      if (!local(req)) return json(res, 403, { ok: false, message: 'Setup can only be done on the computer the app is installed on.' });
      if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') return json(res, 415, { ok: false, message: 'Bad request.' });
      if (saved) return json(res, 200, { ok: true, message: 'Saved. Starting Venue Router...' });
      let raw = '';
      req.on('data', d => { raw += d; if (raw.length > 2000) req.destroy(); });
      req.on('end', async () => {
        let b = {};
        try { b = JSON.parse(raw); } catch (e) {}
        // Either address may be left empty: that venue has no such device. skip says it has neither, or not yet.
        let r = b.skip ? '' : String(b.router || '').trim(), s = b.skip ? '' : String(b.switcher || '').trim();
        if (!b.skip && !r && !s) return json(res, 400, { ok: false, message: 'Enter an address, or choose "Start without either" if you have no main router or switcher.' });
        if ((r && !isPrivate(r)) || (s && !isPrivate(s))) return json(res, 400, { ok: false, message: 'Enter an address on your own network, such as 10.0.0.12 or 192.168.1.20.' });
        if (r && r === s) return json(res, 400, { ok: false, message: 'The router and the switcher need different addresses.' });
        let note = '';
        if (!b.force) {
          const [pr, ps] = await Promise.all([r ? probe(r, 2500) : null, s ? probe(s, 2500) : null]);
          const isAtem = p => /atem/i.test(p.model || '');
          if (pr && ps && pr.answered && ps.answered && isAtem(pr) && !isAtem(ps)) { [r, s] = [s, r]; note = ' The two were the other way round, so they were swapped: the router is ' + r + ' and the switcher is ' + s + '.'; }
          else {
            const dead = [pr && !pr.answered ? r : null, ps && !ps.answered ? s : null].filter(Boolean).join(' and ');
            if (dead) return json(res, 200, { ok: false, canForce: true, message: 'Nothing answered at ' + dead + '. Check the address and that the device is on. If it is only switched off for now, you can save without checking.' });
          }
        }
        if (saved) return json(res, 200, { ok: true, message: 'Saved. Starting Venue Router...' });
        try { fs.mkdirSync(DATA, { recursive: true }); writeFile(VENUE_FILE, JSON.stringify({ ...venue, core: { router: r || null, switcher: s || null } }, null, 2) + '\n'); }
        catch (e) { return json(res, 500, { ok: false, message: 'Could not save the setup in ' + DATA + ': ' + e.message }); }
        saved = true;
        log('First-time setup saved: ' + (r ? 'router ' + r : 'no main router') + ', ' + (s ? 'switcher ' + s : 'no main switcher') + '. Starting the app.');
        json(res, 200, { ok: true, message: 'Saved.' + note + ' Starting Venue Router...' });
        // The tests start the app again themselves
        if (process.env.VENUE_RESTART === 'exit') { setTimeout(() => process.exit(0), 200); return; }
        srv.close(() => {
          const child = require('child_process').spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' });
          child.on('exit', code => process.exit(code == null ? 1 : code));
          const stop = () => { child.kill(); };
          process.on('SIGTERM', stop); process.on('SIGINT', stop);
        });
        if (srv.closeAllConnections) setTimeout(() => srv.closeAllConnections(), 500);
      });
      return;
    }
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(page(local(req) ? form : away));
      return;
    }
    res.writeHead(404); res.end('Not set up yet');
  });
  srv.listen(PORT, HOST, () => {
    log('Venue Router is not set up yet. Open http://localhost:' + PORT + ' on this computer to set it up.');
  });
}
function knownIps() { return [core.router, core.switcher].filter(Boolean).concat(rooms.map(r => r.ip), decks.map(d => d.ip), convs.map(c => c.ip), mons.map(m => m.ip), ndis.map(n => n.ip), encs.map(e => e.ip), disps.filter(d => d.ip).map(d => d.ip)); }

// Floor plan: pin positions live in floor.json, the plan image in floor-image.bin. Both are local files only.
const FLOOR_FILE = dataFile('floor.json');
const FLOOR_IMG = dataFile('floor-image.bin');
const IMG_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
let floor = { pins: {}, imageType: null, v: 0 };
try { floor = { ...floor, ...JSON.parse(fs.readFileSync(FLOOR_FILE, 'utf8')) }; } catch (e) {}
function saveFloor() { writeFile(FLOOR_FILE, JSON.stringify(floor)); push(); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Spaces: the room names, their screens and presets, set up by an engineer and shared with every viewer.
const SPACES_FILE = dataFile('spaces.json');
let spaces = null;
try { spaces = JSON.parse(fs.readFileSync(SPACES_FILE, 'utf8')); } catch (e) {}
function cleanSpaces(raw) {
  if (!Array.isArray(raw) || raw.length > 120) throw new Error('bad list');
  const seen = new Set(), int = v => Number.isInteger(v) && v >= 0 && v < 1000;
  return raw.map(s => {
    if (!s || typeof s.id !== 'string' || !/^[\w-]{1,40}$/.test(s.id) || seen.has(s.id)) throw new Error('bad id');
    seen.add(s.id);
    const name = String(s.name || '').trim().slice(0, 60);
    if (!name) throw new Error('bad name');
    // A Space is a room, and what is in it comes from where each thing is recorded as being. All that is kept here about
    // its screens is the order to show them in; a page that still sends the list itself has it read as that order.
    const order = [...new Set((Array.isArray(s.order) ? s.order : Array.isArray(s.dests) ? s.dests : []).filter(int))].slice(0, 200);
    const modes = (Array.isArray(s.modes) ? s.modes : []).slice(0, 30).map(m => ({
      name: String(m.name || '').trim().slice(0, 60) || 'Preset',
      set: (Array.isArray(m.set) ? m.set : []).filter(e => Array.isArray(e) && (e[0] === 'rtr' || e[0] === 'sw') && int(e[1]) && int(e[2])).slice(0, 400).map(e => [e[0], e[1], e[2]]),
    }));
    // live: volunteers may change these screens on the real router, and only to the inputs listed in sources
    const sources = [...new Set((Array.isArray(s.sources) ? s.sources : []).filter(int))].slice(0, 200);
    return { id: s.id, name, order, confirm: !!s.confirm, hidden: !!s.hidden, modes, live: !!s.live, sources };
  });
}

// What volunteers are allowed to see beyond the spaces themselves.
const PREFS_FILE = dataFile('prefs.json');
// roomNames is the list of rooms in the building that a place is picked from: "Main hall", "Rack room". A place is
// still kept as one line of text, the room and then the spot inside it; the list is what lets the page tell them apart.
function cleanRoomNames(raw) {
  const seen = new Set(), out = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const t = (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), k = t.toLowerCase();
    if (t && !seen.has(k) && out.length < 80) { seen.add(k); out.push(t); }
  }
  return out;
}
let prefs = { hideRooms: [], hideFloor: false, hideGear: false, noUpdateCheck: false, roomNames: [] };
try { prefs = { ...prefs, ...JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')) }; prefs.roomNames = cleanRoomNames(prefs.roomNames); } catch (e) {}

// Engineer PIN. Only a salted hash is kept, in auth.json. Without a PIN, Engineer view is open to anyone.
const AUTH_FILE = dataFile('auth.json');
const SESSION_MS = 12 * 60 * 60 * 1000;
// Teams: a name, a PIN, and the spaces that PIN opens. A volunteer who enters the PIN sees only those spaces and
// may change them where live changes are on. Only a salted hash of each PIN is kept, in a file of its own, and it
// is never part of what a page is sent.
const TEAMS_FILE = dataFile('teams.json');
let teams = [];
try {
  teams = JSON.parse(fs.readFileSync(TEAMS_FILE, 'utf8')).filter(t => t && typeof t.id === 'string' && typeof t.salt === 'string' && typeof t.hash === 'string')
    .map(t => ({ id: t.id, name: String(t.name || '').slice(0, 40), spaces: (Array.isArray(t.spaces) ? t.spaces : []).filter(x => typeof x === 'string'), salt: t.salt, hash: t.hash }));
} catch (e) {}
const saveTeams = () => writeFile(TEAMS_FILE, JSON.stringify(teams));
const sameHex = (x, y) => { const a = Buffer.from(x, 'hex'), b = Buffer.from(y, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const teamByPin = pin => teams.find(t => sameHex(hashPin(pin, t.salt), t.hash)) || null;
// A device that entered a team's PIN is given a random token, and the server remembers that device: which team, when
// it was last used, and whether an Engineer made it a fixed device. The PIN is not kept on the device. A device
// left alone for the idle time is forgotten, so it has to enter the PIN again; a fixed device is not, and is the
// only kind written to disk, so a tablet that lives in a room survives a restart. Only a hash of a token is kept.
const TEAM_DEVICES_FILE = dataFile('team-devices.json');
const teamDevices = new Map();
try { for (const d of JSON.parse(fs.readFileSync(TEAM_DEVICES_FILE, 'utf8'))) if (d && /^[0-9a-f]{64}$/.test(d.h) && typeof d.team === 'string') teamDevices.set(d.h, { team: d.team, seen: Date.now(), stay: true }); } catch (e) {}
const saveTeamDevices = () => writeFile(TEAM_DEVICES_FILE, JSON.stringify([...teamDevices].filter(([, d]) => d.stay).map(([h, d]) => ({ h, team: d.team }))));
const devKey = token => crypto.createHash('sha256').update(token).digest('hex');
function teamDevice(id, token, touch) {
  if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) return null;
  const k = devKey(token), d = teamDevices.get(k), t = d && d.team === id ? teams.find(x => x.id === id) : null;
  if (!t) return null;
  if (!d.stay && Date.now() - d.seen > teamIdleMs()) { teamDevices.delete(k); return null; }
  if (touch) d.seen = Date.now();
  return { t, d, k };
}
function newTeamDevice(t) {
  for (const [k, d] of teamDevices) if (!d.stay && Date.now() - d.seen > teamIdleMs()) teamDevices.delete(k);
  if (teamDevices.size >= 500) throw refuse(503, 'Too many devices are signed in. Try again later.');
  const token = crypto.randomBytes(24).toString('hex');
  teamDevices.set(devKey(token), { team: t.id, seen: Date.now(), stay: false });
  return token;
}
// Every device set to a team has to enter the PIN again: when the PIN changes, the team goes, or an Engineer says so
function dropTeamDevices(id) { for (const [k, d] of teamDevices) if (d.team === id) teamDevices.delete(k); saveTeamDevices(); }
async function teamChange(b) {
  const known = (spaces || []).map(s => s.id), pin = String(b.pin || '');
  const pinFree = except => {
    if (!/^\d{4,8}$/.test(pin)) throw refuse(422, 'Use 4 to 8 digits.');
    if (pinMatches(pin)) throw refuse(422, 'That is the Engineer PIN. Choose a different one.');
    const other = teamByPin(pin);
    if (other && other !== except) throw refuse(422, 'The team "' + other.name + '" already uses that PIN. Choose a different one.');
  };
  const setPin = t => { t.salt = crypto.randomBytes(16).toString('hex'); t.hash = hashPin(pin, t.salt); };
  const list = v => [...new Set((Array.isArray(v) ? v : []).filter(x => known.includes(x)))];
  if (b.action === 'add') {
    const name = String(b.name || '').trim().slice(0, 40);
    if (!name) throw refuse(422, 'Enter a name for the team.');
    if (teams.length >= 30) throw refuse(422, 'There are already 30 teams.');
    pinFree(null);
    let n = 1; while (teams.some(x => x.id === 'team-' + n)) n++;
    const t = { id: 'team-' + n, name, spaces: list(b.spaces) };
    setPin(t); teams.push(t);
    log('The team "' + name + '" was added.');
  } else {
    const t = teams.find(x => x.id === b.id);
    if (!t) throw refuse(404, 'That team is no longer in the list.');
    if (b.action === 'remove') { teams = teams.filter(x => x !== t); dropTeamDevices(t.id); log('The team "' + t.name + '" was removed.'); }
    else if (b.action === 'pin') { pinFree(t); setPin(t); dropTeamDevices(t.id); log('The PIN of the team "' + t.name + '" was changed.'); }
    else if (b.action === 'lock') { dropTeamDevices(t.id); log('Every device set to the team "' + t.name + '" was locked.'); }
    else if (b.action === 'spaces') t.spaces = list(b.spaces);
    else if (b.action === 'name') { const name = String(b.name || '').trim().slice(0, 40); if (!name) throw refuse(422, 'Enter a name for the team.'); t.name = name; }
    else throw refuse(400, 'Bad request');
  }
  saveTeams();
}
let authCfg = null;
try { authCfg = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch (e) {}
const sessions = new Map();
// Five wrong tries pause PIN entry. The pause doubles each time, up to 15 minutes, until a right PIN is entered:
// a pause that stayed at 30 seconds would let a 4-digit PIN be found by trying them all in under a day.
const PIN_PAUSE_MS = +process.env.VENUE_PIN_PAUSE_MS || 30000;
const pinTries = { fails: 0, until: 0, pause: PIN_PAUSE_MS }, teamTries = { fails: 0, until: 0, pause: PIN_PAUSE_MS };
// The computer the app runs on is counted apart, so wrong tries from the network can never stop the Engineer signing in there.
const localPinTries = { fails: 0, until: 0, pause: PIN_PAUSE_MS };
const pinGuard = req => (isLocal(req) ? localPinTries : pinTries);
function wrongPin(g, word) {
  if (++g.fails < 5) return;
  g.fails = 0; g.until = Date.now() + g.pause;
  log('Five wrong ' + word + ' tries in a row. ' + word.charAt(0).toUpperCase() + word.slice(1) + ' entry is paused for ' + Math.round(g.pause / 1000) + ' seconds.');
  g.pause = Math.min(g.pause * 2, 15 * 60000);
}
const rightPin = g => { g.fails = 0; g.pause = PIN_PAUSE_MS; };
const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
function pinMatches(pin) {
  if (!authCfg) return false;
  const a = Buffer.from(hashPin(pin, authCfg.salt), 'hex'), b = Buffer.from(authCfg.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// How long a device may sit unused after a PIN before it locks again, in minutes: set by the Engineer.
const IDLE_CHOICES = [5, 15, 30, 60, 240];
const idleMs = (key, dflt, env) => +process.env[env] || (IDLE_CHOICES.includes(prefs[key]) ? prefs[key] : dflt) * 60000;
const engIdleMs = () => idleMs('idleEng', 15, 'VENUE_IDLE_ENG_MS'), teamIdleMs = () => idleMs('idleTeam', 30, 'VENUE_IDLE_TEAM_MS');
// A sign-in ends after twelve hours, or sooner when the device has done nothing for the idle time. Only something a
// person does counts as use: a POST. The live feed a page holds open does not, or an abandoned page would never lock.
const sessionAlive = token => { const s = sessions.get(token); if (!s) return false; if (s.exp < Date.now() || Date.now() - s.seen > engIdleMs()) { sessions.delete(token); return false; } return true; };
function sessionOf(req) {
  const m = /(?:^|;\s*)vr_eng=([a-f0-9]{48})/.exec(req.headers.cookie || '');
  if (!m || !sessionAlive(m[1])) return null;
  if (req.method === 'POST') sessions.get(m[1]).seen = Date.now();
  return m[1];
}
// Until a PIN is set, Engineer view only works from the computer running the server. That makes it safe to open the
// app to a network before choosing a PIN: other devices can watch, and only this computer can change the setup.
// (Behind a reverse proxy every request looks local, so set a PIN before putting one in front.)
const isLocal = req => { const a = req.socket.remoteAddress || ''; return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; };
function isEngineer(req) { return authCfg ? !!sessionOf(req) : isLocal(req); }
function startSession(res) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { exp: Date.now() + SESSION_MS, seen: Date.now() });
  res.setHeader('Set-Cookie', `vr_eng=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
}
const clearCookie = res => res.setHeader('Set-Cookie', 'vr_eng=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
// The port register: what the app cannot read from the hardware about each router port. Where its wall plate is,
// what is plugged in there, a status, notes, and the label the port should carry. plates holds the pattern printed
// on the plates, such as "RTR-IN-{n}", so a port whose label is just its plate name is not mistaken for unnamed.
const PORTS_FILE = dataFile('ports.json');
let VERSION = '';
try { VERSION = String(require('./package.json').version || ''); } catch (e) {}
const PORT_STATUS = ['', 'spare', 'fault', 'future'];
function cleanPorts(raw) {
  const text = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  const side = src => {
    const out = {};
    for (const k of Object.keys(src || {})) {
      const n = +k, p = src[k] || {};
      if (!(Number.isInteger(n) && n >= 0 && n < 1000)) continue;
      const e = { room: text(p.room, 60), connected: text(p.connected, 60), status: PORT_STATUS.includes(p.status) ? p.status : '', notes: text(p.notes, 200), want: text(p.want, 60) };
      // plate is what is printed on this port's wall plate, kept only when it differs from the usual marking
      const mark = text(p.plate, 40);
      if (mark) e.plate = mark;
      // signal says which of the equipment's outputs (on a router input) or inputs (on a router output) this cable is on,
      // such as "Fill" or "SDI 2", for equipment with more than one
      const sig = text(p.signal, 30);
      if (sig) e.signal = sig;
      if (e.room || e.connected || e.status || e.notes || e.want || e.plate || e.signal) out[n] = e;
    }
    return out;
  };
  const dev = d => ({ in: side(d && d.in), out: side(d && d.out) });
  // inOn and outOn say which ports end at a wall plate, as ranges such as "66-96, 113-120", or "none". Left out, the page works it out from the labels.
  const on = v => { const t = text(v, 600).replace(/[\u2013\u2014]/g, '-'); return /^none$/i.test(t) ? 'none' : /^[\d\s,;-]+$/.test(t) ? t : null; };
  const pl = (raw && raw.plates) || {};
  const out = { plates: { in: text(pl.in, 40), out: text(pl.out, 40) }, rtr: dev(raw && raw.rtr), sw: dev(raw && raw.sw), rooms: {} };
  for (const k of ['inOn', 'outOn']) { const v = on(pl[k]); if (v) out.plates[k] = v; }
  for (const id of Object.keys((raw && raw.rooms) || {}).slice(0, 60)) {
    if (!/^[\w-]{1,60}$/.test(id)) continue;
    const d = dev(raw.rooms[id]);
    if (Object.keys(d.in).length || Object.keys(d.out).length) out.rooms[id] = d;
  }
  return out;
}
// Notes are for engineers. Everyone else gets the names without them.
function publicPorts() {
  const strip = m => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ...v, notes: '' }]));
  const dev = d => ({ in: strip(d.in), out: strip(d.out) });
  return { plates: ports.plates, rtr: dev(ports.rtr), sw: dev(ports.sw), rooms: Object.fromEntries(Object.entries(ports.rooms).map(([id, d]) => [id, dev(d)])) };
}
let ports = cleanPorts(null);
try { ports = cleanPorts(JSON.parse(fs.readFileSync(PORTS_FILE, 'utf8'))); } catch (e) {}

// Patch panels: a record, kept by people, of the jacks in a rack and which router port each is patched to.
const PANELS_FILE = dataFile('panels.json');
function cleanPanels(raw) {
  const text = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  const seen = new Set();
  return (Array.isArray(raw) ? raw : []).slice(0, 40).map((p, i) => {
    let id = p && typeof p.id === 'string' && /^[\w-]{1,40}$/.test(p.id) ? p.id : 'panel-' + (i + 1);
    while (seen.has(id)) id += '-2';
    seen.add(id);
    const patch = pt => (pt && (pt.dir === 'in' || pt.dir === 'out') && Number.isInteger(pt.port) && pt.port >= 0 && pt.port < 1000 ? { dir: pt.dir, port: pt.port } : null);
    // A position is a line to somewhere in the building (the usual case), a router port's own jack (rtr), or has no jack
    // fitted (none). Only a line carries a patch.
    const jacks = (p && Array.isArray(p.jacks) ? p.jacks : []).slice(0, 200).map(j => {
      const jack = { label: text(j && j.label, 40), to: text(j && j.to, 80), patch: patch(j && j.patch) }, own = patch(j && j.rtr);
      if (own) { jack.rtr = own; jack.to = ''; jack.patch = null; }
      else if (j && j.none === true) { jack.none = true; jack.label = ''; jack.to = ''; jack.patch = null; }
      return jack;
    });
    const out = { id, name: text(p && p.name, 60) || 'Patch panel', place: text(p && p.place, 60), jacks };
    // How the panel is laid out in the rack: jacks in a row, and jacks in a block. Left out when not set.
    for (const k of ['row', 'block']) if (p && Number.isInteger(p[k]) && p[k] >= 1 && p[k] <= 200) out[k] = p[k];
    // normal is how the panel is meant to be patched, one entry per jack. It is only there once someone has saved it.
    if (p && Array.isArray(p.normal)) out.normal = jacks.map((_, k) => patch(p.normal[k]));
    return out;
  });
}
let panels = [];
try { panels = cleanPanels(JSON.parse(fs.readFileSync(PANELS_FILE, 'utf8'))); } catch (e) {}

// Renames sent to the router, newest first, so the last few can be undone. Each is { id, t, undo, changes: [{dir, port, from, to}] }.
const LABELS_FILE = dataFile('label-history.json');
let labelHistory = [];
try { const lh = JSON.parse(fs.readFileSync(LABELS_FILE, 'utf8')); if (Array.isArray(lh)) labelHistory = lh.slice(0, 20); } catch (e) {}
function keepRenames(dev, done, undo) {
  if (!done.length) return;
  labelHistory.unshift({ id: Date.now().toString(36), t: new Date().toISOString(), dev, undo: !!undo, changes: done });
  labelHistory = labelHistory.slice(0, 20);
  writeFile(LABELS_FILE, JSON.stringify(labelHistory, null, 1));
  const what = dev === 'sw' ? (done.length === 1 ? ' switcher input' : ' switcher inputs') : (done.length === 1 ? ' router port' : ' router ports');
  log('An engineer renamed ' + done.length + what + (undo ? ' (undoing an earlier rename).' : '.'));
}
// Names on the main switcher go through its own protocol, and only one thing is ever sent: an input's long name.
// The short name on the panel buttons, what each mix is cut to, and every other setting are left alone.
async function renameSwitcherInputs(body) {
  if (!core.switcher) throw new Error('There is no main switcher in the app.');
  if (!mixUp || !atem.state) throw new Error('The switcher is not answering.');
  const cb = sw.inL.indexOf('Color Bars'), last = cb > 1 ? cb - 1 : sw.inL.length - 1;
  const now = port => { const i = atem.state.inputs && atem.state.inputs[port]; return i && typeof i.longName === 'string' ? i.longName : sw.inL[port]; };
  const asked = Array.isArray(body.changes) ? body.changes.slice(0, 200) : [], good = [], failed = [], seen = new Set();
  for (const c of asked) {
    if (!c || !Number.isInteger(c.port) || seen.has(c.dir + c.port)) continue;
    seen.add(c.dir + c.port);
    const to = typeof c.to === 'string' ? c.to.trim() : '', one = { dir: 'in', port: c.port, from: now(c.port), to };
    if (c.dir !== 'in' || c.port < 1 || c.port > last) failed.push({ ...one, why: 'Only the switcher\'s real inputs can be renamed from here.' });
    else if (typeof c.from !== 'string' || c.from !== now(c.port)) failed.push({ ...one, why: 'The name on the switcher changed since the list was made.' });
    else if (!to || to.length > 20 || !/^[\x20-\x7e]+$/.test(to)) failed.push({ ...one, why: 'Use 1 to 20 plain letters, numbers and punctuation.' });
    else if (to !== now(c.port)) good.push(one);
  }
  if (!good.length && !failed.length) throw new Error('There was nothing to rename.');
  for (const c of good) {
    const sent = atem.setInputSettings({ longName: c.to }, c.port);
    await Promise.race([sent, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 5000))]).catch(() => {});
  }
  // The switcher reports its inputs back on its own. Keep only what it really took.
  for (let i = 0; i < 30 && good.some(c => now(c.port) !== c.to); i++) await new Promise(r => setTimeout(r, 100));
  const done = good.filter(c => now(c.port) === c.to);
  good.filter(c => now(c.port) !== c.to).forEach(c => failed.push({ ...c, why: 'The switcher reports "' + now(c.port) + '" instead.' }));
  keepRenames('sw', done, body.undo);
  return { done: done.length, failed };
}
async function renamePorts(body) {
  if (!authCfg) throw new Error('Set an Engineer PIN before renaming, so that only someone who has entered it can change a device.');
  if (body && body.dev === 'sw') return renameSwitcherInputs(body);
  if (!body || body.dev !== 'rtr') throw new Error('Only the main router and the main switcher can be renamed from here.');
  return renameRouterPorts(body);
}
async function renameRouterPorts(body) {
  if (!core.router) throw new Error('There is no main router in the app.');
  if (!rtr.up) throw new Error('The router is not answering.');
  const asked = Array.isArray(body.changes) ? body.changes.slice(0, 500) : [], good = [], failed = [], seen = new Set();
  for (const c of asked) {
    if (!c || (c.dir !== 'in' && c.dir !== 'out') || !Number.isInteger(c.port)) continue;
    const labels = c.dir === 'in' ? rtr.inL : rtr.outL, key = c.dir + c.port, to = typeof c.to === 'string' ? c.to.trim() : '';
    if (c.port < 0 || c.port >= labels.length || seen.has(key)) continue;
    seen.add(key);
    const one = { dir: c.dir, port: c.port, from: labels[c.port], to };
    if (typeof c.from !== 'string' || c.from !== labels[c.port]) failed.push({ ...one, why: 'The router label changed since the list was made.' });
    else if (!to || to.length > 40 || !/^[\x20-\x7e]+$/.test(to)) failed.push({ ...one, why: 'Use 1 to 40 plain letters, numbers and punctuation.' });
    else if (to !== labels[c.port]) good.push(one);
  }
  if (!good.length && !failed.length) throw new Error('There was nothing to rename.');
  for (const dir of ['in', 'out']) {
    const part = good.filter(c => c.dir === dir);
    if (part.length) await rtr.setLabels(dir, part);
  }
  // The router reports its new labels on its own. Give that a moment, then keep only what it really took.
  const now = c => (c.dir === 'in' ? rtr.inL : rtr.outL)[c.port];
  for (let i = 0; i < 30 && good.some(c => now(c) !== c.to); i++) await new Promise(r => setTimeout(r, 100));
  const done = good.filter(c => now(c) === c.to);
  good.filter(c => now(c) !== c.to).forEach(c => failed.push({ ...c, why: 'The router reports "' + now(c) + '" instead.' }));
  keepRenames('rtr', done, body.undo);
  return { done: done.length, failed };
}

const GUARDED = ['/reset', '/backups', '/normal', '/spaces', '/teams', '/prefs', '/devices', '/floor-image', '/floor-pins', '/ports', '/labels', '/panels', '/magewell-auth'];

const clients = new Map();
let lastBody = '', lastJson = null, lastPublic = null, timer = null;
// Is there a newer version? Once a day, and shortly after starting, the app asks GitHub for the latest release of this
// project. This is the only thing the app ever asks of anything outside the building. It sends nothing about the
// venue: the request is a plain read of a public page, with "venue-router" as its name. It can be turned off under
// Spaces, and VENUE_UPDATE_URL=off turns it off from outside.
//
// The app never installs anything by itself. It only reports what it found; on Windows the tray icon can fetch the
// installer, check it against the SHA-256 that GitHub publishes for it, and start it for a person to approve.
// What changed in each version, newest first, from the file that ships with the app. Versions newer than this one are
// left out: the file is written before a version is released.
const noteText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
function cleanNotes(list, upTo) {
  const out = [];
  for (const n of Array.isArray(list) ? list : []) {
    if (!n || !/^\d+\.\d+\.\d+$/.test(String(n.version)) || (upTo && verNewer(n.version, upTo))) continue;
    out.push({ version: String(n.version), date: /^\d{4}-\d\d-\d\d$/.test(String(n.date)) ? String(n.date) : '', summary: noteText(n.summary, 200),
      changes: (Array.isArray(n.changes) ? n.changes : []).map(c => noteText(c, 400)).filter(Boolean).slice(0, 20) });
    if (out.length >= 100) break;
  }
  return out;
}
// The notes published with a release, as plain lines: list marks and headings are dropped, and so is anything that is
// only a link. They are shown as text and never as a page.
function releaseLines(body) {
  return String(body == null ? '' : body).split(/\r?\n/).map(l => noteText(l.replace(/^\s*(?:[-*+]|#{1,6})\s+/, ''), 400))
    .filter(l => l && !/^\**(full changelog|what's changed)\b/i.test(l) && !/^https?:\/\/\S+$/i.test(l)).slice(0, 20);
}
const UPDATE_URL = process.env.VENUE_UPDATE_URL === undefined ? 'https://api.github.com/repos/willcgage/venue-router/releases/latest' : process.env.VENUE_UPDATE_URL;
let update = { latest: '', newer: false, url: '', checked: null, asset: null, notes: [], error: '' }, updateAsked = 0;
const verNum = v => String(v).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
const verNewer = (a, b) => { const x = verNum(a), y = verNum(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
let RELEASE_NOTES = [];
try { RELEASE_NOTES = cleanNotes(JSON.parse(fs.readFileSync(path.join(__dirname, 'release-notes.json'), 'utf8')), VERSION); } catch (e) {}
function checkUpdate() {
  return new Promise(resolve => {
    if (!UPDATE_URL || UPDATE_URL === 'off' || prefs.noUpdateCheck) return resolve(false);
    let u;
    try { u = new URL(UPDATE_URL); } catch (e) { return resolve(false); }
    const fail = why => { update = { ...update, checked: new Date().toISOString(), error: why }; lastBody = ''; changed(); resolve(true); };
    const q = (u.protocol === 'http:' ? http : https).get(u, { headers: { 'User-Agent': 'venue-router', Accept: 'application/vnd.github+json' }, timeout: 10000 }, res => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', d => { if (b.length < 400000) b += d; });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error('status');
          const j = JSON.parse(b), tag = String(j.tag_name || '');
          if (!/^v?\d+\.\d+\.\d+$/.test(tag) || j.draft || j.prerelease) throw new Error('release');
          // The installer for this kind of computer, and only from GitHub itself
          const want = process.platform === 'win32' ? /-windows-x64-setup\.exe$/ : process.platform === 'darwin' ? (process.arch === 'arm64' ? /-mac-arm64\.pkg$/ : /-mac-x64\.pkg$/) : null;
          const a = want && (Array.isArray(j.assets) ? j.assets : []).find(x => x && want.test(String(x.name || '')));
          const sha = a && /^sha256:([0-9a-f]{64})$/.exec(String(a.digest || ''));
          const onGitHub = v => (typeof v === 'string' && /^https:\/\/github\.com\/willcgage\/venue-router\//.test(v) ? v : '');
          update = { latest: tag.replace(/^v/i, ''), newer: verNewer(tag, VERSION), url: onGitHub(j.html_url), checked: new Date().toISOString(), error: '', notes: releaseLines(j.body),
            asset: a && sha && onGitHub(a.browser_download_url) ? { name: String(a.name).replace(/[^\w.-]/g, ''), url: a.browser_download_url, sha256: sha[1], size: +a.size || 0 } : null };
          lastBody = ''; changed(); resolve(true);
        } catch (e) { fail('GitHub did not give a usable answer.'); }
      });
    });
    q.on('error', () => fail('GitHub could not be reached.'));
    q.on('timeout', () => q.destroy());
  });
}
setTimeout(checkUpdate, +process.env.VENUE_UPDATE_DELAY_MS || 20000).unref();
setInterval(checkUpdate, 24 * 60 * 60 * 1000).unref();
// Which encoder a decoder is showing, as that encoder's id. The decoder's source, or the address its preset points at,
// is searched for an encoder's NDI name, its given name or its network address; the longest match wins.
function ndiShows(n) {
  if (n.st.kind !== 'decoder' || !n.st.source) return null;
  const hay = (n.st.source + '\n' + (n.st.rawUrl || '')).toLowerCase();
  let best = null;
  for (const e of ndis) {
    if (e.st.kind !== 'encoder') continue;
    const host = String(e.ip).replace(/:\d+$/, '').toLowerCase();
    const keys = [e.st.ndiName, e.st.unit].filter(k => k && k.length >= 3).map(k => k.toLowerCase()).filter(k => hay.includes(k));
    // An address must match whole: 10.0.0.2 is not found inside 10.0.0.25
    if (host && new RegExp('(^|[^0-9.])' + host.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '($|[^0-9.])').test(hay)) keys.push(host);
    const len = Math.max(0, ...keys.map(k => k.length));
    if (len && (!best || len > best.len)) best = { id: e.id, len };
  }
  return best ? best.id : null;
}
// Normal service is a saved copy of the routes, kept in a local file. Saving it never touches the hardware.
const NORMAL_FILE = dataFile('normal-service.json');
let normal = null;
try { normal = JSON.parse(fs.readFileSync(NORMAL_FILE, 'utf8')); if (!normal || !Array.isArray(normal.RR) || !Array.isArray(normal.SR)) normal = null; } catch (e) {}
const upSeen = {};
function changed() { clearTimeout(timer); timer = setTimeout(push, 80); }
// A main router or switcher that is off must not keep the whole app hidden: the Devices page is where its address is put right.
let waitedOut = false;
setTimeout(() => { waitedOut = true; push(); }, +process.env.VENUE_START_WAIT_MS || 15000);
function push() {
  // A main router or switcher that the venue has is waited for at the start, so the first page is a whole one. One it
  // does not have is not waited for, and after the wait the page is shown with that device marked as not answering.
  if (!waitedOut && ((core.router && !rtr.route.length) || (core.switcher && !sw.route.length))) return;
  rooms.forEach(ensureLive);
  const ups = {};
  if (core.router) ups['The main router'] = rtr.up;
  if (core.switcher) ups['The main switcher'] = sw.up && mixUp;
  rooms.forEach(r => { ups['The ' + r.place + ' switcher' + (rooms.filter(x => x.place === r.place).length > 1 ? ' at ' + r.ip : '')] = r.st.up; });
  decks.forEach(d => { ups['Recorder ' + (d.st.name || d.id)] = d.st.up; });
  convs.forEach(c => { ups['Converter ' + (c.st.name || c.id)] = c.st.up; });
  mons.forEach(m => { ups['Monitor ' + (m.st.name || m.id)] = m.st.up; });
  ndis.forEach(n => { ups['NDI converter ' + (n.name || n.id)] = n.st.up; });
  encs.forEach(e => { ups['Streaming encoder ' + (e.st.name || e.id)] = e.st.up; });
  disps.forEach(d => { if (d.ip) ups['Display ' + (d.name || d.st.unit || d.id)] = d.st.up; });
  for (const k of Object.keys(ups)) { if (upSeen[k] !== undefined && upSeen[k] !== ups[k]) log(k + (ups[k] ? ' is answering again.' : ' stopped answering.')); upSeen[k] = ups[k]; }
  const strip = ({ up, ...rest }) => rest;
  const data = { version: VERSION, rtr: strip(rtr), sw: { ...strip(sw), mix }, conn: { rtr: rtr.up, sw: sw.up, mix: mixUp }, has: { rtr: !!core.router, sw: !!core.switcher }, normal, pin: !!authCfg,
    places: venue.places, links: venue.links, roomLinks: venue.roomLinks, cables: venue.cables, addr: { rtr: core.router, sw: core.switcher },
    ties: venue.ties || null, common: venue.common || null, names: venue.niceNames || null,
    floor: { pins: floor.pins, hasImage: !!floor.imageType, v: floor.v },
    spaces: spacesOut(), teams: teams.map(t => ({ id: t.id, name: t.name, spaces: t.spaces, fixed: [...teamDevices.values()].filter(d => d.team === t.id && d.stay).length })), prefs, ports, panels, renames: labelHistory.slice(0, 5),
    decks: decks.map(d => ({ id: d.id, place: d.place, ip: d.ip, feed: d.feed, returns: d.returns, ...d.st, up: d.st.up })),
    convs: convs.map(c => ({ id: c.id, place: c.place, ip: c.ip, feeds: c.feeds, returns: c.returns, ...c.st, up: c.st.up })),
    mons: mons.map(m => ({ id: m.id, place: m.place, ip: m.ip, feeds: m.feeds, ...m.st, up: m.st.up })),
    encs: encs.map(e => ({ id: e.id, place: e.place, ip: e.ip, feed: e.feed, ...e.st, up: e.st.up })),
    disps: disps.map(d => ({ id: d.id, kind: d.kind, place: d.place, name: d.name, ip: d.ip, from: d.from, feed: d.feed, ...d.st, up: d.st.up })),
    ndis: ndis.map(n => ({ id: n.id, place: n.place, name: n.name, ip: n.ip, feed: n.feed, ...n.st, up: n.st.up, from: ndiShows(n) })), mwSignIn: !!mwAuth,
    update: { latest: update.latest, newer: update.newer, url: update.url, checked: update.checked, error: update.error, notes: update.newer ? update.notes || [] : [] },
    rooms: rooms.filter(r => r.st.route.length).map(r => ({ id: r.id, place: r.place, ip: r.ip, model: r.st.model, name: r.st.name, inL: r.st.inL, outL: r.st.outL, route: r.st.route, up: r.st.up, live: r.live || null })) };
  const body = JSON.stringify(data);
  if (body === lastBody) return;
  lastBody = body;
  // Device addresses only go to engineers. Everyone else gets the same state without them.
  const taken = '{"taken":"' + new Date().toISOString() + '",';
  lastJson = taken + body.slice(1);
  lastPublic = taken + JSON.stringify({ ...data, addr: {}, ports: publicPorts(), renames: [], rooms: data.rooms.map(({ ip, ...r }) => r), decks: data.decks.map(({ ip, ...d }) => d), convs: data.convs.map(({ ip, ...c }) => c), mons: data.mons.map(({ ip, ...m }) => m), encs: data.encs.map(({ ip, ...e }) => e), disps: data.disps.map(({ ip, serial, ...d }) => d), ndis: data.ndis.map(({ ip, presetUrl, ...n }) => n) }).slice(1);
  // A page whose sign-in has locked drops back to the public feed, even though its connection is still open
  for (const [res, eng] of clients) {
    if (typeof eng === 'string' && !sessionAlive(eng)) clients.set(res, false);
    res.write('data: ' + (clients.get(res) ? lastJson : lastPublic) + '\n\n');
  }
}

// The code that listens to each kind of device, by the kind's name in device-kinds.js. Each takes an address and a
// function to call when something changes, and returns the record that the kind reads: for a router or a switcher
// its port labels and routing, for the others their status. A device from another maker is added by writing its kind
// there and its listener here. The main switcher also has the mix connection made further down (atem), which only
// fills in what its mixes are cut to.
const WATCH = { videohub: hub, atem: hub, hyperdeck: deck, teranex, smartview, streamenc: streamEncoder, magewell, screen: display };
let rtr = core.router ? WATCH.videohub(core.router, changed) : absentHub();
let sw = core.switcher ? WATCH.atem(core.switcher, changed) : absentHub();
let rooms = venue.rooms.map(r => ({ id: r.id, place: r.place, ip: r.ip, st: WATCH.videohub(r.ip, changed) }));
let decks = (venue.decks || []).map(d => ({ id: d.id, place: d.place, ip: d.ip, feed: d.feed, returns: d.returns || [], st: WATCH.hyperdeck(d.ip, changed) }));
const saveDecks = () => { venue.decks = decks.map(d => ({ id: d.id, place: d.place, ip: d.ip, feed: d.feed, returns: d.returns })); };
let convs = (venue.convs || []).map(c => ({ id: c.id, place: c.place, ip: c.ip, feeds: c.feeds || [], returns: c.returns || [], st: WATCH.teranex(c.ip, changed) }));
const saveConvs = () => { venue.convs = convs.map(c => ({ id: c.id, place: c.place, ip: c.ip, feeds: c.feeds, returns: c.returns })); };
let mons = (venue.mons || []).map(m => ({ id: m.id, place: m.place, ip: m.ip, feeds: m.feeds || [], st: WATCH.smartview(m.ip, changed) }));
const saveMons = () => { venue.mons = mons.map(m => ({ id: m.id, place: m.place, ip: m.ip, feeds: m.feeds })); };
// Streaming encoders. feed is the router output cabled to the encoder's input, counted from 0, or null
let encs = (venue.encs || []).map(e => ({ id: e.id, place: e.place, ip: e.ip, feed: Number.isInteger(e.feed) && e.feed >= 0 ? e.feed : null, st: WATCH.streamenc(e.ip, changed) }));
let disps = (venue.disps || []).map(d => ({ id: d.id, kind: SCREEN_KINDS.includes(d.kind) ? d.kind : 'display', place: d.place || '', name: d.name || '', ip: d.ip || '', from: typeof d.from === 'string' ? d.from : null, feed: Number.isInteger(d.feed) && d.feed >= 0 ? d.feed : null, st: d.ip ? WATCH.screen(d.ip, changed, { sw: typeof d.sw === 'string' ? d.sw.slice(0, 40) : '', swAt: typeof d.swAt === 'string' ? d.swAt.slice(0, 30) : '' }, () => keepDisps()) : unwatched() }));
const saveDisps = () => { venue.disps = disps.map(d => ({ id: d.id, kind: d.kind, place: d.place, name: d.name, ip: d.ip, from: d.from, feed: d.feed, sw: d.st.sw || '', swAt: d.st.swAt || '' })); };
const keepDisps = () => { saveDisps(); saveVenue(); };
const saveEncs = () => { venue.encs = encs.map(e => ({ id: e.id, place: e.place, ip: e.ip, feed: e.feed === undefined ? null : e.feed })); };
// feed is the router output cabled to an encoder's input, counted from 0, or null
let ndis = (venue.ndis || []).map(n => ({ id: n.id, place: n.place, name: n.name || '', ip: n.ip, feed: Number.isInteger(n.feed) && n.feed >= 0 ? n.feed : null, st: WATCH.magewell(n.ip, changed) }));
listsReady = true;
const saveNdis = () => { venue.ndis = ndis.map(n => ({ id: n.id, place: n.place, name: n.name, ip: n.ip, feed: n.feed === undefined ? null : n.feed })); };
// What is plugged into a device is never worked out here. A device is added with no cabling, and an Engineer records it:
// labels differ from one building to the next, and a wrong match that looks certain is worse than an empty field.
// ---------- a Space is a room ----------
// A place is kept as one line of text, the room and then the spot inside it ("Main hall FOH"). A thing is in the Space
// whose name its place starts with, and the longest name wins, so "Hall Annex" is never taken for "Hall".
function placeCut(v, room) {
  const a = String(v || '').trim(), r = String(room || '').trim();
  if (!r || a.toLowerCase().indexOf(r.toLowerCase()) !== 0) return null;
  const rest = a.slice(r.length);
  if (rest && !/^[\s,·:;\-–\/(]/.test(rest)) return null;
  return rest.replace(/^[\s,·:;\-–\/]+/, '').trim();
}
function spaceOfPlace(place, list = spaces || []) {
  let best = null;
  for (const sp of list) if (placeCut(place, sp.name) !== null && (!best || sp.name.length > best.name.length)) best = sp;
  return best;
}
// What a Space shows: the router outputs that end at something recorded as being in that room. A screen or a monitor is
// what a person looks at; a recorder or an encoder is where a picture ends up. Nothing is read from an output's label, and
// an output with no device recorded on it is only cabling, so it is in no Space.
// The cables between the router and the switcher, each one recorded: [router output, switcher input] on the way
// there, and [switcher output, router input] on the way back. Ports are counted from 0, switcher inputs by their number.
function tieLists() {
  const t = venue.ties || {};
  return { to: Array.isArray(t.toSwitcher) ? t.toSwitcher : [], back: Array.isArray(t.toRouter) ? t.toRouter : [] };
}
// Before the ties were a list they were two counts, taken to mean the first ports in order. That reading is written out
// once as the list it stood for, so it can be seen and corrected. The file as it was is kept.
function tiesToList() {
  const t = venue.ties;
  if (!t || Array.isArray(t.toSwitcher) || Array.isArray(t.toRouter)) return;
  const a = Math.min(+t.routerToSwitcher || 0, 400), b = Math.min(+t.switcherToRouter || 0, 400);
  const keep = VENUE_FILE.replace(/\.json$/, '.before-rooms.json');
  try { if (fs.existsSync(VENUE_FILE) && !fs.existsSync(keep)) fs.copyFileSync(VENUE_FILE, keep); } catch (e) {}
  venue.ties = { toSwitcher: Array.from({ length: a }, (_, i) => [i, i + 1]), toRouter: Array.from({ length: b }, (_, i) => [i, i]) };
  saveVenue();
  if (a || b) log('The ties between the router and the switcher are now a list: ' + a + ' to the switcher and ' + b + ' back, in port order as before. Check them on the Devices page.');
}
// Everything recorded as plugged into a router output. An output is one cable, so it goes to one place: anything more
// than one entry here is a mistake in the records, which an Engineer has to settle.
function outUsers(out) {
  // A device in a sentence: by its name, or where it has none yet, by where it is. Never by its id in the app.
  const u = [], say = (word, x) => { const n = x.name || (x.st && (x.st.name || x.st.unit)); return 'the ' + word + (n ? ' ' + n : x.place ? ' in ' + x.place : ''); };
  if (tieLists().to.some(p => p[0] === out)) u.push({ id: 'sw', text: 'the switcher', off: () => { venue.ties.toSwitcher = venue.ties.toSwitcher.filter(p => p[0] !== out); } });
  decks.forEach(d => { if (d.feed === out) u.push({ id: d.id, text: say('recorder', d), off: () => { d.feed = null; } }); });
  ndis.forEach(n => { if (n.feed === out) u.push({ id: n.id, text: say('encoder', n), off: () => { n.feed = null; } }); });
  encs.forEach(e => { if (e.feed === out) u.push({ id: e.id, text: say('encoder', e), off: () => { e.feed = null; } }); });
  convs.forEach(c => { if ((c.feeds || []).includes(out)) u.push({ id: c.id, text: say('converter', c), off: () => { c.feeds = c.feeds.filter(x => x !== out); } }); });
  mons.forEach(m => { if ((m.feeds || []).includes(out)) u.push({ id: m.id, text: say('monitor', m), off: () => { m.feeds = m.feeds.filter(x => x !== out); } }); });
  disps.forEach(d => { if (d.feed === out) u.push({ id: d.id, bare: bareScreen(d), text: bareScreen(d) ? 'a screen in ' + d.place + ' that has no name yet' : 'the screen ' + (d.name || d.st.unit || 'in ' + d.place), off: () => { if (bareScreen(d)) { d.st.stop(); disps = disps.filter(x => x !== d); } else d.feed = null; } }); });
  (venue.links || []).forEach(l => { if (l.rtrOut === out) u.push({ id: l.room, text: "a room's own switcher", off: () => { venue.links = venue.links.filter(x => x !== l); } }); });
  venue.cables.forEach(c => { if (c.from.dev === 'rtr' && c.from.out === out) u.push({ id: c.to.dev, text: devSay(c.to.dev), off: () => { venue.cables = venue.cables.filter(x => x !== c); } }); });
  return u;
}
const doubled = out => outUsers(out).length > 1;
// Recording a device on an output that already goes somewhere is refused, unless the Engineer says to move the cable.
function claimOut(out, id, move) {
  if (!core.router) throw refuse(422, 'There is no main router, so there is no router output to record.');
  // A screen carried over from an older setup, never named, only says the output was once listed. Recording what is
  // really there replaces it without asking.
  const others = outUsers(out).filter(u => u.id !== id), real = others.filter(u => !u.bare);
  if (!others.length) return;
  if (real.length && move !== true) throw refuse(409, 'Router out ' + (out + 1) + ' is already recorded as going to ' + real.map(u => u.text).join(' and ') + '. An output is one cable, so it goes to one place.');
  others.forEach(u => u.off());
  saveDecks(); saveNdis(); saveEncs(); saveConvs(); saveMons(); saveDisps();
}
// A screen about which nothing is known but the output it is on: one carried over from an older setup, not yet described
const bareScreen = d => d.kind === 'other' && !d.ip && !d.name;
function endOuts() {
  const list = [];
  disps.forEach(d => { if (Number.isInteger(d.feed)) list.push([d.place, d.feed]); });
  mons.forEach(m => (m.feeds || []).forEach(o => { if (Number.isInteger(o)) list.push([m.place, o]); }));
  decks.forEach(d => { if (Number.isInteger(d.feed)) list.push([d.place, d.feed]); });
  ndis.forEach(n => { if (Number.isInteger(n.feed)) list.push([n.place, n.feed]); });
  encs.forEach(e => { if (Number.isInteger(e.feed)) list.push([e.place, e.feed]); });
  return list;
}
function spaceDests(sp) {
  const outs = [], order = sp.order || [];
  endOuts().forEach(([place, o]) => { if (!outs.includes(o) && spaceOfPlace(place) === sp && !doubled(o)) outs.push(o); });
  const rank = o => { const i = order.indexOf(o); return i < 0 ? 1e6 + o : i; };
  return outs.sort((a, b) => rank(a) - rank(b));
}
const spacesOut = () => (Array.isArray(spaces) ? spaces.map(sp => ({ ...sp, dests: spaceDests(sp) })) : spaces);
// Every place the app holds, read and written through one function, so a room can be renamed everywhere at once.
function eachPlace(fn) {
  for (const k of Object.keys(venue.places || {})) venue.places[k] = fn(venue.places[k]);
  rooms.forEach(r => { r.place = fn(r.place); const v = venue.rooms.find(x => x.id === r.id); if (v) v.place = r.place; });
  [decks, convs, mons, ndis, encs, disps, panels].forEach(list => list.forEach(x => { x.place = fn(x.place); }));
  const regs = [ports.rtr, ports.sw].concat(Object.keys(ports.rooms || {}).map(k => ports.rooms[k]));
  regs.forEach(reg => ['in', 'out'].forEach(dir => { const m = (reg && reg[dir]) || {}; Object.keys(m).forEach(k => { m[k].room = fn(m[k].room); }); }));
}
function savePlaces() {
  saveDecks(); saveConvs(); saveMons(); saveNdis(); saveEncs(); saveDisps(); saveVenue();
  writeFile(PORTS_FILE, JSON.stringify(ports, null, 1));
  writeFile(PANELS_FILE, JSON.stringify(panels, null, 1));
}
// Renaming a Space renames the room: every place in it follows, keeping its spot inside the room.
function renameRoom(was, now, list) {
  const old = list.find(x => x.name === was);
  let n = 0;
  eachPlace(p => { if (!p || spaceOfPlace(p, list) !== old) return p; const rest = placeCut(p, was); n++; return rest ? now + ' ' + rest : now; });
  return n;
}
// One time only, for a setup saved before a Space was a room. Then a Space was a list of router outputs picked by hand,
// and rooms were a second list. Each output that was in a Space and has nothing recorded on it becomes a screen recorded
// in that Space, because putting it there is what the Engineer said. Every room becomes a Space, hidden from volunteers
// until an Engineer shows it. The files as they were are kept beside the new ones, named "before-rooms".
function spacesToRooms() {
  if (!Array.isArray(spaces) || !spaces.some(sp => sp && Array.isArray(sp.dests) && !Array.isArray(sp.order))) return;
  let list;
  try { list = cleanSpaces(spaces); } catch (e) { log('The saved spaces could not be read, so they were left as they are.'); spaces = null; return; }
  for (const file of [SPACES_FILE, VENUE_FILE, PREFS_FILE]) {
    const keep = file.replace(/\.json$/, '.before-rooms.json');
    try { if (fs.existsSync(file) && !fs.existsSync(keep)) fs.copyFileSync(file, keep); } catch (e) {}
  }
  const key = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  // The rooms as they stood: the saved list, or what the page worked out when none was saved
  let names = prefs.roomNames.slice();
  if (!names.length) {
    const sure = rooms.map(r => r.place), maybe = [];
    eachPlace(p => { if (p) maybe.push(p); return p; });
    const all = list.map(x => x.name).concat(sure, maybe);
    names = sure.concat(maybe.filter(v => !all.some(o => key(o) !== key(v) && placeCut(v, o) !== null)));
  }
  const have = new Set(list.map(x => key(x.name)));
  let made = 0;
  for (const name of cleanRoomNames(names)) {
    if (have.has(key(name)) || list.length >= 120) continue;
    have.add(key(name));
    let id = 'room-' + (key(name).slice(0, 30) || 'x'), n = 1;
    while (list.some(x => x.id === id)) id = 'room-' + key(name).slice(0, 26) + '-' + (++n);
    list.push({ id, name, order: [], confirm: false, hidden: true, modes: [], live: false, sources: [] });
    made++;
  }
  let screens = 0, moved = 0, gear = 0;
  for (const sp of list) for (const out of sp.order) {
    const at = endOuts().filter(e => e[1] === out);
    if (at.length) { if (!at.some(e => spaceOfPlace(e[0], list) === sp)) moved++; continue; }
    if (equipmentOn(out)) { gear++; continue; }
    let n = 1; while (disps.some(x => x.id === 'disp-' + n)) n++;
    disps.push({ id: 'disp-' + n, kind: 'other', place: sp.name, name: '', ip: '', from: null, feed: out, st: unwatched() });
    screens++;
  }
  spaces = list; prefs.roomNames = [];
  writeFile(SPACES_FILE, JSON.stringify(spaces, null, 1));
  writeFile(PREFS_FILE, JSON.stringify(prefs));
  saveDisps(); saveVenue();
  log('Spaces are now rooms. ' + screens + ' router output(s) that were in a space became screens recorded there, ' + made + ' room(s) became spaces hidden from volunteers, '
    + moved + ' output(s) now show in the space where their device is, and ' + gear + ' feed other equipment and are no longer listed as screens. The files as they were are kept as *.before-rooms.json.');
}
tiesToList();
spacesToRooms();
const atem = new Atem();
atem.on('error', () => {});
atem.on('connected', () => { mixUp = true; mix = readMix(atem.state); changed(); });
atem.on('disconnected', () => { mixUp = false; changed(); });
atem.on('stateChanged', state => { mix = readMix(state); changed(); });
if (core.switcher) atem.connect(String(core.switcher).split(':')[0]);

// A room switcher that is an ATEM gets a second, ATEM-protocol connection for its streaming and recording state.
// Like the main switcher's, it only listens to the state the switcher sends.
function ensureLive(r) {
  if (r.atem || !/atem/i.test(r.st.model || '')) return;
  const a = r.atem = new Atem();
  const update = s => { const next = readLive(s); if (JSON.stringify(next) !== JSON.stringify(r.live || null)) { r.live = next; changed(); } };
  a.on('error', () => {});
  a.on('connected', () => update(a.state));
  a.on('stateChanged', s => update(s));
  a.on('disconnected', () => { if (r.live) { r.live = null; changed(); } });
  a.connect(String(r.ip).split(':')[0]);
}

// Changing the device list. Each change is saved to venue.json and takes effect at once.
// What a router output feeds, when that is equipment and not a screen. Such an output is never changed from here:
// changing it would change a recording, a stream, or what the switcher sees.
function equipmentOn(out) {
  if (tieLists().to.some(p => p[0] === out)) return 'the switcher';
  if (decks.some(d => d.feed === out)) return 'a recorder';
  if (ndis.some(n => n.feed === out) || encs.some(e => e.feed === out)) return 'an encoder';
  if (convs.some(c => (c.feeds || []).includes(out))) return 'a converter';
  if ((venue.links || []).some(l => l.rtrOut === out)) return "a room's own switcher";
  if (venue.cables.some(c => c.from.dev === 'rtr' && c.from.out === out)) return 'other equipment';
  return null;
}
const refuse = (status, text) => Object.assign(new Error(text), { status });
// Sending route changes to the router, for an Engineer or for a quick setting. An output locked on the router is left
// alone and reported. An output that feeds other equipment is only changed when the person has said they are sure,
// because it changes what that equipment receives. Each change is written to the log.
async function sendRoutes(pairs, sure, who) {
  if (!core.router) throw refuse(503, 'There is no main router, so nothing was changed.');
  if (!rtr.up) throw refuse(503, 'The router is not answering, so nothing was changed.');
  for (const p of pairs) if (!Number.isInteger(p[0]) || !Number.isInteger(p[1]) || p[0] < 0 || p[1] < 0 || p[0] >= rtr.outL.length || p[1] >= rtr.inL.length) throw refuse(422, 'The router has no such port.');
  const todo = pairs.filter(p => rtr.route[p[0]] !== p[1]);
  const skipped = todo.filter(p => rtr.lock[p[0]]).map(p => p[0]), go = todo.filter(p => !rtr.lock[p[0]]);
  const feeds = go.map(p => [p[0], equipmentOn(p[0])]).filter(x => x[1]);
  if (feeds.length && !sure) throw refuse(409, feeds.map(x => 'Router output ' + (x[0] + 1) + ' feeds ' + x[1]).join('. ') + '. Changing it changes what that equipment receives.');
  for (const [out, src] of go) {
    const was = rtr.route[out];
    await rtr.setRoute(out, src).catch(e => { throw refuse(502, e.message); });
    log('Live change: router output ' + (out + 1) + ' went from input ' + (was + 1) + ' to input ' + (src + 1) + who + '.');
  }
  return { changed: go.length, skipped };
}
// An Engineer may change any router output on the live system. It is the Engineer's sign-in that allows it, not a space.
async function engineerRoute(body, req) {
  if (!isEngineer(req)) throw refuse(401, 'Engineer view is locked.');
  const r = await sendRoutes([[body.out, body.src]], body.sure === true, ', by an Engineer');
  if (r.skipped.length) throw refuse(423, 'That output is locked on the router, so it was left alone.');
}
// What a team may change in a space set for live changes: its own screens, to its own sources, and nothing that feeds
// other equipment or has not been named yet
function teamMay(s, out, src) {
  return spaceDests(s).includes(out) && s.sources.includes(src) && !equipmentOn(out)
    && (mons.some(m => (m.feeds || []).includes(out)) || !disps.filter(d => d.feed === out).every(bareScreen));
}
// Applying a quick setting to the real router. Only its router part is sent: the switcher is never changed. An
// Engineer may apply any of them. A team may apply one for its own space where every change in it is one the team
// could make by hand.
async function applyPreset(body, req) {
  const s = (spaces || []).find(x => x.id === body.space), m = s && Array.isArray(s.modes) ? s.modes[body.mode] : null;
  if (!s || !m || !Number.isInteger(body.mode)) throw refuse(404, 'That quick setting is not saved any more.');
  const pairs = (Array.isArray(m.set) ? m.set : []).filter(e => Array.isArray(e) && e[0] === 'rtr').map(e => [e[1], e[2]]);
  const naming = ', applying "' + m.name + '" in "' + s.name + '"';
  if (isEngineer(req)) return sendRoutes(pairs, body.sure === true, ', by an Engineer' + naming);
  if (!s.live) throw refuse(403, 'Live changes are not turned on for that space.');
  let who = '';
  if (teams.some(t => t.spaces.includes(s.id))) {
    const td = teamDevice(body.team, body.token, true);
    if (!td || !td.t.spaces.includes(s.id)) throw refuse(403, 'Enter a team PIN that includes this space first.');
    who = ', by the team "' + td.t.name + '"';
  }
  if (core.router && rtr.up && pairs.some(p => rtr.route[p[0]] !== p[1] && !teamMay(s, p[0], p[1]))) throw refuse(403, 'That quick setting changes something that cannot be changed from here. An Engineer can apply it.');
  return sendRoutes(pairs, false, who + naming);
}
// The one way a volunteer changes a route. Everything is checked here, on the server, whatever the page offered.
async function liveRoute(body, req) {
  if (body.space == null) return engineerRoute(body, req);
  const s = (spaces || []).find(x => x.id === body.space), out = body.out, src = body.src;
  if (!s || !s.live) throw refuse(403, 'Live changes are not turned on for that space.');
  if (!Number.isInteger(out) || !spaceDests(s).includes(out)) throw refuse(403, 'That screen is not in this space.');
  if (!Number.isInteger(src) || !s.sources.includes(src)) throw refuse(403, 'That source is not one an Engineer has allowed for this space.');
  if (!core.router) throw refuse(503, 'There is no main router, so nothing was changed.');
  if (!rtr.up) throw refuse(503, 'The router is not answering, so nothing was changed.');
  if (out >= rtr.outL.length || src >= rtr.inL.length) throw refuse(422, 'The router has no such port.');
  const eq = equipmentOn(out);
  if (eq) throw refuse(403, 'That router output feeds ' + eq + ', so it cannot be changed here.');
  if (rtr.lock[out]) throw refuse(423, 'That output is locked on the router, so it was left alone.');
  // A space that belongs to a team is changed only by that team, or by an Engineer. One that belongs to none is
  // open to anyone who can reach the page, which is what the Spaces page tells the Engineer.
  let who = isEngineer(req) ? ', by an Engineer' : '';
  if (!who && teams.some(t => t.spaces.includes(s.id))) {
    const td = teamDevice(body.team, body.token, true);
    if (!td || !td.t.spaces.includes(s.id)) throw refuse(403, 'Enter a team PIN that includes this space first.');
    who = ', by the team "' + td.t.name + '"';
  }
  // An output that was only listed in an older setup may not be a screen at all. Until an Engineer has said what it is,
  // it is shown and not changed.
  if (!mons.some(m => (m.feeds || []).includes(out)) && disps.filter(d => d.feed === out).every(bareScreen)) throw refuse(403, 'That screen was carried over from an older setup and has not been named yet. An Engineer names it on the Devices page first.');
  const was = rtr.route[out];
  if (was === src) return;
  await rtr.setRoute(out, src).catch(e => { throw refuse(502, e.message); });
  log('Live change in "' + s.name + '": router output ' + (out + 1) + ' went from input ' + (was + 1) + ' to input ' + (src + 1) + who + '.');
}
// Taking the main router or the main switcher out of the app. Nothing is sent to the device: the app stops listening
// to it and forgets what was recorded against its ports, because those port numbers mean nothing without it. The files
// as they were are first backed up, so it can be undone with Put back under Backups.
function removeCore(which) {
  const isR = which === 'rtr', word = isR ? 'router' : 'switcher';
  if (isR ? !core.router : !core.switcher) throw new Error('There is no main ' + word + ' to remove.');
  const dir = path.join(DATA, makeBackup('before-removing-main-' + word));
  // The cables between the two need both ends
  venue.ties = { toSwitcher: [], toRouter: [] };
  const names = venue.niceNames && typeof venue.niceNames === 'object' ? venue.niceNames : null;
  // A quick setting is a list of routes on the router and the switcher. The part that was on this device goes.
  if (Array.isArray(spaces)) spaces.forEach(sp => { sp.modes = (sp.modes || []).map(m => ({ ...m, set: m.set.filter(e => e[0] !== which) })).filter(m => m.set.length); });
  labelHistory = labelHistory.filter(h => (h.dev || 'rtr') !== which);
  if (isR) {
    rtr.stop(); core.router = null; rtr = absentHub();
    // Everything recorded as a router port number
    venue.links = [];
    decks.forEach(d => { d.feed = null; d.returns = []; });
    convs.forEach(c => { c.feeds = []; c.returns = []; });
    mons.forEach(m => { m.feeds = []; });
    encs.forEach(e => { e.feed = null; });
    ndis.forEach(n => { n.feed = null; });
    disps.forEach(d => { d.feed = null; });
    ports = cleanPorts({ sw: ports.sw, rooms: ports.rooms });
    panels = cleanPanels(panels.map(p => ({ ...p, normal: undefined, jacks: p.jacks.map(j => ({ label: j.label, to: j.to, none: j.none })) })));
    if (Array.isArray(spaces)) spaces.forEach(sp => { sp.order = []; sp.sources = []; sp.live = false; });
    normal = null;
    venue.common = [];
    if (names) { names.out = {}; names.src = {}; }
    if (venue.places) delete venue.places.rtr;
  } else {
    sw.stop(); core.switcher = null; sw = absentHub(); mix = null; mixUp = false;
    atem.disconnect().catch(() => {});
    ports = cleanPorts({ plates: ports.plates, rtr: ports.rtr, rooms: ports.rooms });
    if (normal) normal = { ...normal, SR: [] };
    if (names) names.mix = {};
    if (venue.places) delete venue.places.sw;
    // A screen recorded on one of its outputs has nothing feeding it now
    disps.forEach(d => { if (/^sw\|/.test(d.from || '')) d.from = null; });
  }
  saveDecks(); saveConvs(); saveMons(); saveNdis(); saveEncs(); saveDisps(); saveVenue();
  writeFile(PORTS_FILE, JSON.stringify(ports, null, 1));
  writeFile(PANELS_FILE, JSON.stringify(panels, null, 1));
  writeFile(LABELS_FILE, JSON.stringify(labelHistory, null, 1));
  if (Array.isArray(spaces)) writeFile(SPACES_FILE, JSON.stringify(spaces, null, 1));
  if (normal) writeFile(NORMAL_FILE, JSON.stringify(normal)); else { try { fs.unlinkSync(NORMAL_FILE); } catch (e) {} }
  log('An engineer removed the main ' + word + ' from the app. Nothing was sent to it. The files as they were are in ' + dir + '.');
}
// ---------- every device has inputs and outputs ----------
// The devices and what is recorded about their cabling, in the form device-kinds.js reads. From it come the devices
// with their kinds, and every cable in the one shape, whichever older field it is kept in.
function shape() {
  const st = x => ({ ...x.st, id: x.id, place: x.place });
  return { has: { rtr: !!core.router, sw: !!core.switcher }, places: venue.places, rtr, sw,
    rooms: rooms.map(r => ({ id: r.id, place: r.place, model: r.st.model, name: r.st.name, inL: r.st.inL, outL: r.st.outL, route: r.st.route })),
    decks: decks.map(d => ({ ...st(d), feed: d.feed, returns: d.returns })), convs: convs.map(c => ({ ...st(c), feeds: c.feeds, returns: c.returns })),
    mons: mons.map(m => ({ ...st(m), feeds: m.feeds })), encs: encs.map(e => ({ ...st(e), feed: e.feed })),
    ndis: ndis.map(n => ({ ...st(n), name: n.name, feed: n.feed })), disps: disps.map(d => ({ ...st(d), kind: d.kind, name: d.name, ip: d.ip, from: d.from, feed: d.feed })),
    ties: venue.ties, links: venue.links, roomLinks: venue.roomLinks, cables: venue.cables };
}
const cablesNow = () => Kinds.cables(shape());
// A device in a sentence: "the router", "the Chapel switcher", "the recorder REC-A"
function devSay(v) {
  if (typeof v === 'string') v = Kinds.devices(shape()).find(x => x.id === v);
  if (!v) return 'a device that is no longer in the app';
  if (v.id === 'rtr') return 'the router';
  if (v.id === 'sw') return 'the switcher';
  if (v.role === 'Room switcher') return 'the ' + v.place + ' switcher';
  const word = v.k.word.toLowerCase(), name = v.k.name(v.d);
  return name.toLowerCase() === word ? 'the ' + word + (v.place ? ' in ' + v.place : '') : 'the ' + word + ' ' + name;
}
// A list of router outputs kept in the order of a device's inputs. An input with no cable is a gap, kept as null,
// so the inputs after it stay where they are; gaps at the end are dropped.
function slotSet(list, i, v) {
  while (list.length < i) list.push(null);
  list[i] = v;
  while (list.length && list[list.length - 1] === null) list.pop();
}
// Takes away whatever is recorded as plugged into one input, wherever that record is kept. An input whose number is
// not known (a building feed to a room switcher, before its input is chosen) is found by the output it comes from.
function cableDrop(to, from) {
  const T = to.dev, i = to.in;
  if (i === null) {
    if (!from) return;
    venue.cables = venue.cables.filter(c => !(c.to.dev === T && c.to.in === null && c.from.dev === from.dev && c.from.out === from.out));
    if (from.dev === 'rtr') venue.links = venue.links.filter(l => !(l.room === T && l.input == null && l.rtrOut === from.out));
    return;
  }
  venue.cables = venue.cables.filter(c => !(c.to.dev === T && c.to.in === i));
  const t = tieLists();
  if (T === 'rtr') {
    if (t.back.some(p => p[1] === i)) venue.ties = { toSwitcher: t.to, toRouter: t.back.filter(p => p[1] !== i) };
    decks.forEach(d => { d.returns = d.returns.filter(p => p !== i); });
    convs.forEach(c => { c.returns = c.returns.filter(p => p !== i); });
  } else if (T === 'sw') {
    if (t.to.some(p => p[1] === i)) venue.ties = { toSwitcher: t.to.filter(p => p[1] !== i), toRouter: t.back };
  } else if (rooms.some(r => r.id === T)) {
    venue.links = venue.links.filter(l => !(l.room === T && l.input === i));
    venue.roomLinks = venue.roomLinks.filter(l => !(l.to === T && l.input === i));
  } else {
    const one = [decks, encs, ndis].map(l => l.find(x => x.id === T)).find(Boolean), many = convs.find(x => x.id === T) || mons.find(x => x.id === T), dp = disps.find(x => x.id === T);
    if (one && i === 0) one.feed = null;
    if (many && i < many.feeds.length) slotSet(many.feeds, i, null);
    if (dp && i === 0) { dp.feed = null; dp.from = null; }
  }
}
// Records one cable: from an output of one device to an input of another. An input takes one cable, so whatever was
// recorded there is replaced. An output is one cable too, so one that already goes somewhere is refused unless the
// Engineer says to move it. The cable is kept in the older field where there is one for it, so that everything that
// reads those fields (the spaces, the live changes, the pages about router ports) sees it; otherwise in venue.cables.
function cableSet(body) {
  const end = (e, key) => {
    if (!e || typeof e.dev !== 'string') throw refuse(422, 'Choose both ends of the cable.');
    const n = e[key] === null || e[key] === undefined || e[key] === '' ? null : +e[key];
    if (n !== null && !(Number.isInteger(n) && n >= 0 && n < 10000)) throw refuse(422, 'Choose both ends of the cable.');
    return { dev: e.dev, n };
  };
  const rm = body.action === 'cable-rm';
  const g = end(body.to, 'in'), f = rm && !body.from ? { dev: g.dev, n: null } : end(body.from, 'out');
  const all = Kinds.devices(shape()), a = all.find(v => v.id === f.dev), b = all.find(v => v.id === g.dev);
  if (!a || !b) throw refuse(422, 'That device is no longer in the list.');
  const from = { dev: a.id, out: f.n }, to = { dev: b.id, in: g.n };
  if (rm) { cableDrop(to, from.out === null ? null : from); return; }
  if (from.out === null || to.in === null) throw refuse(422, 'Choose both ends of the cable.');
  if (from.dev === to.dev) throw refuse(422, 'A cable goes from one device to another. Choose a different device for the other end.');
  let list = cablesNow();
  // Every socket the device could have, not only the ones in use: a device that does not list its own is given up to eight
  const outs = a.k.outs(a.d, 7), ins = b.k.ins(b.d, 7);
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1);
  if (!outs.length) throw refuse(422, cap(devSay(a)) + ' has no output to plug a cable into' + (a.k.ins(a.d, 0).length ? '.' : ', or has not reported its ports yet.'));
  if (!ins.length) throw refuse(422, cap(devSay(b)) + ' has no input to plug a cable into' + (b.k.outs(b.d, 0).length ? '.' : ', or has not reported its ports yet.'));
  if (from.out >= outs.length) throw refuse(422, cap(devSay(a)) + ' has no such output.');
  if (to.in >= ins.length) throw refuse(422, cap(devSay(b)) + ' has no such input.');
  if (list.some(c => c.from.dev === from.dev && c.from.out === from.out && c.to.dev === to.dev && c.to.in === to.in)) return;
  // The output: one cable, to one place
  if (from.dev === 'rtr') claimOut(from.out, to.dev, body.move);
  const taken = list.filter(c => c.from.dev === from.dev && c.from.out === from.out && !(c.to.dev === to.dev && c.to.in === to.in));
  if (taken.length && from.dev !== 'rtr' && body.move !== true) throw refuse(409, cap(devSay(a)) + ', output ' + (from.out + 1) + ', is already recorded as going to ' + taken.map(c => devSay(c.to.dev)).join(' and ') + '. An output is one cable, so it goes to one place.');
  if (from.dev !== 'rtr') taken.forEach(c => cableDrop(c.to, c.from));
  // The input: whatever was plugged into it is unplugged
  cableDrop(to);
  const F = from.dev, T = to.dev, o = from.out, i = to.in, t = tieLists(), isRoom = id => rooms.some(r => r.id === id);
  const find = (lists, id) => lists.map(l => l.find(x => x.id === id)).find(Boolean);
  const dp = disps.find(x => x.id === T);
  let kept = false;
  if (F === 'rtr') {
    const one = find([decks, encs, ndis], T), many = find([convs, mons], T);
    if (T === 'sw') { venue.ties = { toSwitcher: t.to.filter(p => p[0] !== o).concat([[o, i]]).sort((x, y) => x[0] - y[0]), toRouter: t.back }; kept = true; }
    else if (isRoom(T) && !venue.links.some(l => l.room === T)) { venue.links.push({ room: T, rtrOut: o, input: i }); kept = true; }
    else if (one && i === 0) { one.feed = o; kept = true; }
    else if (many) { slotSet(many.feeds, i, o); kept = true; }
    else if (dp) { dp.feed = o; dp.from = null; kept = true; }
  } else if (T === 'rtr') {
    const back = find([decks, convs], F);
    if (F === 'sw') { venue.ties = { toSwitcher: t.to, toRouter: t.back.concat([[o, i]]).sort((x, y) => x[1] - y[1]) }; kept = true; }
    // A recorder's or a converter's outputs all carry the same picture, so they are kept in the order they were recorded
    else if (back && o <= back.returns.length) { back.returns.splice(o, 0, i); kept = true; }
  } else if (dp) {
    const numbered = F === 'sw' || isRoom(F);
    if (numbered || (o === 0 && find([ndis, decks, convs], F))) { dp.from = numbered ? F + '|' + o : F; dp.feed = null; kept = true; }
  } else if (isRoom(F) && isRoom(T)) { venue.roomLinks.push({ from: F, out: o, to: T, input: i }); kept = true; }
  if (!kept) { if (dp) { dp.feed = null; dp.from = null; } venue.cables.push({ from, to }); }
}
// Whether a screen's recorded source still names a device in the app, and an output that device has
function fromOk(from) {
  if (typeof from !== 'string' || !from) return false;
  const [id, o] = from.split('|'), n = o === undefined ? null : +o;
  if (id === 'sw') return !!core.switcher && Number.isInteger(n) && n >= 0 && n < sw.outL.length;
  const room = rooms.find(r => r.id === id);
  if (room) return Number.isInteger(n) && n >= 0 && n < ((room.st && room.st.outL) || room.outL || []).length;
  return n === null && (ndis.some(x => x.id === id) || decks.some(x => x.id === id) || convs.some(x => x.id === id));
}
async function deviceChange(body) {
  const place = String(body.place || '').trim().slice(0, 60);
  if (body.action === 'remove' && (body.id === 'rtr' || body.id === 'sw')) {
    if (body.confirm !== true) throw new Error('Confirm that the main ' + (body.id === 'rtr' ? 'router' : 'switcher') + ' is to be removed.');
    removeCore(body.id);
    lastBody = ''; changed();
    return;
  }
  // A cable between any two devices, recorded or taken away
  if (body.action === 'cable' || body.action === 'cable-rm') {
    cableSet(body);
    saveDecks(); saveConvs(); saveMons(); saveNdis(); saveEncs(); saveDisps(); saveVenue();
    lastBody = ''; changed();
    return;
  }
  // NDI converters: their place, the name you give them (they report none without signing in), and removing them
  const nd = ndis.find(x => x.id === body.id);
  if (nd && body.action === 'remove') { disps.forEach(d => { if (d.from === nd.id) d.from = null; }); saveDisps(); }
  if (nd && (body.action === 'place' || body.action === 'ndi-name' || body.action === 'ndi-feed' || body.action === 'remove')) {
    if (body.action === 'place') { if (!place) throw new Error('Enter where the device is.'); nd.place = place; }
    else if (body.action === 'ndi-feed') {
      const f = body.feed === null || body.feed === '' || body.feed === undefined ? null : +body.feed;
      if (f !== null && !(Number.isInteger(f) && f >= 0 && f < 1000)) throw new Error('Choose a router output.');
      if (f !== null) claimOut(f, nd.id, body.move);
      nd.feed = f;
    }
    else if (body.action === 'ndi-name') nd.name = String(body.name || '').trim().slice(0, 60);
    else { nd.st.stop(); ndis = ndis.filter(x => x !== nd); }
    saveNdis(); saveVenue(); lastBody = ''; changed();
    return;
  }
  if (body.action === 'place') {
    if (!place) throw new Error('Enter where the device is.');
    const dk = decks.find(x => x.id === body.id);
    if (body.id === 'rtr' || body.id === 'sw') venue.places[body.id] = place;
    else if (dk) { dk.place = place; saveDecks(); }
    else if (convs.some(x => x.id === body.id)) { convs.find(x => x.id === body.id).place = place; saveConvs(); }
    else if (mons.some(x => x.id === body.id)) { mons.find(x => x.id === body.id).place = place; saveMons(); }
    else if (encs.some(x => x.id === body.id)) { encs.find(x => x.id === body.id).place = place; saveEncs(); }
    else if (disps.some(x => x.id === body.id)) { disps.find(x => x.id === body.id).place = place; saveDisps(); }
    else { const r = rooms.find(x => x.id === body.id); if (!r) throw new Error('That device is no longer in the list.'); r.place = place; venue.rooms.find(x => x.id === r.id).place = place; }
  } else if (body.action === 'deck-reboot') {
    // Restarting a recorder stops whatever it is recording. The page asks first, and asks again in stronger words
    // when it is recording; this is the backstop, judged on what the recorder says at this moment.
    const dk = decks.find(x => x.id === body.id);
    if (!dk) throw new Error('That recorder is no longer in the list.');
    if (!authCfg) throw new Error('Set an Engineer PIN before restarting a device, so that only someone who has entered it can.');
    const recording = dk.st.status === 'record';
    if (recording && body.recording !== true) throw new Error((dk.st.name || 'The recorder') + ' is recording. Restarting it stops the recording. Confirm that on the Devices page to go ahead.');
    dk.st.reboot();
    log('Restart sent to recorder ' + (dk.st.name || dk.id) + (recording ? ' while it was recording.' : '.'));
    return;
  } else if (body.action === 'enc-feed') {
    const en = encs.find(x => x.id === body.id);
    if (!en) throw new Error('That encoder is no longer in the list.');
    const port = body.port === null || body.port === '' || body.port === undefined ? null : +body.port;
    if (port !== null && !(Number.isInteger(port) && port >= 0 && port < 1000)) throw new Error('Choose a router output.');
    if (port !== null) claimOut(port, en.id, body.move);
    en.feed = port;
    saveEncs();
  } else if (body.action === 'screen-add') {
    // A screen that is not on the network: an LED wall, a projector, a TV. It is recorded so a path has an end.
    const name = String(body.name || '').trim().slice(0, 60);
    if (!SCREEN_KINDS.includes(body.kind)) throw new Error('Choose what kind of screen it is.');
    if (!name) throw new Error('Enter a name for the screen.');
    if (!place) throw new Error('Enter where the screen is.');
    let n = 1; while (disps.some(x => x.id === 'disp-' + n)) n++;
    disps.push({ id: 'disp-' + n, kind: body.kind, place, name, ip: '', from: null, feed: null, st: unwatched() });
    saveDisps();
  } else if (body.action === 'disp-src' || body.action === 'disp-name' || body.action === 'disp-kind') {
    const dp = disps.find(x => x.id === body.id);
    if (!dp) throw new Error('That screen is no longer in the list.');
    if (body.action === 'disp-kind') { if (!SCREEN_KINDS.includes(body.kind)) throw new Error('Choose what kind of screen it is.'); dp.kind = body.kind; }
    else if (body.action === 'disp-name') {
      const nm = String(body.name || '').trim().slice(0, 60);
      // A screen that is not on the network has no name of its own to fall back on
      if (!nm && !dp.ip) throw new Error('Enter a name for the screen.');
      dp.name = nm;
    }
    else {
      // What is plugged into the display: an output of any device in the app, or nothing recorded. A router output is
      // kept as a number in feed. Anything else is kept in from: a device's id, with the number of its output after a
      // bar when the device has numbered outputs, as in "sw|1".
      const m = /^(ndi|out|dev):(.+)$/.exec(String(body.src || ''));
      if (!m) { dp.from = null; dp.feed = null; }
      else if (m[1] === 'dev') {
        if (!fromOk(m[2])) throw new Error('That device or output is no longer in the list.');
        dp.from = m[2]; dp.feed = null;
      }
      else if (m[1] === 'ndi') {
        if (!ndis.some(n => n.id === m[2])) throw new Error('That decoder is no longer in the list.');
        dp.from = m[2]; dp.feed = null;
      } else {
        const port = +m[2];
        if (!(Number.isInteger(port) && port >= 0 && port < 1000)) throw new Error('Choose a router output.');
        claimOut(port, dp.id, body.move);
        dp.feed = port; dp.from = null;
      }
    }
    saveDisps();
  } else if (body.action === 'remove' && disps.some(x => x.id === body.id)) {
    const dp = disps.find(x => x.id === body.id);
    dp.st.stop();
    disps = disps.filter(x => x !== dp);
    saveDisps();
  } else if (body.action === 'remove' && encs.some(x => x.id === body.id)) {
    const en = encs.find(x => x.id === body.id);
    en.st.stop();
    encs = encs.filter(x => x !== en);
    saveEncs();
  } else if (body.action === 'deck-feed' || body.action === 'deck-ret-add' || body.action === 'deck-ret-rm') {
    const dk = decks.find(x => x.id === body.id);
    if (!dk) throw new Error('That recorder is no longer in the list.');
    const port = body.port === null || body.port === '' ? null : +body.port;
    if (port !== null && !(Number.isInteger(port) && port >= 0 && port < 1000)) throw new Error('Choose a router port.');
    if (body.action === 'deck-feed') { if (port !== null) claimOut(port, dk.id, body.move); dk.feed = port; }
    else if (port === null) throw new Error('Choose a router port.');
    else if (body.action === 'deck-ret-add') { if (!dk.returns.includes(port)) dk.returns.push(port); }
    else dk.returns = dk.returns.filter(x => x !== port);
    saveDecks();
  } else if (body.action === 'mon-link') {
    const mn = mons.find(x => x.id === body.id), port = +body.port;
    if (!mn) throw new Error('That monitor is no longer in the list.');
    if (!(Number.isInteger(port) && port >= 0 && port < 1000)) throw new Error('Choose a router port.');
    // One output can be cabled to more than one input of a monitor, so it may be listed more than once. A removal names
    // the input it is taken from; without that, the last input on that output goes.
    if (body.op === 'rm') {
      const at = Number.isInteger(body.idx) && mn.feeds[body.idx] === port ? body.idx : mn.feeds.lastIndexOf(port);
      if (at >= 0) mn.feeds.splice(at, 1);
    } else if (mn.feeds.length >= 8) throw new Error('A monitor can have up to 8 inputs recorded.');
    else { claimOut(port, mn.id, body.move); mn.feeds.push(port); }
    saveMons();
  } else if (body.action === 'remove' && mons.some(x => x.id === body.id)) {
    const mn = mons.find(x => x.id === body.id);
    mn.st.stop();
    mons = mons.filter(x => x !== mn);
    saveMons();
  } else if (body.action === 'conv-link') {
    const cv = convs.find(x => x.id === body.id), list = body.list === 'feeds' ? 'feeds' : 'returns', port = +body.port;
    if (!cv) throw new Error('That converter is no longer in the list.');
    if (!(Number.isInteger(port) && port >= 0 && port < 1000)) throw new Error('Choose a router port.');
    if (body.op === 'rm') cv[list] = cv[list].filter(x => x !== port);
    else if (!cv[list].includes(port)) { if (list === 'feeds') claimOut(port, cv.id, body.move); cv[list].push(port); }
    saveConvs();
  } else if (body.action === 'remove' && convs.some(x => x.id === body.id)) {
    const cv = convs.find(x => x.id === body.id);
    cv.st.stop();
    convs = convs.filter(x => x !== cv);
    saveConvs();
  } else if (body.action === 'remove' && decks.some(x => x.id === body.id)) {
    const dk = decks.find(x => x.id === body.id);
    dk.st.stop();
    decks = decks.filter(x => x !== dk);
    saveDecks();
  } else if (body.action === 'tie-add' || body.action === 'tie-rm' || body.action === 'tie-fill') {
    if (!core.router || !core.switcher) throw new Error('A cable between the router and the switcher needs both to be in the app.');
    // The cables between the router and the switcher. "to" is router output to switcher input; "back" is switcher
    // output to router input. Each is recorded one cable at a time; tie-fill records the first so many in port order,
    // which is how most are built, and is only ever done because an Engineer chose it.
    const to = body.dir === 'to', t = tieLists(), list = (to ? t.to : t.back).slice();
    if (!to && body.dir !== 'back') throw new Error('Choose which way the cable runs.');
    const int = (v, max) => Number.isInteger(v) && v >= 0 && v < max;
    let next;
    if (body.action === 'tie-fill') {
      const n = +body.n;
      if (!Number.isInteger(n) || n < 0 || n > 400) throw new Error('Enter how many cables there are.');
      next = Array.from({ length: n }, (_, i) => (to ? [i, i + 1] : [i, i]));
      if (to) for (let i = 0; i < n; i++) claimOut(i, 'sw', body.move);
    } else if (body.action === 'tie-rm') {
      const port = +body.port;
      next = list.filter(p => p[to ? 0 : 1] !== port);
    } else {
      const a = +body.a, b = +body.b;
      // a is the port the cable leaves, b the port it arrives on
      if (!int(a, 1000) || !int(b, 10000) || (to && b < 1)) throw new Error('Choose both ends of the cable.');
      if (to) claimOut(a, 'sw', body.move);
      next = list.filter(p => p[0] !== a && p[1] !== b);
      next.push([a, b]);
      next.sort((x, y) => x[to ? 0 : 1] - y[to ? 0 : 1]);
    }
    venue.ties = { toSwitcher: to ? next : t.to, toRouter: to ? t.back : next };
  } else if (body.action === 'room-link') {
    // Which router output feeds a room's switcher, and which of its inputs that lands on
    const r = rooms.find(x => x.id === body.id);
    if (!r) throw new Error('That device is no longer in the list.');
    const port = v => (v === null || v === '' || v === undefined ? null : +v);
    const out = port(body.rtrOut), inp = port(body.input);
    if (out !== null && !(Number.isInteger(out) && out >= 0 && out < 1000)) throw new Error('Choose a router output.');
    if (inp !== null && !(Number.isInteger(inp) && inp >= 0 && inp < 1000)) throw new Error('Choose a switcher input.');
    if (out !== null) claimOut(out, r.id, body.move);
    const at = venue.links.findIndex(l => l.room === r.id);
    if (out === null) { if (at >= 0) venue.links.splice(at, 1); }
    else if (at >= 0) venue.links[at] = { room: r.id, rtrOut: out, input: inp };
    else venue.links.push({ room: r.id, rtrOut: out, input: inp });
  } else if (body.action === 'room-feed') {
    // One room switcher cabled into another: which output of one goes to which input of this one. An input has one
    // cable, so setting it replaces what was there; "from" left empty takes the link away.
    const r = rooms.find(x => x.id === body.id);
    if (!r) throw new Error('That device is no longer in the list.');
    const inp = +body.input;
    if (body.input === null || body.input === '' || !(Number.isInteger(inp) && inp >= 0 && inp < 1000)) throw new Error('Choose a switcher input.');
    const rest = venue.roomLinks.filter(l => !(l.to === r.id && l.input === inp));
    if (body.from !== null && body.from !== undefined && body.from !== '') {
      const src = rooms.find(x => x.id === body.from), out = +body.out;
      if (!src || src === r) throw new Error('Choose another switcher.');
      if (body.out === null || body.out === '' || !(Number.isInteger(out) && out >= 0 && out < 1000)) throw new Error('Choose a switcher output.');
      rest.push({ from: src.id, out, to: r.id, input: inp });
    }
    venue.roomLinks = rest;
  } else if (body.action === 'remove') {
    const r = rooms.find(x => x.id === body.id);
    if (!r) throw new Error('That device is no longer in the list.');
    r.st.stop();
    if (r.atem) r.atem.disconnect().catch(() => {});
    rooms = rooms.filter(x => x !== r);
    venue.rooms = venue.rooms.filter(x => x.id !== r.id);
    venue.links = venue.links.filter(l => l.room !== r.id);
    venue.roomLinks = venue.roomLinks.filter(l => l.from !== r.id && l.to !== r.id);
    prefs.hideRooms = prefs.hideRooms.filter(x => x !== r.id);
  } else if (body.action === 'add') {
    const ip = String(body.ip || '').trim();
    if (!isPrivate(ip)) throw new Error('Enter an address on your own network, such as 10.0.0.20.');
    if (knownIps().includes(ip)) throw new Error('That device is already in the list.');
    if (body.role === 'ndi') {
      const m = await probeNdi(ip, 3000);
      if (!m.model) throw new Error('No Magewell converter answered at that address.');
      let n = 1; while (ndis.some(x => x.id === 'ndi-' + n)) n++;
      ndis.push({ id: 'ndi-' + n, place: place || '', name: String(body.name || '').trim().slice(0, 60), ip, st: WATCH.magewell(ip, changed) });
      saveNdis(); saveVenue(); lastBody = ''; changed();
      return;
    }
    if (body.role === 'disp') {
      const d = await probeDisp(ip, 3000);
      if (!d.isDisp) throw new Error('No Samsung display answered at that address.');
      let n = 1; while (disps.some(x => x.id === 'disp-' + n)) n++;
      disps.push({ id: 'disp-' + n, kind: 'display', place: place || '', name: String(body.name || '').trim().slice(0, 60), ip, from: null, feed: null, st: WATCH.screen(ip, changed, null, () => keepDisps()) });
      saveDisps(); saveVenue(); lastBody = ''; changed();
      return;
    }
    if (body.role === 'enc') {
      const e = await probeEnc(ip, 3000);
      if (!e.isEnc) throw new Error(e.model ? 'That address answered as ' + e.model + ', which is not a Streaming Encoder.' : 'No Streaming Encoder answered at that address.');
      let n = 1; while (encs.some(x => x.id === 'enc-' + n)) n++;
      encs.push({ id: 'enc-' + n, place: place || venue.places.rtr || '', ip, feed: null, st: WATCH.streamenc(ip, changed) });
      saveEncs(); saveVenue(); lastBody = ''; changed();
      return;
    }
    if (body.role === 'mon') {
      const m = await probeMon(ip, 2500);
      if (!m.model) throw new Error('No SmartView monitor answered at that address.');
      let n = 1; while (mons.some(x => x.id === 'mon-' + n)) n++;
      mons.push({ id: 'mon-' + n, place: place || '', ip, feeds: [], st: WATCH.smartview(ip, changed) });
      saveMons(); saveVenue(); lastBody = ''; changed();
      return;
    }
    if (body.role === 'conv') {
      const c = await probeConv(ip, 2500);
      if (!c.model) throw new Error('No Teranex converter answered at that address.');
      let n = 1; while (convs.some(x => x.id === 'conv-' + n)) n++;
      convs.push({ id: 'conv-' + n, place: place || venue.places.rtr || '', ip, feeds: [], returns: [], st: WATCH.teranex(ip, changed) });
      saveConvs(); saveVenue(); lastBody = ''; changed();
      return;
    }
    if (body.role === 'deck') {
      const d = await probeDeck(ip, 2500);
      if (!isDeck(d)) throw new Error(d.model ? 'That address answered as ' + d.model + ', which is not a HyperDeck recorder.' : 'No recorder answered at that address.');
      let n = 1; while (decks.some(x => x.id === 'rec-' + n)) n++;
      decks.push({ id: 'rec-' + n, place: place || venue.places.rtr || '', ip, feed: null, returns: [], st: WATCH.hyperdeck(ip, changed) });
      saveDecks(); saveVenue(); lastBody = ''; changed();
      return;
    }
    const found = await probe(ip, 2500);
    if (!found.present) throw new Error(found.answered ? 'Something answered at that address, but it is not a router or switcher.' : 'Nothing answered at that address.');
    // The main router or switcher: this adds one where there is none, and replaces the one there is
    if (body.role === 'router') { rtr.stop(); log('An engineer ' + (core.router ? 'replaced the main router with' : 'added a main router at') + ' ' + ip + '.'); core.router = ip; rtr = WATCH.videohub(ip, changed); if (place) venue.places.rtr = place; }
    else if (body.role === 'switcher') {
      const had = !!core.switcher;
      log('An engineer ' + (had ? 'replaced the main switcher with' : 'added a main switcher at') + ' ' + ip + '.');
      sw.stop(); core.switcher = ip; sw = WATCH.atem(ip, changed); mix = null; mixUp = false; if (place) venue.places.sw = place;
      (had ? atem.disconnect().catch(() => {}) : Promise.resolve()).then(() => atem.connect(String(ip).split(':')[0]));
    } else {
      if (!place) throw new Error('Enter where the device is.');
      const base = 'room-' + (place.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'device');
      let id = base, n = 2;
      while (rooms.some(x => x.id === id)) id = base + '-' + n++;
      venue.rooms.push({ id, place, ip });
      rooms.push({ id, place, ip, st: WATCH.videohub(ip, changed) });
    }
  } else throw new Error('Unknown request.');
  saveVenue();
  lastBody = '';
  changed();
}

// Starting over. An Engineer clears what the app has recorded, at one of three levels. Every data file is first copied
// into a dated folder beside the others, so a reset can be undone by copying them back. Nothing is sent to any device:
// a reset only forgets what was recorded here.
//   spaces   the spaces, teams, quick settings, Normal service and floor plan pins
//   records  those, and every device but the main router and switcher (where there are any), the ties, cabling, ports, plates, patch panels,
//            the floor plan and the label history
//   factory  everything, including the two main addresses and the Engineer PIN: the app opens as a new install
const RESET_LEVELS = ['spaces', 'records', 'factory'];
// Backups. A backup is a folder beside the data files holding a copy of every one of them, named for when and why it
// was made. An Engineer makes one with a button, the app makes one on a schedule, and one is always made before a reset
// or a restore. Scheduled backups keep only the newest few; the others stay until an Engineer deletes them.
const dataFiles = () => [VENUE_FILE, MW_FILE, FLOOR_FILE, FLOOR_IMG, SPACES_FILE, PREFS_FILE, AUTH_FILE, TEAMS_FILE, TEAM_DEVICES_FILE, PORTS_FILE, PANELS_FILE, LABELS_FILE, NORMAL_FILE];
const BACKUP_NAME = /^backup-(\d{4}-\d\d-\d\d)-(\d\d)-(\d\d)-(\d\d)(?:-\d+)?-(manual|scheduled|before-reset|before-restore|before-removing-main-router|before-removing-main-switcher)$/;
function makeBackup(why) {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  let name = 'backup-' + stamp + '-' + why;
  for (let i = 2; fs.existsSync(path.join(DATA, name)); i++) name = 'backup-' + stamp + '-' + i + '-' + why;
  const dir = path.join(DATA, name);
  fs.mkdirSync(dir, { recursive: true });
  // The copy is checked. If one file did not copy whole, the caller goes no further.
  for (const file of dataFiles()) {
    if (!fs.existsSync(file)) continue;
    const to = path.join(dir, path.basename(file));
    fs.copyFileSync(file, to);
    if (fs.statSync(to).size !== fs.statSync(file).size) throw new Error('The backup could not be made, so nothing was changed.');
  }
  return name;
}
// What a backup holds, read from its own files, so the list can say more than a date
function backupInfo(name) {
  const m = BACKUP_NAME.exec(name);
  if (!m) return null;
  const dir = path.join(DATA, name), read = file => { try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (e) { return null; } };
  let files = [];
  try { if (!fs.statSync(dir).isDirectory()) return null; files = fs.readdirSync(dir); } catch (e) { return null; }
  const v = read('venue.json') || {}, sp = read('spaces.json'), tm = read('teams.json');
  const count = k => (Array.isArray(v[k]) ? v[k].length : 0);
  return {
    name, why: m[5], at: m[1] + 'T' + m[2] + ':' + m[3] + ':' + m[4] + 'Z', files: files.length,
    main: !!(v.core && (v.core.router || v.core.switcher)),
    devices: ['rooms', 'decks', 'convs', 'mons', 'ndis', 'encs'].reduce((n, k) => n + count(k), 0) + (Array.isArray(v.disps) ? v.disps.filter(d => !(d.kind === 'other' && !d.ip && !d.name)).length : 0),
    spaces: Array.isArray(sp) ? sp.length : 0, teams: Array.isArray(tm) ? tm.length : 0, pin: files.includes('auth.json'),
  };
}
function listBackups() {
  let names = [];
  try { names = fs.readdirSync(DATA); } catch (e) {}
  return names.map(backupInfo).filter(Boolean).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.name < b.name ? 1 : -1));
}
const backupDir = name => {
  if (typeof name !== 'string' || !backupInfo(name)) throw new Error('That backup is not in the list any more.');
  return path.join(DATA, name);
};
function deleteBackup(name) { fs.rmSync(backupDir(name), { recursive: true, force: true }); log('Backup ' + name + ' was deleted.'); }
// The schedule. It has its own file, which is not part of a backup, so restoring an old setup does not change it.
const PLAN_FILE = dataFile('backup-plan.json');
let plan = { every: 'off', at: '03:00', day: 0, keep: 14, last: '' };
const cleanPlan = raw => ({
  every: ['off', 'daily', 'weekly'].includes(raw && raw.every) ? raw.every : 'off',
  at: raw && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.at) ? raw.at : '03:00',
  day: raw && Number.isInteger(raw.day) && raw.day >= 0 && raw.day <= 6 ? raw.day : 0,
  keep: raw && Number.isInteger(raw.keep) && raw.keep >= 1 && raw.keep <= 365 ? raw.keep : 14,
  last: raw && typeof raw.last === 'string' ? raw.last.slice(0, 40) : '',
});
try { plan = cleanPlan(JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'))); } catch (e) {}
const savePlan = () => writeFile(PLAN_FILE, JSON.stringify(plan));
// Only the newest scheduled backups are kept. Backups made by hand, or before a reset or a restore, are never removed here.
function pruneBackups() {
  listBackups().filter(b => b.why === 'scheduled').slice(plan.keep).forEach(b => { try { deleteBackup(b.name); } catch (e) {} });
}
// The latest time the schedule says a backup was due, at or before now, by the clock of the computer the app runs on
function lastDue(now) {
  const [h, m] = plan.at.split(':').map(Number), d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (plan.every === 'weekly') d.setDate(d.getDate() - ((d.getDay() - plan.day + 7) % 7));
  if (d > now) d.setDate(d.getDate() - (plan.every === 'weekly' ? 7 : 1));
  return d;
}
// True when every data file is the same as in the newest backup, so another copy would add nothing
function sameAsNewest() {
  const newest = listBackups()[0];
  if (!newest) return false;
  const dir = path.join(DATA, newest.name);
  return dataFiles().every(file => {
    const copy = path.join(dir, path.basename(file)), a = fs.existsSync(file), b = fs.existsSync(copy);
    return a === b && (!a || fs.readFileSync(file).equals(fs.readFileSync(copy)));
  });
}
function backupTick() {
  if (plan.every === 'off') return;
  const now = new Date(), due = lastDue(now);
  if (plan.last && new Date(plan.last) >= due) return;
  try {
    if (sameAsNewest()) log('Scheduled backup skipped: nothing has changed since the last backup.');
    else { const name = makeBackup('scheduled'); log('Scheduled backup made: ' + name + '.'); pruneBackups(); }
    plan.last = now.toISOString(); savePlan();
  } catch (e) { log('The scheduled backup could not be made: ' + e.message); }
}
const backupTimer = setInterval(backupTick, +process.env.VENUE_BACKUP_TICK_MS || 60000);
backupTimer.unref();
// Putting a backup back. The setup as it is now is backed up first. The Engineer PIN in use now is kept, so nobody is
// locked out by an old PIN; the backup's PIN comes back only when none is set now. Nothing is sent to any device.
function restoreBackup(name) {
  const from = backupDir(name), keepPin = fs.existsSync(AUTH_FILE);
  const before = makeBackup('before-restore');
  for (const file of dataFiles()) {
    if (keepPin && file === AUTH_FILE) continue;
    const copy = path.join(from, path.basename(file));
    if (fs.existsSync(copy)) fs.copyFileSync(copy, file);
    else { try { fs.unlinkSync(file); } catch (e) {} }
  }
  log('Backup ' + name + ' was put back. The setup as it was just before is in ' + path.join(DATA, before) + '. Starting again.');
  return before;
}
function startOver(level) {
  const name = makeBackup('before-reset'), dir = path.join(DATA, name);
  const drop = file => { try { fs.unlinkSync(file); } catch (e) {} };
  writeFile(SPACES_FILE, '[]');
  [TEAMS_FILE, TEAM_DEVICES_FILE, NORMAL_FILE].forEach(drop);
  if (fs.existsSync(FLOOR_FILE)) writeFile(FLOOR_FILE, JSON.stringify({ ...floor, pins: {}, v: (floor.v || 0) + 1 }));
  if (level !== 'spaces') {
    [MW_FILE, FLOOR_FILE, FLOOR_IMG, PORTS_FILE, PANELS_FILE, LABELS_FILE].forEach(drop);
    writeFile(VENUE_FILE, JSON.stringify({ core: { router: core.router, switcher: core.switcher } }, null, 2) + '\n');
    writeFile(PREFS_FILE, JSON.stringify({ ...prefs, hideRooms: [], roomNames: [] }));
  }
  if (level === 'factory') [VENUE_FILE, AUTH_FILE, PREFS_FILE, PLAN_FILE].forEach(drop);
  log('Start over (' + level + '): what was recorded has been cleared. The files as they were are in ' + dir + '. Starting again.');
  return name;
}
// After a reset the app starts again in a fresh process, the way first-time setup does, and this one only waits for it.
// From here this process must never write a file again: it still holds everything that was just cleared.
function restartFresh() {
  clearInterval(backupTimer);
  if (process.env.VENUE_RESTART === 'exit') { setTimeout(() => process.exit(0), 200); return; }
  for (const k of ['writeFileSync', 'copyFileSync', 'renameSync', 'unlinkSync', 'appendFileSync', 'mkdirSync']) fs[k] = () => {};
  const quiet = fn => { try { const p = fn(); if (p && p.catch) p.catch(() => {}); } catch (e) {} };
  quiet(() => rtr.stop()); quiet(() => sw.stop()); quiet(() => atem.disconnect());
  rooms.forEach(r => { quiet(() => r.st.stop()); quiet(() => r.atem && r.atem.disconnect()); });
  [decks, convs, mons, ndis, encs, disps].forEach(list => list.forEach(d => quiet(() => d.st.stop())));
  web.close(() => {
    const child = require('child_process').spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit' });
    child.on('exit', code => process.exit(code == null ? 1 : code));
    const stop = () => { child.kill(); };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  });
  if (web.closeAllConnections) setTimeout(() => web.closeAllConnections(), 500);
}
const web = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  // A POST sent by a page of another web site carries that site's address as its Origin. Only this app's own page may post.
  if (req.method === 'POST' && req.headers.origin && req.headers.origin.replace(/^https?:\/\//, '') !== req.headers.host) { res.writeHead(403); res.end('Bad request'); return; }
  if (((req.method === 'POST' && GUARDED.includes(url)) || url === '/scan') && !isEngineer(req)) { res.writeHead(401); res.end('Engineer view is locked.'); return; }
  if (url === '/events') {
    const eng = isEngineer(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    if (lastJson) res.write('data: ' + (eng ? lastJson : lastPublic) + '\n\n');
    clients.set(res, eng ? (sessionOf(req) || true) : false);
    req.on('close', () => clients.delete(res));
    return;
  }
  // What the tray icon reads: this version, whether a newer one is out, and where its installer is
  // What changed in this version and the ones before it. It is the same for everyone and says nothing about the venue.
  if (url === '/release-notes' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ version: VERSION, notes: RELEASE_NOTES }));
    return;
  }
  if (url === '/update' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ version: VERSION, off: !!prefs.noUpdateCheck || !UPDATE_URL || UPDATE_URL === 'off', ...update }));
    return;
  }
  // Ask GitHub now, at most once a minute whoever asks
  if (url === '/update/check' && req.method === 'POST') {
    const soon = Date.now() - updateAsked < 60000;
    updateAsked = soon ? updateAsked : Date.now();
    (soon ? Promise.resolve() : checkUpdate()).then(() => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ version: VERSION, off: !!prefs.noUpdateCheck || !UPDATE_URL || UPDATE_URL === 'off', ...update }));
    });
    return;
  }
  if (url === '/auth' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ pinSet: !!authCfg, ok: !!authCfg && !!sessionOf(req), open: !authCfg && isLocal(req) }));
    return;
  }
  if (url === '/auth/login' && req.method === 'POST') {
    readBody(req, 1024).then(buf => {
      const wait = Math.ceil((pinGuard(req).until - Date.now()) / 1000);
      if (wait > 0) { res.writeHead(429); res.end(`Too many wrong tries. Wait ${wait} seconds and try again.`); return; }
      const pin = (JSON.parse(buf.toString('utf8')) || {}).pin;
      if (pinMatches(pin)) { rightPin(pinGuard(req)); startSession(res); res.writeHead(204); res.end(); return; }
      wrongPin(pinGuard(req), 'PIN');
      res.writeHead(403); res.end('That PIN is not right.');
    }).catch(() => { res.writeHead(400); res.end('Bad request'); });
    return;
  }
  if (url === '/auth/logout' && req.method === 'POST') {
    const t = sessionOf(req); if (t) sessions.delete(t);
    clearCookie(res); res.writeHead(204); res.end();
    return;
  }
  if (url === '/auth/pin' && req.method === 'POST') {
    if (!isEngineer(req)) { res.writeHead(401); res.end('Engineer view is locked.'); return; }
    readBody(req, 1024).then(buf => {
      const pin = String((JSON.parse(buf.toString('utf8')) || {}).pin || '');
      if (pin && !/^\d{4,8}$/.test(pin)) { res.writeHead(422); res.end('Use 4 to 8 digits.'); return; }
      sessions.clear();
      log(pin ? 'The Engineer PIN was set or changed.' : 'The Engineer PIN was removed.');
      if (!pin) { authCfg = null; try { fs.unlinkSync(AUTH_FILE); } catch (e) {} clearCookie(res); }
      else {
        const salt = crypto.randomBytes(16).toString('hex');
        authCfg = { salt, hash: hashPin(pin, salt) };
        writeFile(AUTH_FILE, JSON.stringify(authCfg));
        startSession(res);
      }
      // Every open page drops back to the public feed; the one that set the PIN reconnects with its new session.
      for (const res2 of clients.keys()) clients.set(res2, false);
      res.writeHead(204); res.end();
      lastBody = ''; push();
    }).catch(() => { res.writeHead(400); res.end('Bad request'); });
    return;
  }
  if (url === '/normal' && req.method === 'POST') {
    // Normal service is what the router sends to each screen, and what the switcher sends back to it when there is one
    if (!core.router) { res.writeHead(422, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('There is no main router, so there are no routes to save as Normal service.'); return; }
    if (!rtr.up || !rtr.route.length || (core.switcher && (!sw.up || !sw.route.length))) { res.writeHead(503); res.end('Devices not connected'); return; }
    normal = { RR: rtr.route.slice(), SR: sw.route.slice(), saved: new Date().toISOString() };
    writeFile(NORMAL_FILE, JSON.stringify(normal));
    res.writeHead(204); res.end();
    push();
    return;
  }
  if (url === '/scan' && req.method === 'GET') {
    const asked = (new URL(req.url, 'http://x').searchParams.get('subnet') || '').trim().replace(/\.$/, '');
    const prefixes = asked ? [asked] : [...new Set(knownIps().map(ip => ip.split('.').slice(0, 3).join('.')))].slice(0, 3);
    if (!prefixes.length || prefixes.some(p => !isPrivate(p + '.1'))) { res.writeHead(400); res.end('Enter the first three numbers of a network of your own, such as 10.0.0'); return; }
    if (scanning) { res.writeHead(429); res.end('A search is already running. Wait for it to finish.'); return; }
    scanning = true;
    const jobs = [];
    const deckJobs = [], convJobs = [], monJobs = [], ndiJobs = [], encJobs = [], dispJobs = [];
    prefixes.forEach(p => { for (let i = 1; i < 255; i++) { jobs.push(probe(p + '.' + i, 1800)); deckJobs.push(probeDeck(p + '.' + i, 1800)); convJobs.push(probeConv(p + '.' + i, 1800)); monJobs.push(probeMon(p + '.' + i, 1800)); encJobs.push(probeEnc(p + '.' + i, 1800)); dispJobs.push(probeDisp(p + '.' + i, 1800)); ndiJobs.push(probeNdi(p + '.' + i, 2500)); } });
    Promise.all([Promise.all(jobs), Promise.all(deckJobs), Promise.all(convJobs), Promise.all(monJobs), Promise.all(ndiJobs), Promise.all(encJobs), Promise.all(dispJobs)]).then(([all, dks, cvs, mns, nds, ens, dps]) => {
      scanning = false;
      const known = knownIps();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        searched: prefixes,
        found: all.filter(d => d.present).map(d => ({ ip: d.ip, model: d.model, name: d.name, inputs: d.inputs, outputs: d.outputs, known: known.includes(d.ip) }))
          .concat(dks.filter(isDeck).map(d => ({ ip: d.ip, model: d.model, kind: 'deck', known: known.includes(d.ip) })))
          .concat(cvs.filter(c => c.model).map(c => ({ ip: c.ip, model: c.model, kind: 'conv', known: known.includes(c.ip) })))
          .concat(mns.filter(m => m.model).map(m => ({ ip: m.ip, model: m.model, name: m.name, kind: 'mon', known: known.includes(m.ip) })))
          .concat(nds.filter(n => n.model).map(n => ({ ip: n.ip, model: n.model, kind: 'ndi', known: known.includes(n.ip) })))
          .concat(ens.filter(e => e.isEnc).map(e => ({ ip: e.ip, model: e.model, name: e.name, kind: 'enc', known: known.includes(e.ip) })))
          .concat(dps.filter(d => d.isDisp).map(d => ({ ip: d.ip, model: d.model, name: d.name, kind: 'disp', known: known.includes(d.ip) }))),
        other: all.filter(d => d.answered && !d.present).length,
      }));
    });
    return;
  }
  if (url === '/devices' && req.method === 'POST') {
    readBody(req, 4096).then(buf => deviceChange(JSON.parse(buf.toString('utf8')) || {}))
      .then(() => { res.writeHead(204); res.end(); })
      .catch(e => { res.writeHead(e && e.status === 409 ? 409 : 422, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(e && e.message ? e.message : 'That did not work.'); });
    return;
  }
  if (url === '/route' && req.method === 'POST') {
    readBody(req, 1024).then(buf => liveRoute(JSON.parse(buf.toString('utf8')) || {}, req))
      .then(() => { res.writeHead(204); res.end(); })
      .catch(e => { res.writeHead(e.status || 400); res.end(e.status ? e.message : 'Bad request'); });
    return;
  }
  if (url === '/route-set' && req.method === 'POST') {
    readBody(req, 1024).then(buf => applyPreset(JSON.parse(buf.toString('utf8')) || {}, req))
      .then(r => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(r)); })
      .catch(e => { res.writeHead(e.status || 400); res.end(e.status ? e.message : 'Bad request'); });
    return;
  }
  if (url === '/teams' && req.method === 'POST') {
    readBody(req, 8 * 1024).then(buf => teamChange(JSON.parse(buf.toString('utf8')) || {}))
      .then(() => { res.writeHead(204); res.end(); lastBody = ''; push(); })
      .catch(e => { res.writeHead(e.status || 400); res.end(e.status ? e.message : 'Bad request'); });
    return;
  }
  // A volunteer enters a team's PIN. The answer is the team and a token for this device; nothing is kept here.
  if (url === '/team/enter' && req.method === 'POST') {
    readBody(req, 1024).then(buf => {
      const wait = Math.ceil((teamTries.until - Date.now()) / 1000);
      if (wait > 0) { res.writeHead(429); res.end('Too many wrong tries. Wait ' + wait + ' seconds and try again.'); return; }
      const pin = String((JSON.parse(buf.toString('utf8')) || {}).pin || ''), t = /^\d{4,8}$/.test(pin) ? teamByPin(pin) : null;
      if (!t) {
        wrongPin(teamTries, 'team PIN');
        res.writeHead(403); res.end('No team has that PIN.'); return;
      }
      rightPin(teamTries);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ id: t.id, name: t.name, token: newTeamDevice(t) }));
    }).catch(e => { res.writeHead(e.status || 400); res.end(e.status ? e.message : 'Bad request'); });
    return;
  }
  // A team device says it is still in use (touch), is leaving (leave), or asks to become a fixed device (stay), which
  // needs an Engineer: one signed in on that device, or the Engineer PIN typed there.
  if ((url === '/team/touch' || url === '/team/leave' || url === '/team/stay') && req.method === 'POST') {
    readBody(req, 1024).then(buf => {
      const b = JSON.parse(buf.toString('utf8')) || {}, td = teamDevice(b.team, b.token, url !== '/team/leave');
      if (!td) { res.writeHead(403); res.end('This device is locked. Enter the team PIN again.'); return; }
      if (url === '/team/leave') { teamDevices.delete(td.k); if (td.d.stay) saveTeamDevices(); }
      if (url === '/team/stay') {
        if (!isEngineer(req)) {
          if (!authCfg) { res.writeHead(403); res.end('Set an Engineer PIN first.'); return; }
          const wait = Math.ceil((pinGuard(req).until - Date.now()) / 1000);
          if (wait > 0) { res.writeHead(429); res.end('Too many wrong tries. Wait ' + wait + ' seconds and try again.'); return; }
          if (!pinMatches(b.pin)) {
            wrongPin(pinGuard(req), 'PIN');
            res.writeHead(403); res.end('That Engineer PIN is not right.'); return;
          }
          rightPin(pinGuard(req));
        }
        td.d.stay = b.stay !== false; saveTeamDevices();
        log('A device set to the team "' + td.t.name + '" was ' + (td.d.stay ? 'made a fixed device: it no longer locks when left alone.' : 'made an ordinary device again.'));
        lastBody = ''; push();
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ stay: url !== '/team/leave' && td.d.stay }));
    }).catch(() => { res.writeHead(400); res.end('Bad request'); });
    return;
  }
  if (url === '/auth/touch' && req.method === 'POST') { res.writeHead(authCfg && sessionOf(req) ? 204 : 401); res.end(); return; }
  if (url === '/spaces' && req.method === 'POST') {
    readBody(req, 256 * 1024).then(buf => {
      const was = spaces || [], next = cleanSpaces(JSON.parse(buf.toString('utf8')));
      // Nothing is kept against a main router or switcher that is not in the app
      next.forEach(sp => {
        if (!core.router) { sp.order = []; sp.sources = []; sp.live = false; }
        if (!core.router || !core.switcher) sp.modes = (sp.modes || []).map(m => ({ ...m, set: m.set.filter(e => (e[0] === 'rtr' ? core.router : core.switcher)) })).filter(m => m.set.length);
      });
      // A Space is a room, so a new name for it is a new name for the room: every place in it follows
      let renamed = 0;
      next.forEach(sp => { const old = was.find(x => x.id === sp.id); if (old && old.name !== sp.name) renamed += renameRoom(old.name, sp.name, was); });
      spaces = next;
      if (renamed) savePlaces();
      // A team does not keep a space that is gone
      let dropped = false;
      teams.forEach(t => { const keep = t.spaces.filter(id => spaces.some(s => s.id === id)); if (keep.length !== t.spaces.length) { t.spaces = keep; dropped = true; } });
      if (dropped) saveTeams();
      writeFile(SPACES_FILE, JSON.stringify(spaces, null, 1));
      res.writeHead(204); res.end(); push();
    }).catch(() => { res.writeHead(400); res.end('Bad spaces'); });
    return;
  }
  if (url === '/labels' && req.method === 'POST') {
    readBody(req, 256 * 1024).then(buf => renamePorts(JSON.parse(buf.toString('utf8'))))
      .then(out => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(out)); lastBody = ''; push(); })
      .catch(e => { res.writeHead(422, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(e && e.message ? e.message : 'That did not work.'); });
    return;
  }
  if (url === '/magewell-auth' && req.method === 'POST') {
    // { user, password } saves the sign-in for every Magewell unit; both empty takes it away. Nothing here is logged
    // or sent back, and only the MD5 the unit asks for is kept.
    readBody(req, 4096).then(buf => {
      const b = JSON.parse(buf.toString('utf8')) || {}, user = String(b.user || '').trim(), pass = typeof b.password === 'string' ? b.password : '';
      if (!user && !pass) { mwAuth = null; try { fs.unlinkSync(MW_FILE); } catch (e) {} log('An engineer removed the Magewell sign-in.'); }
      else {
        if (!user || user.length > 64 || /[\u0000-\u001f]/.test(user)) { res.writeHead(400); res.end('Enter the user name.'); return; }
        if (!pass || pass.length > 128) { res.writeHead(400); res.end('Enter the password.'); return; }
        mwAuth = { user, hash: crypto.createHash('md5').update(pass, 'utf8').digest('hex') };
        writeFile(MW_FILE, JSON.stringify(mwAuth));
        log('An engineer saved a Magewell sign-in.');
      }
      mwGen++;
      ndis.forEach(n => n.st.kick());
      res.writeHead(204); res.end(); lastBody = ''; changed();
    }).catch(() => { res.writeHead(400); res.end('Bad sign-in'); });
    return;
  }
  if (url === '/panels' && req.method === 'POST') {
    readBody(req, 512 * 1024).then(buf => {
      panels = cleanPanels(JSON.parse(buf.toString('utf8')));
      // Without a main router a jack has no router port to be patched to, so only its label and where it goes are kept
      if (!core.router) panels = cleanPanels(panels.map(p => ({ ...p, normal: undefined, jacks: p.jacks.map(j => ({ label: j.label, to: j.to, none: j.none })) })));
      writeFile(PANELS_FILE, JSON.stringify(panels, null, 1));
      res.writeHead(204); res.end(); push();
    }).catch(() => { res.writeHead(400); res.end('Bad patch panel list'); });
    return;
  }
  if (url === '/ports' && req.method === 'POST') {
    // { plates?: {in,out}, set?: [{dev, dir, port, room, connected, signal, status, notes, want}] }. dev is "rtr" (the default), "sw" or a
    // room switcher's id. Each entry replaces that port's record.
    readBody(req, 512 * 1024).then(buf => {
      const raw = JSON.parse(buf.toString('utf8')) || {};
      const next = JSON.parse(JSON.stringify(ports));
      if (raw.plates && typeof raw.plates === 'object') next.plates = { ...next.plates, ...raw.plates };
      for (const e of Array.isArray(raw.set) ? raw.set.slice(0, 2000) : []) {
        if (!e || (e.dir !== 'in' && e.dir !== 'out') || !Number.isInteger(e.port)) continue;
        const dev = e.dev === undefined || e.dev === 'rtr' ? next.rtr : e.dev === 'sw' ? next.sw : rooms.some(r => r.id === e.dev) ? (next.rooms[e.dev] = next.rooms[e.dev] || { in: {}, out: {} }) : null;
        // A port of a main router or switcher that is not in the app is not recorded
        if ((dev === next.rtr && !core.router) || (dev === next.sw && !core.switcher)) continue;
        if (dev) dev[e.dir][e.port] = e;
      }
      ports = cleanPorts(next);
      writeFile(PORTS_FILE, JSON.stringify(ports, null, 1));
      res.writeHead(204); res.end(); push();
    }).catch(() => { res.writeHead(400); res.end('Bad port list'); });
    return;
  }
  if (url === '/backups' && req.method === 'POST') {
    readBody(req, 2048).then(buf => {
      const b = JSON.parse(buf.toString('utf8')) || {};
      const out = extra => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ backups: listBackups(), plan: { every: plan.every, at: plan.at, day: plan.day, keep: plan.keep, last: plan.last }, ...extra })); };
      if (b.action === 'list') return out();
      if (b.action === 'make') { const made = makeBackup('manual'); log('Backup made by an Engineer: ' + made + '.'); return out({ made }); }
      if (b.action === 'delete') { deleteBackup(b.name); return out(); }
      if (b.action === 'plan') { plan = { ...cleanPlan(b), last: plan.last }; savePlan(); pruneBackups(); return out(); }
      if (b.action === 'restore') {
        if (b.confirm !== 'RESTORE') throw new Error('Type RESTORE in capitals to confirm.');
        const before = restoreBackup(b.name);
        out({ before });
        return restartFresh();
      }
      throw new Error('That is not something a backup can do.');
    }).catch(e => { res.writeHead(422, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(e && e.message ? e.message : 'Nothing was changed.'); });
    return;
  }
  if (url === '/reset' && req.method === 'POST') {
    readBody(req, 1024).then(buf => {
      const b = JSON.parse(buf.toString('utf8')) || {};
      if (!RESET_LEVELS.includes(b.level)) throw new Error('Choose what to clear.');
      if (b.confirm !== 'RESET') throw new Error('Type RESET in capitals to confirm.');
      const backup = startOver(b.level);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ backup }));
      restartFresh();
    }).catch(e => { res.writeHead(422, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(e && e.message ? e.message : 'Nothing was cleared.'); });
    return;
  }
  if (url === '/prefs' && req.method === 'POST') {
    readBody(req, 16 * 1024).then(buf => {
      const raw = JSON.parse(buf.toString('utf8')) || {};
      prefs = {
        hideRooms: (Array.isArray(raw.hideRooms) ? raw.hideRooms : []).filter(x => typeof x === 'string' && /^[\w-]{1,40}$/.test(x)).slice(0, 50),
        hideFloor: !!raw.hideFloor, hideGear: !!raw.hideGear, noUpdateCheck: !!raw.noUpdateCheck,
        idleEng: IDLE_CHOICES.includes(raw.idleEng) ? raw.idleEng : 15, idleTeam: IDLE_CHOICES.includes(raw.idleTeam) ? raw.idleTeam : 30,
        roomNames: cleanRoomNames(raw.roomNames),
      };
      writeFile(PREFS_FILE, JSON.stringify(prefs));
      if (prefs.noUpdateCheck) update = { latest: '', newer: false, url: '', checked: null, asset: null, error: '' };
      res.writeHead(204); res.end(); push();
    }).catch(() => { res.writeHead(400); res.end('Bad settings'); });
    return;
  }
  if (url === '/floor-image' && req.method === 'GET') {
    if (!floor.imageType || !fs.existsSync(FLOOR_IMG)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': floor.imageType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(FLOOR_IMG).pipe(res);
    return;
  }
  if (url === '/floor-image' && req.method === 'POST') {
    const type = (req.headers['content-type'] || '').split(';')[0];
    if (!IMG_TYPES.includes(type)) { res.writeHead(415); res.end('Use a PNG, JPEG or WebP image'); return; }
    readBody(req, 8 * 1024 * 1024).then(buf => {
      if (buf.length) { writeFile(FLOOR_IMG, buf); floor.imageType = type; }
      else { try { fs.unlinkSync(FLOOR_IMG); } catch (e) {} floor.imageType = null; }
      floor.v++; saveFloor(); res.writeHead(204); res.end();
    }).catch(() => { res.writeHead(413); res.end('Image is too large'); });
    return;
  }
  if (url === '/floor-pins' && req.method === 'POST') {
    readBody(req, 64 * 1024).then(buf => {
      const raw = JSON.parse(buf.toString('utf8')), pins = {};
      for (const k of Object.keys(raw).slice(0, 300)) {
        const p = raw[k];
        if (/^[\w:-]{1,64}$/.test(k) && p && Number.isFinite(p.x) && Number.isFinite(p.y)) pins[k] = { x: Math.min(100, Math.max(0, p.x)), y: Math.min(100, Math.max(0, p.y)) };
      }
      floor.pins = pins; saveFloor(); res.writeHead(204); res.end();
    }).catch(() => { res.writeHead(400); res.end('Bad layout'); });
    return;
  }
  if (url === '/' || url === '/index.html') {
    // The page file carries no venue data. The current state is put into it here, at the moment it is served.
    const snapNow = isEngineer(req) ? lastJson : lastPublic;
    if (!snapNow) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="2"><title>Venue Router</title></head><body style="font-family:system-ui,sans-serif;padding:2rem"><h1 style="font-size:1.2rem">Connecting to ' + (core.router && core.switcher ? 'the router and switcher' : core.router ? 'the router' : core.switcher ? 'the switcher' : 'your devices') + '</h1><p>This page will load by itself once ' + (core.router && core.switcher ? 'both answer' : 'it is ready') + ', or after a short wait if ' + (core.router && core.switcher ? 'one does' : 'it does') + ' not. A device that does not answer is then shown as not answering, and its address can be put right on the Devices page.</p></body></html>');
      return;
    }
    // The device kinds are put in the same way, so the page reads the records exactly as the server does.
    const html = fs.readFileSync(path.join(__dirname, 'venue-router.html'), 'utf8')
      .replace('<script id="kinds"></script>', () => '<script>' + fs.readFileSync(path.join(__dirname, 'device-kinds.js'), 'utf8') + '</script>')
      .replace(/<script id="snap" type="application\/json">[\s\S]*?<\/script>/, () => '<script>window.VENUE_LIVE=1</script><script id="snap" type="application/json">' + snapNow.replace(/</g, '\\u003c') + '</script>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">' + html + '</body></html>');
    return;
  }
  res.writeHead(404); res.end('Not found');
}).listen(PORT, HOST, () => {
  const shared = HOST !== '127.0.0.1' && HOST !== 'localhost' && HOST !== '::1';
  log('Venue Router is ' + (core.router || core.switcher ? 'watching ' + [core.router && 'the router at ' + core.router, core.switcher && 'the switcher at ' + core.switcher].filter(Boolean).join(' and ') : 'running with no main router or switcher') + `, at http://${HOST}:${PORT}`);
  // With no main router or switcher nothing may ever report, so the first state is sent from here
  changed();
  log(shared ? 'Open to the network: other devices can reach it at this computer\'s address on port ' + PORT + '.' : 'Only reachable from this computer. Set HOST=0.0.0.0 to open it to the network.');
  if (shared && !authCfg) log('No Engineer PIN is set. Until one is, Engineer view only works on this computer.');
});
process.on('uncaughtException', e => { log('Unexpected error, carrying on: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); });
setInterval(() => { for (const res of clients.keys()) res.write(': keep-alive\n\n'); }, 20000);
