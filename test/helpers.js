// Starts a real copy of the server against pretend devices, with its own throwaway data folder.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net');
const { startHub } = require('./pretend-hub');
const fixture = require('./fixture');

const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

function request(base, method, url, { body, cookie, headers, from } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request(base + url, { method, localAddress: from, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers } }, res => {
      let text = '';
      res.on('data', d => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, text, cookie: (res.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ') }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// The first state the live feed sends. Engineers and everyone else get different versions of it.
function feed(base, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + '/events', { headers: cookie ? { Cookie: cookie } : {} }, res => {
      let text = '';
      res.on('data', d => {
        text += d;
        const m = /^data: (.*)$/m.exec(text);
        if (m && text.includes(m[0] + '\n\n')) { req.destroy(); resolve(JSON.parse(m[1])); }
      });
    });
    req.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); });
    setTimeout(() => { req.destroy(); reject(new Error('The feed sent nothing in 8 seconds.')); }, 8000).unref();
  });
}

// rooms is a list of { id, place }: each gets a pretend switcher of its own.
// router: false or switcher: false starts a venue without that one. The pretend device is still there, so a test can
// add it later and can check that nothing was ever written to it; the app is just not told its address.
// venue adds to, or replaces, what is written to venue.json: an older setup's own fields, or recorded cables.
async function startApp({ ports = fixture.ports(), decks = [], convs = [], venue = {}, rooms = [], ndis = [], mons = [], encs = [], disps = [], spaces = fixture.spaces(), prefs = null, env: extra = {}, router = true, switcher = true, panels = null } = {}) {
  const rtr = await startHub(fixture.router()), sw = await startHub(fixture.switcher());
  const roomHubs = [];
  for (const r of rooms) roomHubs.push(await startHub(fixture.switcher()));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-router-test-'));
  fs.writeFileSync(path.join(dir, 'venue.json'), JSON.stringify({
    places: { ...(router ? { rtr: 'Rack' } : {}), ...(switcher ? { sw: 'Rack' } : {}) }, core: { router: router ? '127.0.0.1:' + rtr.port : null, switcher: switcher ? '127.0.0.1:' + sw.port : null },
    ties: router && switcher ? fixture.ties : undefined, rooms: rooms.map((r, i) => ({ id: r.id, place: r.place, ip: '127.0.0.1:' + roomHubs[i].port })), decks, convs, mons, ndis, encs, disps, encs, links: [], ...venue,
  }));
  // The fixture's spaces are in the form saved before a Space was a room, so every start also runs the one-time move
  if (spaces) fs.writeFileSync(path.join(dir, 'spaces.json'), JSON.stringify(spaces));
  if (prefs) fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify(prefs));
  if (ports) fs.writeFileSync(path.join(dir, 'ports.json'), JSON.stringify(ports));
  if (panels) fs.writeFileSync(path.join(dir, 'panels.json'), JSON.stringify(panels));
  const port = await freePort(), base = 'http://127.0.0.1:' + port;
  // The switcher's own protocol has no pretend device, so the server is handed a stand-in for the library that speaks it
  const atemLog = path.join(dir, 'atem-calls.log');
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', VENUE_ATEM_MODULE: path.join(__dirname, 'stand-in-atem.js'), VENUE_TEST_ATEM_INPUTS: JSON.stringify(fixture.switcher().inL), VENUE_TEST_ATEM_LOG: atemLog, VENUE_UPDATE_URL: 'off', ...extra };
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--data=' + dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => (log += d));
  child.stderr.on('data', d => (log += d));
  let exited = false;
  child.once('exit', () => { exited = true; });
  const cleanUp = async () => {
    if (!exited) { child.kill(); await new Promise(r => child.once('exit', r)); }
    await rtr.close(); await sw.close();
    for (const h of roomHubs) await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  // Ready once the feed has the router's labels in it. If the server stops or never answers, say so and leave nothing running.
  const until = Date.now() + 15000;
  for (;;) {
    try { const f = await feed(base); if (f.rtr && (!router || f.rtr.inL.length) && (!switcher || f.conn.mix)) break; } catch (e) {}
    if (exited || Date.now() > until) {
      await cleanUp();
      throw new Error((exited ? 'The server stopped as soon as it started. Has "npm ci" been run?' : 'The server did not start in 15 seconds.') + '\n' + log);
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return {
    base, dir, rtr, sw, roomHubs,
    log: () => log,
    exited: () => exited,
    get: (url, opts) => request(base, 'GET', url, opts),
    post: (url, body, opts) => request(base, 'POST', url, { body, ...opts }),
    feed: cookie => feed(base, cookie),
    file: name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')),
    // Every call the server made on the switcher, in order
    atemCalls: () => (fs.existsSync(atemLog) ? fs.readFileSync(atemLog, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l)) : []),
    stop: cleanUp,
  };
}

// The server alone on a data folder, with nothing written into it first: for first-time setup, where there is no
// venue.json yet. It is not waited for; the test asks it what it needs. VENUE_RESTART=exit makes the server stop where
// it would start itself again, so the test can start the next one. typed is what a person typed after "node server.js".
async function startBare(dir, extra = {}, typed = []) {
  const port = await freePort(), base = 'http://127.0.0.1:' + port;
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', VENUE_ATEM_MODULE: path.join(__dirname, 'stand-in-atem.js'), VENUE_TEST_ATEM_INPUTS: JSON.stringify(fixture.switcher().inL), VENUE_UPDATE_URL: 'off', VENUE_RESTART: 'exit', ...extra };
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), ...typed, '--data=' + dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', exited = false;
  child.stdout.on('data', d => (log += d));
  child.stderr.on('data', d => (log += d));
  const gone = new Promise(r => child.once('exit', () => { exited = true; r(); }));
  // Up once it answers anything at all
  const until = Date.now() + 15000;
  for (;;) {
    try { await request(base, 'GET', '/'); break; } catch (e) {}
    if (exited || Date.now() > until) { if (!exited) child.kill(); await gone; throw new Error('The server did not start.\n' + log); }
    await new Promise(r => setTimeout(r, 100));
  }
  return {
    base, log: () => log, exited: () => exited, gone,
    get: (url, opts) => request(base, 'GET', url, opts),
    post: (url, body, opts) => request(base, 'POST', url, { body, ...opts }),
    feed: cookie => feed(base, cookie),
    stop: async () => { if (!exited) child.kill(); await gone; },
  };
}

module.exports = { startApp, startBare };
