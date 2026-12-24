// Device kinds, and the one shape a cable is recorded in.
//
// This file is used twice: the server loads it, and the server puts it into the page as the page is served, so both
// read the records the same way. It connects to nothing and changes nothing.
//
// Every device has inputs and outputs. A cable is recorded from one device's output to another device's input:
//
//     { from: { dev: 'rec-1', out: 0 }, to: { dev: 'rtr', in: 6 } }
//
// dev is the device's id in the app: 'rtr' for the main router, 'sw' for the main switcher, or the id a device was
// given when it was added. out and in count the device's own outputs and inputs from 0. An input that is not known
// yet is null. Nothing is worked out from a label or from port order: a cable is here because an Engineer recorded it.
//
// A kind is what the app needs to know about one sort of device, and nothing more:
//
//     word            what it is called in a sentence: 'Router', 'Recorder'
//     maker           who makes it
//     name(d)         the device's own name
//     ins(d, used)    its inputs, as a list of labels
//     outs(d, used)   its outputs, as a list of labels
//     pass(d, out, x) its routing: what output "out" is carrying right now, as one of
//                       { in: n }          the picture on input n
//                       { made: 'text' }   a picture made in the device, such as a clip playing
//                       { net: id }        a picture that arrives over the network from device "id"
//                       { unknown: 'text'} the device does not say, with the reason in plain words
//     state(d)        whether it is answering
//
// d is the device's record as the server sends it to the page. To add a device from another maker, add a kind here
// and, in server.js, the code that listens to it and keeps that record up to date (see WATCH there). The cables, the
// path trace, the map and the Devices page all work from the kind and need no change.
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.VenueKinds = make();
})(typeof window !== 'undefined' ? window : this, function () {
  // Sockets that are not listed by the device itself: every one in use, and one spare to plug the next cable into
  function sockets(word, used, max) {
    var n = Math.min(max, Math.max(1, (used || 0) + 1)), a = [];
    for (var i = 0; i < n; i++) a.push(word + ' ' + (i + 1));
    return a;
  }
  function up(d) { return { up: d.up !== false }; }
  var KINDS = {
    // A Blackmagic Videohub, over the Videohub Ethernet Protocol: it reports its ports, their labels and its routing.
    videohub: {
      word: 'Router', maker: 'Blackmagic Design',
      name: function (d) { return d.name || d.model || 'Router'; },
      ins: function (d) { return d.inL || []; },
      outs: function (d) { return d.outL || []; },
      pass: function (d, out, x) {
        var r = (x && x.route) || d.route || [];
        return r[out] == null ? { unknown: 'has not reported what this output is showing' } : { in: r[out] };
      },
      state: up
    },
    // A Blackmagic ATEM. Its outputs are routed like a router's; some of its sources are mixes it makes itself.
    // d.mix is the mix state, which only the main switcher has.
    atem: {
      word: 'Switcher', maker: 'Blackmagic Design',
      name: function (d) { return d.name || d.model || 'Switcher'; },
      ins: function (d) { return d.inL || []; },
      outs: function (d) { return d.outL || []; },
      pass: function (d, out, x) {
        var r = (x && x.route) || d.route || [], j = r[out];
        if (j == null) return { unknown: 'has not reported what this output is showing' };
        var label = (d.inL || [])[j], mm = /^ME (\d) (PGM|PVW)/.exec(label || '');
        if (!mm) return { in: j };
        var me = d.mix && d.mix.me && d.mix.me[mm[1] - 1];
        if (x && x.plumb) return { made: 'A mix made in the switcher', me: +mm[1], label: label };
        if (!me) return { made: 'A mix made in the switcher. The app cannot see what it is cut to.', label: label };
        var ms = mm[2] === 'PGM' ? me.pgm : me.pvw;
        return { in: ms.id, me: +mm[1], label: ms.name };
      },
      state: up
    },
    // A Blackmagic HyperDeck. It says whether it is recording or playing, and that is all that is known of what its
    // outputs carry.
    hyperdeck: {
      word: 'Recorder', maker: 'Blackmagic Design', named: true,
      name: function (d) { return d.name || d.model || 'Recorder'; },
      ins: function () { return ['SDI in']; },
      outs: function (d, used) { return sockets('SDI out', used, 8); },
      pass: function (d) {
        if (d.up === false) return { unknown: 'is not answering, so what it is sending is not known' };
        if (d.status === 'record') return { in: 0 };
        if (/^(play|jog|shuttle|forward|rewind)$/.test(d.status || '')) return { made: 'Playing' + (d.clip ? ' clip ' + d.clip : ' a clip') };
        return { unknown: 'is not recording or playing. It does not say whether it is passing its input or showing a clip' };
      },
      state: up
    },
    // A Blackmagic Teranex. d.src is the input it is switched to, as it reports it: "SDI1".
    teranex: {
      word: 'Converter', maker: 'Blackmagic Design', named: true,
      name: function (d) { return d.name || d.model || 'Converter'; },
      ins: function (d, used) { return sockets('SDI', used, 8); },
      outs: function (d, used) { return sockets('Output', used, 8); },
      pass: function (d) {
        var m = /(\d+)\s*$/.exec(d.src || '');
        if (m && /^SDI/i.test(d.src)) return { in: +m[1] - 1 };
        if (d.up === false) return { unknown: 'is not answering, so which input it is on is not known' };
        if (d.src) return { unknown: 'is switched to its ' + d.src + ' input, which has no cable recorded' };
        return { unknown: 'has not reported which input it is on' };
      },
      state: up
    },
    // A Blackmagic SmartView or SmartScope. A picture ends here.
    smartview: {
      word: 'Monitor', maker: 'Blackmagic Design', named: true,
      name: function (d) { return d.name || d.model || 'Monitor'; },
      ins: function (d, used) { return sockets('SDI', used, 8); },
      outs: function () { return []; },
      pass: function () { return { unknown: 'does not say what it is sending' }; },
      state: up
    },
    // A Blackmagic Streaming Encoder. A picture ends here, as a stream.
    streamenc: {
      word: 'Streaming encoder', maker: 'Blackmagic Design', named: true,
      name: function (d) { return d.name || d.model || 'Streaming encoder'; },
      ins: function () { return ['SDI in']; },
      outs: function () { return []; },
      pass: function () { return { unknown: 'does not say what it is sending' }; },
      state: up
    },
    // A Magewell Pro Convert. Signed in, it says whether it is an encoder or a decoder. A decoder's picture arrives
    // over the network: x.encoderOf(d) is the encoder it is showing, when that is one of the devices in the app.
    magewell: {
      word: 'NDI converter', maker: 'Magewell', named: true,
      name: function (d) { return d.name || d.unit || (d.kind === 'encoder' && d.ndiName) || (d.kind === 'decoder' ? 'NDI decoder' : d.kind === 'encoder' ? 'NDI encoder' : 'NDI converter'); },
      ins: function (d) { return d.kind === 'decoder' ? [] : ['Input']; },
      outs: function (d) { return d.kind === 'decoder' ? ['HDMI out'] : d.kind === 'encoder' ? ['Loop out'] : ['Output']; },
      pass: function (d, out, x) {
        if (d.kind === 'encoder') return { in: 0 };
        if (d.kind !== 'decoder') return { unknown: 'does not say what it is doing until the app is signed in to it' };
        if (d.up === false) return { unknown: 'is not answering, so what it is showing is not known' };
        if (!d.source) return { unknown: 'has no source selected' };
        var e = x && x.encoderOf ? x.encoderOf(d) : null;
        if (e) return { net: e.id };
        return { made: '"' + d.source + '" from the network, which is not one of the encoders in the app', label: d.source };
      },
      state: up
    },
    // A screen: a display, a TV, an LED wall, a projector. A picture ends here.
    screen: {
      word: 'Screen', maker: '', named: true,
      name: function (d) { return d.name || d.unit || 'Screen'; },
      ins: function () { return ['Input']; },
      outs: function () { return []; },
      pass: function () { return { unknown: 'does not say what it is sending' }; },
      state: function (d) { return { up: d.ip ? d.up !== false : null }; }
    }
  };

  // Every device in a snapshot, each with its kind. base says what number the first input and the first output are
  // called by: a router's ports are numbered from 1, and a switcher's inputs by the switcher's own numbers, from 0.
  function devices(s) {
    var a = [], has = s.has || { rtr: true, sw: true };
    var add = function (id, kind, d, role, base) { a.push({ id: id, kind: kind, k: KINDS[kind], d: d, role: role, place: d.place || '', base: base == null ? 1 : base }); };
    if (has.rtr && s.rtr) add('rtr', 'videohub', s.rtr, 'Main router', 1);
    if (has.sw && s.sw) add('sw', 'atem', s.sw, 'Main switcher', 0);
    (s.rooms || []).forEach(function (r) { add(r.id, /atem/i.test(r.model || '') ? 'atem' : 'videohub', r, 'Room switcher', 0); });
    (s.decks || []).forEach(function (d) { add(d.id, 'hyperdeck', d, 'Recorder'); });
    (s.convs || []).forEach(function (d) { add(d.id, 'teranex', d, 'Converter'); });
    (s.mons || []).forEach(function (d) { add(d.id, 'smartview', d, 'Monitor'); });
    (s.encs || []).forEach(function (d) { add(d.id, 'streamenc', d, 'Streaming encoder'); });
    (s.ndis || []).forEach(function (d) { add(d.id, 'magewell', d, d.kind === 'decoder' ? 'NDI decoder' : d.kind === 'encoder' ? 'NDI encoder' : 'NDI converter'); });
    (s.disps || []).forEach(function (d) { add(d.id, 'screen', d, 'Screen'); });
    var places = s.places || {};
    a.forEach(function (v) { if ((v.id === 'rtr' || v.id === 'sw') && places[v.id]) v.place = places[v.id]; });
    return a;
  }

  var port = function (n) { return typeof n === 'number' && n >= 0 && n < 10000 && Math.floor(n) === n; };
  // A list of cables as it is kept in venue.json, with anything that is not a cable left out
  function clean(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (c) {
      if (!c || !c.from || !c.to || typeof c.from.dev !== 'string' || typeof c.to.dev !== 'string' || !port(c.from.out)) return;
      if (c.to.in !== null && !port(c.to.in)) return;
      out.push({ from: { dev: c.from.dev.slice(0, 80), out: c.from.out }, to: { dev: c.to.dev.slice(0, 80), in: c.to.in } });
    });
    return out;
  }

  // Every cable the app has recorded, in the one shape. Records made before there was one shape are read as it:
  //   ties            the cables between the main router and the main switcher
  //   links           a router output to a room switcher's input
  //   roomLinks       one room switcher's output to another's input
  //   feed, feeds     the router output on a device's input: its first input, or each input in order
  //   returns         the router inputs a recorder's or a converter's outputs arrive on, each output in order
  //   a screen's from the output of any device that the screen is plugged into, as "id" or "id|n"
  //   cables          everything else, already in this shape
  // A cable whose device is no longer in the app is left out.
  function cables(s) {
    var list = [], ids = {}, has = s.has || { rtr: true, sw: true };
    devices(s).forEach(function (v) { ids[v.id] = 1; });
    var add = function (fd, fo, td, ti) { if (ids[fd] && ids[td] && port(fo) && (ti === null || port(ti))) list.push({ from: { dev: fd, out: fo }, to: { dev: td, in: ti } }); };
    var t = s.ties || {}, k;
    if (has.rtr && has.sw) {
      if (Array.isArray(t.toSwitcher) || Array.isArray(t.toRouter)) {
        (t.toSwitcher || []).forEach(function (p) { add('rtr', p[0], 'sw', p[1]); });
        (t.toRouter || []).forEach(function (p) { add('sw', p[0], 'rtr', p[1]); });
      } else {
        // Before the ties were a list they were two counts, which stood for the first ports in order
        for (k = 0; k < (+t.routerToSwitcher || 0); k++) add('rtr', k, 'sw', k + 1);
        for (k = 0; k < (+t.switcherToRouter || 0); k++) add('sw', k, 'rtr', k);
      }
    }
    (s.links || []).forEach(function (l) { add('rtr', l.rtrOut, l.room, l.input == null ? null : l.input); });
    (s.roomLinks || []).forEach(function (l) { add(l.from, l.out, l.to, l.input); });
    (s.decks || []).forEach(function (d) {
      if (d.feed != null) add('rtr', d.feed, d.id, 0);
      (d.returns || []).forEach(function (p, n) { add(d.id, n, 'rtr', p); });
    });
    (s.convs || []).forEach(function (c) {
      (c.feeds || []).forEach(function (p, n) { if (p != null) add('rtr', p, c.id, n); });
      (c.returns || []).forEach(function (p, n) { add(c.id, n, 'rtr', p); });
    });
    (s.mons || []).forEach(function (m) { (m.feeds || []).forEach(function (p, n) { if (p != null) add('rtr', p, m.id, n); }); });
    (s.encs || []).forEach(function (e) { if (e.feed != null) add('rtr', e.feed, e.id, 0); });
    (s.ndis || []).forEach(function (n) { if (n.feed != null && n.kind !== 'decoder') add('rtr', n.feed, n.id, 0); });
    (s.disps || []).forEach(function (d) {
      if (d.feed != null) add('rtr', d.feed, d.id, 0);
      else if (typeof d.from === 'string' && d.from) { var p = d.from.split('|'); add(p[0], p.length > 1 ? +p[1] : 0, d.id, 0); }
    });
    clean(s.cables).forEach(function (c) { add(c.from.dev, c.from.out, c.to.dev, c.to.in); });
    return list;
  }

  // The inputs and outputs of one device, as labels. list is every cable, so a device whose sockets are not listed by
  // the device itself shows each one in use and one spare.
  function ports(v, list) {
    var ui = 0, uo = 0;
    (list || []).forEach(function (c) {
      if (c.to.dev === v.id && c.to.in != null) ui = Math.max(ui, c.to.in + 1);
      if (c.from.dev === v.id) uo = Math.max(uo, c.from.out + 1);
    });
    return { ins: v.k.ins(v.d, ui), outs: v.k.outs(v.d, uo) };
  }

  return { KINDS: KINDS, devices: devices, cables: cables, clean: clean, ports: ports };
});
