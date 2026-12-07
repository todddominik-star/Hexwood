// Hexwood - engine, rules, rendering and UI.
'use strict';

// ================================================================ setup
const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
let VW = 0, VH = 0, DPR = 1, TS = 44;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  VW = window.innerWidth; VH = window.innerHeight;
  cv.width = Math.round(VW * DPR); cv.height = Math.round(VH * DPR);
  cv.style.width = VW + 'px'; cv.style.height = VH + 'px';
  TS = Math.max(32, Math.floor(Math.min(VW, VH) / 9.5));
}
window.addEventListener('resize', resize);
resize();

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
const vnoise = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy; };

// ================================================================ maps
const SOLID_TILES = new Set(['#', 'w', 'D', 'T', 'B', 'b', 'R', 'h', 'O', 'H', '~', 'x', 'K', 't', 'P', 'L', 'S', 'W', 'q']);
const OUTDOOR = ['out', 'road', 'village', 'westbank', 'crossroads', 'sunnylane', 'keepyard', 'westside', 'swamp', 'cquarry', 'fairygarden'];
const MAPS = {};
function addMap(id, rows, dark) {
  MAPS[id] = { id, rows: rows.map(r => r.split('')), w: rows[0].length, h: rows.length, objs: OBJECTS.filter(o => o.map === id), solid: null };
  MAPS[id].objs.forEach(o => { o.tw = o.tw || 1; o.th = o.th || 1; if (o.solid === undefined) o.solid = true; o.layer = o.layer || 'normal'; });
}
addMap('hut', HUT_MAP);
addMap('cellar', CELLAR_MAP);
addMap('library', LIB_MAP);
addMap('out', buildOutdoor());
addMap('road', buildRoad());
addMap('village', buildVillage());
addMap('westbank', buildWestbank());
addMap('crossroads', buildCrossroads());
addMap('sunnylane', buildSunnyLane());
addMap('keepyard', buildKeepYard());
addMap('keep', KEEP_MAP);
addMap('westside', buildWestSide());
addMap('swamp', buildClaySwamp());
addMap('keeplow', KEEPLOW_MAP);
addMap('cquarry', buildCopperQuarry());
addMap('keepup', KEEPUP_MAP);
addMap('keepup2', KEEPUP2_MAP);
addMap('fairygarden', buildFairyGarden());

// ================================================================ state
const SAVE_KEY = 'hexwood_save_v1';  // v2 keeps the same save slot
let S = null;
function newState() {
  return {
    ver: 1, map: 'hut', px: 3.5, py: 3.5, dir: 1,
    flags: {}, inv: {}, pouch: [], pages: {}, late: {}, revealed: {}, lanterns: {}, freed: {},
    zones: { hut: 1, cellar: 1, grove: 1, stones: 1, yard: 1, meadow: 1, brook: 1, hollow: 1, road: 1, village: 1, v_bakery: 1, v_home1: 1, v_smithy: 1, v_home2: 1, v_mill: 1, v_leather: 1, westbank: 1, library: 0, v_library: 1, v_paper: 1, v_crafts: 1 },
    booksSeen: {}, puz: {}, statues: {},
    cut: {}, visited: {},
    clues: [], curios: {}, gifts: {}, maxCharge: 3, time: 0,
  };
}
function save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { } }
function loadSave() { try { const t = localStorage.getItem(SAVE_KEY); return t ? JSON.parse(t) : null; } catch (e) { return null; } }

// display copies of zone gray values (animate toward S.zones)
const zoneDisp = {};

// runtime
let creatures = [];
let particles = [];
let lightT = 0;            // seconds of Light remaining
let seeker = null;         // { t, done }
let chain = null;          // chipmunk chain sequence
let fade = 0, fadeDir = 0, fadeCb = null;
let curZone = null;
let started = false;
let paused = true;         // true while dialog/panel/title is up
let fairyRT = null;        // Fennel's position when she follows you outdoors

// ================================================================ G: helpers used by data.js
const G = {
  flag: (k) => k === 'fairyOutNow' ? !!S.fairyOut : !!S.flags[k],
  setFlag(k) { S.flags[k] = true; rebuildSolids(); save(); },
  has: (k, n = 1) => (S.inv[k] || 0) >= n,
  count: (k) => S.inv[k] || 0,
  give(k, n = 1) { S.inv[k] = (S.inv[k] || 0) + n; toast(`${ITEMS[k].icon} ${ITEMS[k].name}${n > 1 ? ' ×' + n : ''}`); blip(); save(); },
  take(k, n = 1) { S.inv[k] = Math.max(0, (S.inv[k] || 0) - n); if (!S.inv[k]) delete S.inv[k]; save(); },
  say: (lines, cb) => say(lines, cb),
  choice: (q, opts, cb) => choice(q, opts, cb),
  chime: (n) => chime(n),
  lightActive: () => lightT > 0,
  setZone(id, g) {
    if (S.zones[id] === g) return;
    const was = S.zones[id];
    S.zones[id] = g;
    if (g === 0 && was > 0) {
      const z = allZones().find(z => z.id === id);
      setTimeout(() => { chime(3); toast(`🌈 Color returns to ${z ? z.name : 'this place'}!`, 3500); }, 500);
    }
    save();
  },
  goMap(map, x, y) {
    startFade(() => { S.map = map; S.px = x; S.py = y; curZone = null; if (carrying && carrying.kind === 'boulder') { if (carrying.mode === 'move') { carrying.bx = x - 1; carrying.by = y - 1; } else { placeBoulder(); } } if (!OUTDOOR.includes(map)) { if (S.fairyOut && map !== 'hut') S.fennelWaiting = true; S.fairyOut = false; fairyRT = null; } else if (fairyRT) { fairyRT = { x: x - 0.8, y: y - 0.8 }; } else if (S.fennelWaiting) { S.fennelWaiting = false; S.fairyOut = true; fairyRT = { x: x - 0.8, y: y - 0.8 }; setTimeout(() => toast('🧚 Fennel was waiting outside for you.'), 700); }
      if (!S.visited[map]) { S.visited[map] = true; if (map === 'village') setTimeout(() => notice(`🏘️ Welcome to ${VILLAGE_NAME}. Every house is gray and hexed... but you can help.`), 1200);
        if (map === 'swamp') setTimeout(() => notice('🚧 This area is still being designed. Walk around and look, but it can\'t be restored yet.'), 1200); } spawnCreatures(); save(); });
  },
  freeFairy() {
    G.setFlag('fairyFree');
    chime(2);
    burst(6.5, 1.5, '#fff3b0', 30);
    G.setZone('hut', 0.5);
    say(['You climb the stool and lift down the jar. The lid twists free...',
      'A tiny fairy tumbles out, stretching her wings.',
      'FENNEL: Oh, thank you, thank you! I\'ve been stuck in there since the hex fell.',
      'FENNEL: The hex took the color from everything. Old Moss\'s spellbook could mend it, but first you need to find it.',
      'FENNEL: I\'m too small to lift much, but I know a thing or two. Come talk to me whenever you\'re stuck.']);
  },
  talkFairy() { talkFairy(); },
  openStation(st) { openStation(st); },
  openBureau() { openBureau(); },
  orbsNeedingCharge: () => S.pouch.some(p => SPELL_ITEMS[p.type].shape === 'orb' && p.charges < (p.max || S.maxCharge)),
  recharge() {
    S.pouch.forEach(p => { if (SPELL_ITEMS[p.type].shape === 'orb') p.charges = p.max || S.maxCharge; });
    chime(2); burst(11.5, 5, '#ffd27a', 20); save();
    say(['You hold your orbs near the embers. They drink in the warmth and glow brightly again.']);
  },
  lanternAct(id) {
    if (S.lanterns[id]) return { label: 'Look at the lantern', fn: () => say(['The old lantern burns warm and bright.']) };
    if (lightT > 0) return { label: 'Kindle the lantern', fn: () => kindle(id) };
    return { label: 'Look at the lantern', fn: () => say(['An old lantern post, cold and dark. If only you had some light...']) };
  },
  curio(id) {
    S.curios[id] = true; chime(3); save();
    const it = ITEMS[id];
    notice(`${it.icon} You found a curio: ${it.name}! ${it.desc}`, 'journal');
  },
  burstAt(x, y, c) { burst(x, y, c, 24); },
  // how many of a gathered thing you can carry; the leather satchel doubles it
  cap(k) { if (k === 'copper') return 3; if (k === 'marble') return 1;   // ore is heavy: more needs the wagon
    const base = { apple: 4, strawberry: 4, ironstone: 4, bark: 3, fungus: 4, resin: 3, silk: 3, honey: 2, bramble: 6, crystal: 3, sand: 4, shard: 8 }[k] || 3; return base * (G.flag('bigSatchel') ? 2 : 1); },
  openPuzzle(k) { openPuzzle(k); },
  openSignpost() { openSignpost(); },
  veinAct(id) {
    const o = OBJECTS.find(o => o.id === id);
    if (veinMined(id)) return { label: 'Look at the rock', fn: () => G.say(['You\'ve dug this vein out for now. Copper creeps back into quarry rock, given time.']) };
    if (!S.soft[id]) return { label: 'Look at the vein', fn: () => G.say(['A dark vein of copper ore running through hard red rock.', G.has('pick') ? 'Your pick just bounces off it. It needs softening first.' : 'Far too hard to dig with bare hands.']) };
    if (!G.has('pick')) return { label: 'Look at the vein', fn: () => G.say(['The vein has gone soft and sparkly. You\'d need a pick to dig it out.']) };
    return { label: '⛏️ Mine ore', fn: () => mineVein(o) };
  },
  crystalReady(id) { return !S.crys[id] || Date.now() - S.crys[id] > 3 * 60 * 1000; },
  wagonFixAct() {
    const seen = () => { if (!G.flag('wagonSeen')) { S.flags.wagonSeen = true; save(); } };
    const ready = G.flag('wagonMended') && G.has('wheel') && G.has('grease') && G.count('planks') >= 2;
    if (ready) return { label: 'Fix up the wagon', fn: () => { G.take('wheel'); G.take('grease'); G.take('planks', 2); S.flags.wagonFixed = true; S.wagon = { map: 'keeplow', x: 2.5, y: 10.8, ore: 0, pulling: true }; rebuildSolids(); save(); chime(3); burst(2.5, 10, '#fff3b0', 24);
      G.say(['You fit the new wheel, slather the axles with grease, and nail two planks along the split sides.', 'The wagon rolls! Smooth and quiet. You take hold of the handle.', '(The wagon follows you now. Tap it to load ore, or to let go.)']); } };
    return { label: 'Look at the wagon', fn: () => { seen(); G.say(['An ore wagon with three wheel posts: one steering wheel up front, two behind. The front wheel is fine. One back wheel is cracked' + (G.flag('wagonMended') ? ' (mended now!)' : '') + ', and the other is missing altogether.', 'The axles are dry as bone and the side boards are split. It needs a wheel, grease, and two planks.'].concat(G.flag('wagonMended') ? [] : ['That cracked wheel could be fixed with the right magic.'])); } };
  },
  owlTalk() {
    const opts = [['Chat', () => G.say(['AMBROSE: Hoo! Welcome, welcome. You opened my door, and the hex simply... let go. I am in your debt.',
      'AMBROSE: These four shelves are all that\'s left of a fine collection. Read whatever you like. Just put the books back.',
      'AMBROSE: And if you ever find something strange out there, bring it to me. I can\'t tell you if it\'s magical. That\'s Fennel\'s gift. But I can usually tell you what it was for.'])]];
    const unread = Object.keys(BOOKS).filter(b => !S.booksRead[b]);
    if (unread.length) opts.push(['Ask about a book', () => choice('AMBROSE: A reader! Which one has caught your eye?', unread.map(b => BOOKS[b].title).concat(['Never mind']), k => { if (k < unread.length) G.say(OWL_BOOKS[unread[k]] || ['AMBROSE: A fine book. Take it down and see.']); })]);
    opts.push(['Ask about something you carry', () => openAskOwl()]);
    if (G.flag('locketTaken')) opts.push(['Ask about Tig', () => G.say(['AMBROSE: Tig? Hmm. A dreamy one, as I recall. Always wandering off north of town with their head in the clouds. Singing, or reading, or just watching the sky.', 'AMBROSE: I haven\'t thought of Tig in years. Not since before the hex. I wonder where they went...'])]);
    if (S.booksRead.moss) opts.push(['Ask about Old Moss', () => G.say(['AMBROSE: Old Moss... the keeper of this land, before the hex. Wise, slow, and older than any tree.', 'AMBROSE: Where Moss is now, I couldn\'t tell you. Not here, I think. Somewhere far beyond this valley. Keep your eyes open on the roads north.'])]);
    choice('AMBROSE: Hoo! What can I do for you?', opts.map(o => o[0]).concat(['Goodbye']), k => { if (k < opts.length) opts[k][1](); });
  },
  owlAbout(k) {
    closePanel();
    if (k === 'oddstone') { G.owlStone(); return; }
    const n = OWL_ITEMS[k];
    if (k === 'crystal' || k === 'glowcrystal') S.flags.owlCrystal = true;
    G.say(n ? n.map(l => 'AMBROSE: ' + l) : [`AMBROSE: ${ITEMS[k].name}? ${ITEMS[k].desc}`, 'AMBROSE: I don\'t think there\'s any more to it than that.']);
  },
  veilAct() {
    if (!G.flag('fairyFree')) return { label: 'Look at the shimmer', fn: () => G.say(['The road east vanishes into a shimmering veil, like heat over a summer road. Behind it, trees glitter.']) };
    return { label: 'Ask Fennel about the veil', fn: () => veilTalk() };
  },
  gardenFairyAct(i) {
    const q = S.fq || (S.fq = { active: null, k: 0, used: [], treats: [] });
    if (q.active === i) {
      const w = q.want, hf = G.has(w.flower), ht = G.has(w.treat);
      if (hf && ht) return { label: 'Give the flower and the treat', fn: () => {
        G.take(w.flower); G.take(w.treat); S.flags['fairyHelp' + i] = true; q.k++; q.used.push(w.flower); q.treats.push(w.treat); q.active = null; q.want = null; rebuildSolids(); save();
        chime(3); burst(gardenFairyPos(i).x, gardenFairyPos(i).y, '#fff3b0', 26);
        const lines = [`The fairy buries her face in the ${ITEMS[w.flower].name} and nibbles the ${ITEMS[w.treat].name} with a happy hum.`, 'FAIRY: Thank you. You were kind to me when you didn\'t have to be. That kind of thing isn\'t forgotten.', 'FAIRY: I\'ll fly to the Keep now. Its poor flowers need tending. If you ever need help, I\'ll be there.', 'She zips off toward the Keep, leaving a trail of sparkles.'];
        if (q.k >= 5) { S.flags.gardenDone = true; G.setZone('fairygarden', 0); G.setZone('k_conserv', 0); save(); setTimeout(() => notice('🧚 All five fairies are free and tending the Keep\'s conservatory. The Fairy Garden blooms with color!'), 1500); }
        G.say(lines);
      } };
      return { label: 'Talk to the fairy', fn: () => G.say([`FAIRY: Do you have a ${ITEMS[w.flower].name} from the Keep\'s conservatory, and a ${ITEMS[w.treat].name}? I\'d be ever so grateful.`].concat(hf ? ['(You have the flower. Now the treat.)'] : ht ? ['(You have the treat. Now the flower, from the conservatory upstairs in the Keep.)'] : [])) };
    }
    if (q.active !== null) return { label: 'Look at the fairy', fn: () => G.say(['The little hexed fairy darts away from you and hides behind a flower. It won\'t come near while another fairy needs your help.']) };
    if (!G.flag('unhexKnown')) return { label: 'Look at the fairy', fn: () => G.say(['A tiny fairy, gray and stiff, frozen mid-flutter by the hex.']) };
    return { label: 'Un-hex the fairy', fn: () => {
      const fl = q.k >= 4 ? 'f_four' : pick(['f_rose', 'f_lily', 'f_daisy', 'f_bluebell'].filter(f => !q.used.includes(f)));
      const tr = pick(['honey', 'strawberry', 'inkberry', 'apple', 'berrytart', 'turnover'].filter(t => !q.treats.includes(t)));
      q.active = i; q.want = { flower: fl, treat: tr }; S.flags.fairyQuestStarted = true; save();
      burst(gardenFairyPos(i).x, gardenFairyPos(i).y, '#fff6c8', 24); sparkleSound();
      const left = 5 - q.k - 1;
      G.say([`The gray falls away and a tiny fairy shakes out her wings.${left > 1 ? ' All around the garden, the other hexed fairies flinch and dart off to hide.' : left === 1 ? ' Across the garden, the last hexed fairy flinches and darts off to hide.' : ''}`, 'FAIRY: Oh! I can move! Thank you! Only... I\'m so weak. The hex took everything.',
        `FAIRY: Could you bring me a ${ITEMS[fl].name} from the Keep\'s conservatory? And a ${ITEMS[tr].name}? That would set me right.`].concat(fl === 'f_four' ? ['FAIRY: The four-petal flower is very special. It powers magic that fairies have nearly forgotten. Take care of it.'] : []));
    } };
  },
  flowerAct(f) {
    const key = 'f_' + f, it = ITEMS[key];
    if (!G.flag('fairyQuestStarted')) return { label: 'Look at the flowers', fn: () => G.say([f === 'four' ? 'A small plant with four tight, gray buds. Even closed up, it looks rare and important.' : `A planter of ${it.name.replace('Conservatory ', '').toLowerCase()}s, gray and closed up tight. They need someone who knows flowers.`]) };
    const want = S.fq && S.fq.want && S.fq.want.flower;
    if (f === 'four' && G.flag('gardenDone')) return { label: 'Look at the flower', fn: () => G.say(['The four-petal flower stands wide open now, golden and glowing. The fairies hover around it all day long.', 'FAIRY: Not yet! It\'s still gathering its strength. You\'ll know when it\'s time.']) };
    if (f === 'four' && want !== 'f_four') return { label: 'Look at the flower', fn: () => G.say(['The four-petal flower is still closed tight. It isn\'t ready to be picked yet.']) };
    const carried = ['f_rose', 'f_lily', 'f_daisy', 'f_bluebell', 'f_four'].reduce((n, k) => n + G.count(k), 0);
    if (carried >= 2) return { label: 'Look at the flowers', fn: () => G.say(['Your hands are full of flowers already. You can carry two at a time.']) };
    return { label: `Pick a ${it.name}`, fn: () => { G.give(key); blip(900); G.say([`The ${it.name} opens a little as you pick it, as if it knows it\'s wanted.`]); } };
  },
  tentsMended() { return [0, 1, 3].every(i => G.flag('tentM' + i)); },
  stairsDownAct() {
    if (G.flag('stairsMended')) return { label: '⬇ Stairs down', fn: () => G.goMap('keeplow', 9, 3.6) };
    if (G.flag('stairsPlanked')) return { label: 'Look at the stairs', fn: () => G.say(['New planks laid over the broken steps... but they wobble and slide. They need a little magic to hold.']) };
    if (G.count('planks') >= 2) return { label: 'Lay planks on the steps', fn: () => { G.take('planks', 2); G.setFlag('stairsPlanked'); G.say(['You lay two planks over the rotted steps. Better... but they wobble and slide underfoot.', 'They need something to bind them in place.']); } };
    return { label: '⬇ Look down the stairs', fn: () => G.say(['The stairs down are broken. Several steps have rotted clean through, and it\'s a long drop into the dark.', 'A couple of planks would cover the gap, if something could hold them in place.']) };
  },
  foxAct() {
    if (G.flag('foxFree') && G.has('goblet') && !G.flag('foxTrade')) return { label: 'Show Fox the goblet', fn: () => choice('FOX: Oh... OH. Is that silver? Look at it shine! I have a wagon wheel and a pot of grease. Found them before the hex. They\'re yours, for that goblet.', ['Trade the goblet', 'Not yet'], k => {
      if (k) return; G.take('goblet'); G.give('wheel'); G.give('grease'); S.flags.foxTrade = true; save(); chime(2); G.say(['FOX: Pleasure doing business! Mind the grease. It gets everywhere.', '☸️ You got a Wagon Wheel and a Pot of Grease!']); }) };
    if (G.flag('foxFree')) return { label: 'Talk to Fox', fn: () => {
      const dug = [0, 1, 2].filter(i => G.flag('pileDug' + i)).length;
      const noCopper = !G.has('copper') && !G.has('copperdust') && !S.pouch.some(p => p.type === 'carryrope') && !S.shelf.some(p => p.type === 'carryrope');
      if (!G.flag('gateOpen') && dug >= 2 && noCopper) { G.give('copper'); G.say(['FOX: Lost your copper? Hmm. Here, I found another lump by the tents. Shiny, but not MY kind of shiny.', 'FOX: Don\'t waste it, now. That quarry gate won\'t open itself.']); return; }
      if (!G.flag('foxTrade')) { G.say(['FOX: The fire\'s still warm. That\'s all I ask. Well, that and shiny things.', 'FOX: I\'ve got a wagon wheel in my tent, and a pot of grease. Found them before the hex. I\'d trade them for something really shiny. Silver, maybe. A cup, a goblet... something from that big building over there.']); if (!G.flag('wagonSeen')) S.flags.foxWheel = true; return; }
      G.say(['FOX: The fire\'s still warm. That\'s all I ask.', 'FOX: Well, that and shiny things. If you ever find pretty pebbles, bits of colored glass, a nice cup... bring them by. I collect. We could trade.', '(Trading with Fox comes in a later version.)']);
    } };
    if (!G.flag('westFire')) return { label: 'Look at the fox', fn: () => G.say(['A gray fox, curled up asleep in front of a tent, nose tucked under its tail. It shivers in its sleep.', 'Its hex feels tangled up with this cold, broken camp. Your un-hex just slides off.']) };
    if (!G.flag('unhexKnown')) return { label: 'Look at the fox', fn: () => G.say(['The fox stirs in the fire\'s warmth, but the hex still holds it.']) };
    return { label: 'Un-hex the fox', fn: () => G.freeFox() };
  },
  freeFox() {
    S.flags.foxFree = true; G.setZone('westside', 0); rebuildSolids(); save();
    burst(11.5, 18.5, '#fff6c8', 30); burst(11.5, 18.5, '#d9b8ff', 16); sparkleSound(); chime(4);
    G.give('wisp');
    say(['The campfire\'s warmth reaches the fox. It stretches, yawns hugely... and the hex slides off it like snow off a roof.', 'Color floods across the camp: striped canvas, green grass, the bright banner snapping in the breeze.',
      'FOX: Mmm. Warm at last. You did all this? Fixed the tents, lit the fire? Well. I owe you one.', 'FOX: Here. I found this feather in my tent. It glows. Shiny, but not MY kind of shiny.', '💫 You got a Wisp Feather!',
      'FOX: And those junk piles around the camp... something\'s buried in them. I can smell it, but I can\'t see it.']);
  },
  digPile(i) {
    const n = [0, 1, 2].filter(k => G.flag('pileDug' + k)).length;
    S.flags['pileDug' + i] = true; rebuildSolids(); burst(objPos('pile' + i).x, objPos('pile' + i).y, '#fff3b0', 20); blip(900); save();
    if (n === 0) { G.give('bead'); G.say(['You dig through broken poles and rotten canvas... and find a blue glass bead, bright as a drop of sky.', 'Fennel would love this.']); }
    else if (n === 1) { G.give('copper'); G.say(['Under the junk, something heavy and reddish: a lump of copper ore!', 'Bruno could work it. Or it could be ground at the mortar.']); }
    else { G.give('oddstone'); G.curio('oddstone'); G.say(['At the very bottom: a flat blue stone, cut like a diamond, with odd designs on its face.', 'It feels important somehow, though you couldn\'t say why.']); }
  },
  gateAct() {
    if (!G.flag('gateUnlocked')) {
      if (G.has('quarrykey')) return { label: 'Unlock the gate', fn: () => { G.take('quarrykey'); G.setFlag('gateUnlocked'); blip(400); G.say(['The big key turns with a clunk, and the chain rattles to the ground.', 'You heave on the gate... it grinds open a hand\'s width and sticks fast. It\'s far too heavy to push.']); } };
      return { label: 'Look at the gate', fn: () => G.say(['A heavy timber gate, chained and padlocked, grown over with hexed ivy. A sign: "COPPER QUARRY - KEEP OUT".', 'There must be a key somewhere.']) };
    }
    return { label: 'Look at the gate', fn: () => G.say(['Unlocked, but stuck fast after one hand\'s width. Far too heavy to move by hand.', 'Something that lifts heavy things might do it.']) };
  },
  owlStone() {
    const n = Math.min(3, G.count('oddstone'));
    S.flags['owlSaw' + n] = true; save();
    if (n >= 3) { S.flags.sigilKnown = true; save(); G.say(['AMBROSE: Three of them now! Hold them... there. You see? The edges match, and the lines run right across from one to the next.', 'AMBROSE: These aren\'t stones at all. They\'re pieces of a sigil: a six-pointed star, the old mark of the Blue Tower. Find all six and it can be made whole again.', '🔷 Your odd stones are Blue Tower Sigil Pieces!']); return; }
    G.say(n === 1 ? ['AMBROSE: Hoo! Let me see that... A blue stone, cut as neat as a gem. And these lines stop at its edges, as if they were meant to keep going.', 'AMBROSE: I\'ve never seen its like. If you find more of these, bring them to me.']
      : ['AMBROSE: Another one! Same blue, same lines... and these two edges almost seem to fit. Almost. Find one more and I may be able to tell you what they are.']);
  },
  openShelf() { openShelf(); },
  openSeal() { openSeal(); },
  statueAct(id) {
    const o = OBJECTS.find(o => o.id === id);
    if (!S.statues[id]) return G.has('machete') ? { label: 'Cut away the vines', fn: () => { S.statues[id] = true; save(); burst(o.tx + 0.5, o.ty, '#9ad370', 20); blip(500); G.say([`Under the vines, the statue holds a stone tablet. Carved on it: a symbol, and the numeral ${o.num}.`]); } }
      : { label: 'Look at the statue', fn: () => G.say(['A stone statue so wrapped in hexed vines you can barely tell what it is. It seems to be holding something.', 'You\'d need a blade to clear them.']) };
    return { label: 'Look at the statue', fn: () => G.say([`The statue holds a stone tablet with a symbol on it, and the numeral ${o.num}.`]) };
  },
  lightChandelier() {
    S.flags.chandLit = true; chime(3); burst(14.5, 24, '#ffe9a8', 36); G.setZone('k_dining', 0); save();
    G.say(['You raise your light toward the chandelier. One by one, its candles catch, until the whole dining room glows.', 'Something gleams on the long table.']);
    G.keepCheck();
  },
  keepCheck() {
    if (G.flag('keepHearth') && G.flag('chandLit') && G.flag('musicMended') && !G.flag('keepAwake')) {
      S.flags.keepAwake = true; G.setZone('k_lobby', 0); save();
      setTimeout(() => { chime(4); notice('🏰 Light, warmth and music: the great hall of the Keep wakes up. The gray light on the stairs grows thin.'); }, 1200);
    }
  },
  shelfAct(b) {
    const t = BOOKS[b].title;
    if (!S.booksSeen[b]) return { label: 'Look', fn: () => choice(`The ${t} book looks interesting here. Do you want to read it?`, ['Yes', 'No'], i => { S.booksSeen[b] = true; save(); if (i === 0) openBook(b); }) };
    return { label: `Read ${t}`, fn: () => openBook(b) };
  },
  webAct: () => G.count('silk') < G.cap('silk') ? { label: 'Gather spider silk', fn: () => { G.give('silk'); } } : { label: 'Look at the web', fn: () => say(['An old, empty web, glittering with dew.']) },
  buildBridge() {
    G.take('planks', 4); G.take('nails', 4); S.flags.bridgeBuilt = true; save(); chime(2); burst(6, 13.5, '#d8b88a', 24);
    say(['You lay the new planks across the gap and nail them down, tap tap tap.', 'It looks like a bridge again... but it wobbles. It needs mending to be safe.']);
  },
  islandCheck() { if (G.flag('islandWisp') && G.flag('pearlTaken')) resolveClue('frogs'); },
  zoneGray: (id) => S.zones[id] === undefined ? 1 : S.zones[id],
  outsideView() {
    const out = ['grove', 'stones', 'yard', 'meadow', 'brook'], done = out.filter(z => S.zones[z] === 0).length;
    if (done === 0) return 'Outside, the whole forest is gray.';
    if (done < out.length) return 'Outside, patches of green and gold have come back to the forest, but some of it is still gray.';
    return 'Outside, the forest is green and bright again. Birds are flitting through the trees.';
  },
  unbandedOrbs: () => S.pouch.filter(p => SPELL_ITEMS[p.type].shape === 'orb' && !p.band),
  visitShop(st) { visitShop(st); },
  openHome1() {
    S.flags.home1Open = true; rebuildSolids(); chime(3); burst(16, 11, '#c8f0a0', 30);
    G.setZone('v_home1', 0); spawnCreatures(); save();
    moveIn('squirrel', 3, 'home1', [[21.5, 8.5], [22.5, 7.5], [21.5, 7.2]]);
    say(['You hack away the hexed vines. They curl up and crumble to dust.', 'The door swings open, and a family of squirrels comes scampering down the street and straight in through the door.']);
  },
  openHome2() {
    S.flags.home2Open = true; chime(3); burst(16, 17.5, '#fff3b0', 30);
    G.setZone('v_home2', 0); spawnCreatures(); save();
    moveIn('chipmunk', 6, 'home2', [[20.5, 20.5], [20.5, 21.3], [21.3, 20.8], [19.6, 21.5], [21.4, 21.6], [20.4, 22.2]]);
    say(['You hold your light to the window. The darkness inside shrinks back, then bursts like a soap bubble.',
      'Warm light fills Lantern Cottage... and here come the chipmunks from the hollow, all six of them, racing up the street and in through the front door!']);
  },
  openChest() {
    S.flags.chestOpen = true; chime(4); burst(7.5, 2.5, '#fff3b0', 30);
    S.inv.boots = 1; G.give('wisp'); save();
    resolveClue('birds');
    say(['The old chest creaks open. Inside: a pair of sturdy walking boots and a glowing Wisp Feather.', 'You pull the boots on. They fit perfectly, and your steps feel lighter.']);
  },
  hollowCheck() {
    if (G.flag('acornTaken') && G.flag('hollowWisp')) {
      resolveClue('chipmunks');
      G.setZone('hollow', 0);
    }
  },
};

// ================================================================ zones
function allZones() { return [].concat(ZONES.hut, ZONES.cellar, ZONES.out, ZONES.road, ZONES.village, ZONES.westbank, ZONES.library, ZONES.crossroads, ZONES.sunnylane, ZONES.keepyard, ZONES.keep, ZONES.westside, ZONES.swamp, ZONES.keeplow, ZONES.cquarry, ZONES.keepup, ZONES.keepup2, ZONES.fairygarden); }
function zoneAt(map, x, y) {
  const list = ZONES[map];
  for (const z of list) { const r = z.rect; if (x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]) return z; }
  return list[list.length - 1];
}
function zoneDark(z) {
  if (!z || !z.dark) return false;
  if (z.id === 'cellar') return true;
  return !G.flag('groveLit');
}
// gray amount for a tile, splotchy as a zone restores
function tileGray(map, tx, ty) {
  const z = zoneAt(map, tx, ty);
  const zg = zoneDisp[z.id] !== undefined ? zoneDisp[z.id] : 1;
  if (zg <= 0.001) return 0;
  if (zg >= 0.999) return 1;
  const r = 1 - zg, h = vnoise(tx / 3.2, ty / 3.2) * 0.75 + hash(tx, ty) * 0.25;
  return clamp((h * 0.6 + 0.2 - r) * 4 + 0.5, 0, 1);
}

// ================================================================ solidity / pathing
function objVisible(o) {
  if (o.vis && !o.vis()) return false;
  if (o.secret && !S.revealed[o.id]) return false;
  return true;
}
function rebuildSolids() {
  if (S && S.flags.bridgeMended) { MAPS.village.rows[13][5] = 'n'; MAPS.village.rows[13][6] = 'n'; }
  for (const id in MAPS) {
    const m = MAPS[id];
    m.solid = new Uint8Array(m.w * m.h);
    m.objs.forEach(o => {
      if (!o.solid || o.layer === 'wall') return;
      if (o.vis && !o.vis()) return;
      for (let y = o.ty; y < o.ty + o.th; y++) for (let x = o.tx; x < o.tx + o.tw; x++) m.solid[y * m.w + x] = 1;
    });
  }
  if (S && S.boulders) for (const id in S.boulders) {   // boulders are 2x2 and solid wherever they sit (unless being carried)
    if (carrying && carrying.kind === 'boulder' && carrying.id === id) continue;
    const b = S.boulders[id], m = MAPS[b.map];
    for (let y = b.y; y < b.y + 2; y++) for (let x = b.x; x < b.x + 2; x++) if (x >= 0 && y >= 0 && x < m.w && y < m.h) m.solid[y * m.w + x] = 1;
  }
}
function solidAt(map, tx, ty) {
  const m = MAPS[map];
  if (tx < 0 || ty < 0 || tx >= m.w || ty >= m.h) return true;
  const c = m.rows[ty][tx];
  if (c === 'x') return !(S.revealed.hollowgate && G.flag('chainChip'));
  if (c === 't') return !S.cut[map + ':' + tx + ',' + ty];
  if (c === 'L') return !G.flag('frogsSang');
  if (SOLID_TILES.has(c)) return true;
  return m.solid && m.solid[ty * m.w + tx] === 1;
}
function boxFree(map, x, y, r) {
  for (let ty = Math.floor(y - r); ty <= Math.floor(y + r); ty++)
    for (let tx = Math.floor(x - r); tx <= Math.floor(x + r); tx++)
      if (solidAt(map, tx, ty)) return false;
  return true;
}
function findPath(map, sx, sy, gx, gy) {
  const m = MAPS[map];
  sx = Math.floor(sx); sy = Math.floor(sy); gx = Math.floor(gx); gy = Math.floor(gy);
  const prev = new Int32Array(m.w * m.h).fill(-1);
  const start = sy * m.w + sx, goal = gy * m.w + gx;
  const q = [start]; prev[start] = start;
  while (q.length) {
    const c = q.shift();
    if (c === goal) break;
    const cx = c % m.w, cy = (c / m.w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= m.w || ny >= m.h) continue;
      const n = ny * m.w + nx;
      if (prev[n] !== -1) continue;
      if (n !== goal && solidAt(map, nx, ny)) continue;
      prev[n] = c; q.push(n);
    }
  }
  if (prev[goal] === -1) return null;
  const path = [];
  for (let c = goal; c !== start; c = prev[c]) path.push({ x: c % m.w + 0.5, y: ((c / m.w) | 0) + 0.5 });
  return path.reverse();
}

// ================================================================ creatures
function spawnCreatures() {
  creatures = CREATURES.filter(d => d.map === S.map && !(d.species === 'chipmunk' && G.flag('home2Open'))).map(d => {
    const c = { def: d, id: d.id, x: d.x, y: d.y, hx: d.x, hy: d.y, mode: S.freed[d.id] ? 'free' : 'hexed', t: Math.random() * 10, tx: d.x, ty: d.y, path: null, gone: false, face: 1 };
    if (d.lead && G.flag(d.lead.flag)) { c.hx = c.x = d.lead.x; c.hy = c.y = d.lead.y; }
    if (d.species === 'chipmunk' && G.flag('chipsInHollow')) {
      const i = CREATURES.filter(k => k.species === 'chipmunk').indexOf(d);
      c.hx = c.x = 2.6 + (i % 3) * 1.4; c.hy = c.y = 2.6 + Math.floor(i / 3) * 1.6;
    }
    if (d.lead && S.freed[d.id] && !G.flag(d.lead.flag)) { c.mode = 'lead'; }
    if (d.species === 'bird' && d.map === 'village' && G.flag('chainBird')) c.gone = true;
    if (d.species === 'hedgehog' && G.flag('chainHedge')) c.gone = true;
    if (d.species === 'frog' && d.map === 'westbank' && G.flag('frogsSang')) { const i = ['w_frog1', 'w_frog2', 'w_frog3', 'w_frog4'].indexOf(d.id); c.x = c.hx = 10.5 + i; c.y = c.hy = 10.5; }   // the songbirds now live by the library
    return c;
  });
  RESIDENTS.filter(r => r.map === S.map && r.when()).forEach(r => creatures.push({ def: r, id: r.id, x: r.x, y: r.y, hx: r.x, hy: r.y, mode: 'free', t: Math.random() * 10, tx: r.x, ty: r.y, face: 1, resident: true }));
}
// Critters walk to a building's door and go inside; afterward they peek from its windows.
function moveIn(species, n, bid, starts) {
  const o = MAPS.village.objs.find(o => o.id === bid);
  const door = { x: o.tx + o.tw / 2, y: o.ty + o.th + 0.45 };
  for (let i = 0; i < n; i++) {
    const [x, y] = starts[i % starts.length];
    const c = { def: { species, id: 'mv' + i }, id: 'mv' + bid + i, x, y, hx: x, hy: y, mode: 'enter', t: Math.random() * 10, face: -1, wait: i * 0.45,
      door, path: findPath('village', x, y, door.x, door.y) || [] };
    creatures.push(c);
  }
}
function speciesName(s) { return { chipmunk: 'chipmunk', butterfly: 'butterfly', bunny: 'bunny', frog: 'frog', firefly: 'firefly', bird: 'songbird', mouse: 'mouse', squirrel: 'squirrel', badger: 'badger' }[s] || s; }

function unhex(c) {
  const d = c.def;
  S.freed[d.id] = true;
  burst(c.x, c.y, '#fff6c8', 26);
  burst(c.x, c.y, '#d9b8ff', 14);
  sparkleSound();
  c.mode = 'free';
  toast(`✨ Freed a ${speciesName(d.species)}!`);
  if (d.reward) { G.give(d.reward.item, d.reward.n); toast(`The ${speciesName(d.species)} blinks up at you. ${d.reward.text}`, 4000); }
  if (d.lead) { c.mode = 'lead'; toast('🐇 The bunny looks back at you and hops a few steps, as if asking you to follow.', 4500); }
  save();
  // zone challenge: free every hexed creature
  if (FREE_ALL_ZONES.includes(d.zone)) {
    const all = CREATURES.filter(k => k.zone === d.zone);
    if (all.every(k => S.freed[k.id])) G.setZone(d.zone, 0);
  }
  // secret chain: six chipmunks (no hint until it completes)
  const chips = CREATURES.filter(k => k.species === 'chipmunk');
  if (!G.flag('chainChip') && chips.every(k => S.freed[k.id])) setTimeout(startChain, 900);
  const frogs = CREATURES.filter(k => k.map === 'westbank' && k.species === 'frog');
  if (!G.flag('frogsSang') && d.map === 'westbank' && d.species === 'frog' && frogs.every(k => S.freed[k.id])) setTimeout(startFrogChain, 900);
  const hogs = CREATURES.filter(k => k.species === 'hedgehog');
  if (!G.flag('chainHedge') && d.species === 'hedgehog' && hogs.every(k => S.freed[k.id])) setTimeout(() => {
    S.flags.chainHedge = true; save(); addClue('hedgehogs'); chime(4);
    notice('🦔 Far off, four hedgehogs sneeze at once. They\'re heading somewhere together... a new clue is in your Journal.', 'journal');
    creatures.filter(c => c.def.species === 'hedgehog').forEach(c => { c.gone = true; burst(c.x, c.y, '#fff6c8', 12); });
  }, 900);
  const birds = CREATURES.filter(k => k.species === 'bird' && k.map === 'village');
  if (!G.flag('chainBird') && d.species === 'bird' && birds.every(k => S.freed[k.id])) setTimeout(startBirdChain, 900);
}

function startChain() {
  S.flags.chainChip = true; rebuildSolids(); save();
  addClue('chipmunks');
  chime(4);
  notice('🎐 Something stirs in the forest... six chipmunks come scampering toward you!');
  const chips = creatures.filter(c => c.def.species === 'chipmunk');
  chips.forEach((c, i) => {
    const d = Math.hypot(c.x - S.px, c.y - S.py);
    if (d > 9) {
      const spot = spotNear(S.px, S.py, 5 + i * 0.3, i);
      c.x = spot.x; c.y = spot.y;
    }
    c.mode = 'gather'; c.path = findPath('out', c.x, c.y, S.px, S.py);
  });
  chain = { phase: 'gather', t: 0 };
}
function startFrogChain() {
  S.flags.frogsSang = true; rebuildSolids(); save();
  addClue('frogs');
  chime(4);
  notice('🐸 Four frogs croak together in the reeds, a deep, happy chorus. A new clue is in your Journal.', 'journal');
  ['w_frog1', 'w_frog2', 'w_frog3', 'w_frog4'].forEach((id, i) => { const c = creatures.find(c => c.id === id); if (c) { c.mode = 'fly'; c.flyStay = true; c.flyTo = { x: 10.5 + i, y: 10.5 }; } });
  setTimeout(() => { burst(12, 10.5, '#c8f0a0', 30); toast('🪷 Lily pads rise up out of the pond!', 3500); }, 2500);
}
function startBirdChain() {
  S.flags.chainBird = true; rebuildSolids(); save();
  addClue('birds');
  chime(4);
  notice('🎶 Three songbirds circle above you, singing together. A feather-light note drifts down: a new clue is in your Journal.', 'journal');
  creatures.filter(c => c.def.species === 'bird' && !c.resident).forEach((c, i) => { c.mode = 'fly'; c.flyTo = { x: 7.8 + i * 0.4, y: 5.3 }; });
}
function spotNear(x, y, r, seed) {
  for (let k = 0; k < 40; k++) {
    const a = seed * 1.7 + k * 0.9, rr = r - k * 0.08;
    const sx = x + Math.cos(a) * rr, sy = y + Math.sin(a) * rr;
    if (!solidAt('out', Math.floor(sx), Math.floor(sy)) && findPath('out', sx, sy, x, y)) return { x: Math.floor(sx) + 0.5, y: Math.floor(sy) + 0.5 };
  }
  return { x, y };
}
const HOLLOW_DOOR = { x: 8.5, y: 4.5 };
function updateChain(dt) {
  if (!chain) return;
  if (S.map !== 'out') { finishChain(); return; }
  chain.t += dt;
  const chips = creatures.filter(c => c.def.species === 'chipmunk');
  if (chain.phase === 'gather') {
    const near = chips.every(c => Math.hypot(c.x - S.px, c.y - S.py) < 2.2);
    if (near || chain.t > 6) {
      burst(S.px, S.py - 1.5, '#fffbe0', 30);
      chime(3);
      notice('📜 A little note drifts down out of the sky. A new clue is in your Journal. The chipmunks want you to follow!', 'journal');
      chain.phase = 'lead'; chain.t = 0;
      chips.forEach(c => { c.mode = 'chainlead'; c.path = findPath('out', c.x, c.y, HOLLOW_DOOR.x, HOLLOW_DOOR.y); });
    }
  } else if (chain.phase === 'lead') {
    const arrived = chips.filter(c => c.mode === 'chainlead' && c.path && c.path.length === 0);
    if (arrived.length === chips.length || chain.t > 90) {
      chain.phase = 'vanish'; chain.t = 0;
      chips.forEach((c, i) => { c.mode = 'vanish'; c.vt = i * 0.35; });
    }
  } else if (chain.phase === 'vanish') {
    if (chips.every(c => c.gone)) finishChain();
  }
}
function finishChain() {
  S.flags.chipsInHollow = true; rebuildSolids(); save();
  chain = null;
  spawnCreatures();
}

function updateCreatures(dt) {
  const leadWait = (c) => Math.hypot(c.x - S.px, c.y - S.py) > 5.5;
  for (const c of creatures) {
    c.t += dt;
    if (c.gone) continue;
    const sp = c.def.species;
    if (c.mode === 'hexed') {
      c.x = c.hx + Math.sin(c.t * 0.7) * 0.25; c.y = c.hy + Math.cos(c.t * 0.5) * 0.15;
      continue;
    }
    if (c.mode === 'gather') { followPath(c, dt, 3.2, () => Math.hypot(c.x - S.px, c.y - S.py) < 1.6); continue; }
    if (c.mode === 'chainlead') { if (!leadWait(c)) followPath(c, dt, 2.6); continue; }
    if (c.mode === 'vanish') {
      c.vt -= dt;
      if (c.vt <= 0) {
        const tx = 7.5, ty = 4.5;
        const dx = tx - c.x, dy = ty - c.y, d = Math.hypot(dx, dy);
        if (d < 0.2) { c.gone = true; burst(tx, ty, '#e8ffd8', 12); blip(1500); }
        else { c.x += dx / d * Math.min(d, 3 * dt); c.y += dy / d * Math.min(d, 3 * dt); c.face = dx < 0 ? -1 : 1; }
      }
      continue;
    }
    if (c.mode === 'enter') {
      if (c.wait > 0) { c.wait -= dt; continue; }
      if (c.path && c.path.length) { followPath(c, dt, 3.2); continue; }
      const dx = c.door.x - c.x, dy = (c.door.y - 0.6) - c.y, d = Math.hypot(dx, dy);
      if (d < 0.15) { c.gone = true; burst(c.x, c.y, '#fff6c8', 6); blip(1600); }
      else { c.x += dx / d * Math.min(d, 2.5 * dt); c.y += dy / d * Math.min(d, 2.5 * dt); }
      continue;
    }
    if (c.mode === 'fly') {
      const dx = c.flyTo.x - c.x, dy = c.flyTo.y - c.y, d = Math.hypot(dx, dy);
      if (d < 0.2 && c.flyStay) { c.mode = 'free'; c.hx = c.x; c.hy = c.y; c.tx = c.x; c.ty = c.y; c.wt = c.t + 999; continue; }
      if (d < 0.2) { c.gone = true; burst(c.x, c.y, '#fff6c8', 10); if (S.map === 'village' && !creatures.some(k => k.mode === 'fly' && !k.gone)) spawnCreatures(); }
      else { c.x += dx / d * Math.min(d, 4 * dt); c.y += dy / d * Math.min(d, 4 * dt); c.face = dx < 0 ? -1 : 1; }
      continue;
    }
    if (c.mode === 'lead') {
      const L = c.def.lead;
      if (!c.path) c.path = findPath(S.map, c.x, c.y, L.x, L.y) || [];
      if (!leadWait(c)) followPath(c, dt, 2.4);
      if (c.path.length === 0) {
        c.mode = 'free'; c.hx = L.x; c.hy = L.y; G.setFlag(L.flag);
        burst(L.x, L.y, '#fff6c8', 20); chime(2); toast('🐇 The bunny stops and sniffs at something in the grass.', 3500);
      }
      continue;
    }
    // free: gentle wander near home
    if (sp === 'butterfly' || sp === 'firefly' || sp === 'bird') {
      c.x = c.hx + Math.sin(c.t * 0.6) * 1.6 + Math.sin(c.t * 1.7) * 0.3;
      c.y = c.hy + Math.cos(c.t * 0.45) * 1.1;
      c.face = Math.cos(c.t * 0.6) > 0 ? 1 : -1;
      continue;
    }
    if (!c.wt || c.wt < c.t) {
      c.wt = c.t + 1.5 + Math.random() * 3;
      const tx = c.hx + (Math.random() - 0.5) * 3, ty = c.hy + (Math.random() - 0.5) * 3;
      if (!solidAt(S.map, Math.floor(tx), Math.floor(ty)) && !(c.def.species === 'chipmunk' && G.flag('chipsInHollow') && !inHollow(tx, ty))) { c.tx = tx; c.ty = ty; }
    }
    const dx = c.tx - c.x, dy = c.ty - c.y, d = Math.hypot(dx, dy);
    if (d > 0.05) {
      const st = Math.min(d, 1.4 * dt);
      const nx = c.x + dx / d * st, ny = c.y + dy / d * st;
      if (boxFree(S.map, nx, ny, 0.2)) { c.x = nx; c.y = ny; } else c.tx = c.x, c.ty = c.y;
      c.face = dx < 0 ? -1 : 1;
    }
  }
}
function inHollow(x, y) { return x > 2.2 && x < 6.8 && y > 2.2 && y < 5.8; }
function followPath(c, dt, speed, stopFn) {
  if (stopFn && stopFn()) return;
  if (!c.path || !c.path.length) return;
  const p = c.path[0];
  const dx = p.x - c.x, dy = p.y - c.y, d = Math.hypot(dx, dy);
  const st = speed * dt;
  if (d <= st) { c.x = p.x; c.y = p.y; c.path.shift(); }
  else { c.x += dx / d * st; c.y += dy / d * st; }
  if (Math.abs(dx) > 0.01) c.face = dx < 0 ? -1 : 1;
  if (c.mode === 'gather' && !c.path.length) c.path = findPath(S.map, c.x, c.y, S.px, S.py) || [];
}

// ================================================================ notices (non-blocking)
function notice(text, kind) {
  toast(text, 5000, 'notice');
  S.log = S.log || [];
  S.log.unshift(text); if (S.log.length > 40) S.log.pop();
  if (kind === 'book') S.newBook = true;
  if (kind === 'journal') S.newJournal = true;
  hudCache = ''; save();
}

// ================================================================ lanterns, clues, pages
function kindle(id) {
  S.lanterns[id] = true;
  const o = MAPS.out.objs.find(o => o.id === id);
  burst(o.tx + 0.5, o.ty + 0.3, '#ffd27a', 24);
  chime(1);
  addLateEffect('lantern');
  save();
  const n = ['lantern1', 'lantern2', 'lantern3'].filter(k => S.lanterns[k]).length;
  if (n === 3) {
    S.flags.groveLit = true;
    G.setZone('grove', 0);
    notice('🏮 The third lantern catches. The shadows lift from the grove.');
  } else toast(`🏮 The old lantern flickers to life (${n} of 3)`, 3000);
}
function addLateEffect(k) {
  if (S.late[k]) return;
  S.late[k] = true; S.lateNew = S.lateNew || {}; S.lateNew[k] = true;
  setTimeout(() => notice('📖 Your Spellbook wrote down something new about this spell.', 'book'), 900);
  save();
}
function addClue(id) {
  if (S.clues.find(c => c.id === id)) return;
  S.clues.push({ id, text: CLUES[id], done: false, isNew: true }); S.newJournal = true; save();
}
function resolveClue(id) {
  const c = S.clues.find(c => c.id === id);
  if (c && !c.done) { c.done = true; save(); setTimeout(() => { chime(4); notice('📜 Clue solved! It\'s checked off in your Journal.', 'journal'); }, 700); }
}
function revealPage(p) {
  const pg = S.pages[p];
  if (!pg || pg.cast) return false;
  pg.cast = true; pg.isNew = true; save();
  return true;
}
function uncastCount() { return PAGE_ORDER.filter(p => p !== 'write' && S.pages[p] && !S.pages[p].cast).length; }

// ================================================================ spells
function useSpell(i) {
  const item = S.pouch[i];
  if (!item) return;
  const def = SPELL_ITEMS[item.type];
  closePanel();
  if (carrying) { say(['You can\'t cast anything else while you\'re carrying something. Let go first.']); return; }
  if (item.type === 'carryrope') return castCarry(i);
  if (item.type === 'softpowder') return castSoften(i);
  if (item.type === 'writepowder') return castWrite(i);
  if (item.charges <= 0) { say([`Your ${def.name} is dark. Recharge it at the hut hearth.`]); return; }
  if (item.type === 'lightorb') {
    item.charges--; lightT = 60; chime(1);
    burst(S.px, S.py, '#fff0a8', 20);
    if (revealPage('light')) learned('light');
    save();
  } else if (item.type === 'mendpowder') {
    const target = MAPS[S.map].objs.find(o => o.mend && !G.flag(o.mend) && (!o.mendReady || o.mendReady()) && Math.hypot(S.px - clamp(S.px, o.tx, o.tx + o.tw), S.py - clamp(S.py, o.ty, o.ty + o.th)) < 1.4);
    if (!target) {
      const bridge = MAPS[S.map].objs.find(o => o.id === 'brokenbridge' && Math.hypot(S.px - (o.tx + 1), S.py - (o.ty + 0.5)) < 2);
      say(bridge && !G.flag('bridgeBuilt') ? ['The powder can mend what\'s there... but half this bridge is simply gone. Lay new planks first.'] : ['You hold a pinch of the powder. Nothing nearby is broken.', '(Stand right beside something broken, then cast it.)']);
      return;
    }
    S.pouch.splice(i, 1);
    mendThing(target);
    if (revealPage('mend')) setTimeout(() => learned('mend'), 1500);
  } else if (item.type === 'kindlecube') {
    const notReady = MAPS[S.map].objs.find(o => o.kindle && !G.flag(o.kindle) && o.kindleReady && !o.kindleReady() && Math.hypot(S.px - clamp(S.px, o.tx, o.tx + o.tw), S.py - clamp(S.py, o.ty, o.ty + o.th)) < 1.4);
    if (notReady) { say(['The cube stays cool in your hand. The camp is too broken for a fire to stay lit here. Fix the tents first.']); return; }
    const target = MAPS[S.map].objs.find(o => o.kindle && !G.flag(o.kindle) && (!o.kindleReady || o.kindleReady()) && Math.hypot(S.px - clamp(S.px, o.tx, o.tx + o.tw), S.py - clamp(S.py, o.ty, o.ty + o.th)) < 1.4);
    if (!target) { say(['You turn the warm cube over in your hand. Nothing nearby wants to burn forever.', '(Stand right beside something that needs a fire, then cast it.)']); return; }
    S.pouch.splice(i, 1);
    kindleBuilding(target);
    if (revealPage('kindle')) setTimeout(() => learned('kindle'), 1500);
  } else if (item.type === 'seekerorb') {
    item.charges--; seeker = { t: 0 }; blip(600);
    save();
  }
}
// ---------------------------------------------------------------- Soften and mining
const VEIN_REGROW = 4 * 60 * 1000;
function veinMined(id) { return S.veins[id] && Date.now() - S.veins[id] < VEIN_REGROW; }
function castSoften(i) {
  const near = MAPS[S.map].objs.filter(o => o.ore && !veinMined(o.id) && Math.hypot(S.px - (o.tx + 0.5), S.py - (o.ty + 0.5)) < 3.6);
  if (!near.length) { say(['You hold the powder ready... but there\'s no ore vein close enough to soften.', '(Stand within a few steps of a dark vein of ore, then cast.)']); return; }
  const it = S.pouch[i]; it.charges--; if (it.charges <= 0) S.pouch.splice(i, 1);
  near.forEach(o => { S.soft[o.id] = true; burst(o.tx + 0.5, o.ty + 0.4, '#ffe9b0', 16); });
  sparkleSound(); save();
  say(['You scatter the dry, glittering powder. It settles over the rock... and the dark veins nearby go pale and soft, sparkling like sugar.', near.length > 1 ? `${near.length} veins are soft enough to dig.` : 'One vein is soft enough to dig.']);
  if (revealPage('soften')) setTimeout(() => learned('soften'), 1500);
}
function mineVein(o) {
  const have = G.count(o.ore), cap = G.cap(o.ore);
  if (have >= cap) { say(['Your pack is already as heavy as you can manage. Ore weighs a lot!', F('wagonFixed') ? 'Load what you have into the wagon first.' : 'To haul more, you\'d need something with wheels.']); return; }
  S.mineSkill++;
  const sk = S.mineSkill, n = 1 + (sk >= 10 && Math.random() < 0.5 ? 1 : 0) + (sk >= 30 && Math.random() < 0.4 ? 1 : 0);
  const got = Math.min(n, cap - have);
  G.give(o.ore, got); S.veins[o.id] = Date.now(); delete S.soft[o.id];
  burst(o.tx + 0.5, o.ty + 0.5, '#d98a4a', 18); blip(220); setTimeout(() => blip(260), 140); rebuildSolids(); save();
  if (!G.flag('cquarryColor')) { S.flags.cquarryColor = true; G.setZone('cquarry', 0); save(); setTimeout(() => notice('⛏️ The first ore in years! The quarry seems to wake up and remember what it\'s for. Color floods back over the sand.'), 1200); }
  toast(`⛏️ ${got} copper ore` + (got < n ? '. Your pack is full! The rest stays in the rock.' : '!'), 3500);
  if (sk === 10) setTimeout(() => notice('⛏️ You\'re getting the hang of the pick. Sometimes you\'ll dig out more ore now.'), 1500);
  if (sk === 30) setTimeout(() => notice('⛏️ You swing the pick like a real miner now. Even more ore per vein!'), 1500);
}
// The ore wagon: once fixed, it follows you when you pull it.
function wagonNear() { return S.wagon && S.wagon.map === S.map && Math.hypot(S.px - S.wagon.x, S.py - S.wagon.y) < 1.4; }
function wagonAct() {
  const w = S.wagon, opts = [];
  if (G.count('copper')) opts.push([`Load ore (${G.count('copper')})`, () => { const n = Math.min(G.count('copper'), 30 - w.ore); G.take('copper', n); w.ore += n; blip(300); save(); toast(`🛒 ${n} copper ore into the wagon. It holds ${w.ore}.`); }]);
  if (w.ore && S.map === 'village' && Math.hypot(S.px - 11, S.py - 18.5) < 4.5) opts.push([`Unload at the smithy (${w.ore})`, () => { S.oreBin += w.ore; const n = w.ore; w.ore = 0; save(); say([`You tip ${n} copper ore into the big bin beside the smithy.`, 'BRUNO: Now that\'s a load! I\'ll keep it in my bin for you. Anything you have me make with copper, I\'ll take from here first.']); }]);
  opts.push([w.pulling ? 'Let go of the wagon' : 'Pull the wagon', () => { w.pulling = !w.pulling; save(); toast(w.pulling ? '🛒 You take hold of the wagon handle.' : '🛒 You set the wagon down.'); }]);
  if (opts.length === 1) return { label: opts[0][0], fn: opts[0][1] };
  return { label: '🛒 The ore wagon', fn: () => choice(`The ore wagon. ${w.ore ? 'It holds ' + w.ore + ' copper ore.' : 'It\'s empty.'}`, opts.map(o => o[0]).concat(['Never mind']), k => { if (k < opts.length) opts[k][1](); }) };
}
function updateWagon() {
  const w = S.wagon; if (!w || !w.pulling) return;
  if (w.map !== S.map) { w.map = S.map; w.x = S.px - 0.9; w.y = S.py + 0.4; }
  const d = Math.hypot(S.px - w.x, S.py - w.y);
  if (d > 1.15) { const k = (d - 1.15) / d; w.x += (S.px - w.x) * k; w.y += (S.py - w.y) * k; }
}

// ---------------------------------------------------------------- Carry (one heavy thing per charm; the rope stays)
let carrying = null;
const GATE = { hx: 29.5, hy: 12.05, len: 3.9 };
function gateEnd(a) { const t = a * Math.PI / 2; return { x: GATE.hx - Math.sin(t) * GATE.len, y: GATE.hy + Math.cos(t) * GATE.len }; }
function segDist(px, py, ax, ay, bx, by) { const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy; const k = clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1); return Math.hypot(px - ax - dx * k, py - ay - dy * k); }
function castCarry(i) {
  const near = (o) => Math.hypot(S.px - clamp(S.px, o.tx, o.tx + o.tw), S.py - clamp(S.py, o.ty, o.ty + o.th));
  const objs = MAPS[S.map].objs.filter(o => objVisible(o));
  const target = objs.find(o => o.carry && near(o) < 4.2);   // a rope's length: up to about 3 steps away
  const bid = Object.keys(S.boulders).filter(id => S.boulders[id].map === S.map).map(id => ({ id, d: Math.hypot(S.px - clamp(S.px, S.boulders[id].x, S.boulders[id].x + 2), S.py - clamp(S.py, S.boulders[id].y, S.boulders[id].y + 2)) })).filter(b => b.d < 3.2).sort((a, b) => a.d - b.d)[0];
  if (bid && (!target || bid.d < near(target))) {
    choice('The rope loops around the boulder, and it goes light as a loaf of bread. How do you want to move it?', ['🚶 Move: it floats along behind you', '🎯 Position: stand still and steer it', 'Never mind'], k => {
      if (k > 1) return;
      const b = S.boulders[bid.id];
      carrying = { kind: 'boulder', id: bid.id, item: S.pouch[i], mode: k ? 'position' : 'move', bx: b.x, by: b.y };
      rebuildSolids(); showCarryBar();
      toast(k ? '🎯 Steer the boulder with your finger (or arrow keys), up to 3 steps away. Tap Place to set it down.' : '🚶 The boulder floats along behind you, even to other places. Tap Set down when you like.', 5000);
    });
    return;
  }
  if (!target) {
    const heavy = objs.find(o => ['wrockslide', 'fallen'].includes(o.id) && near(o) < 1.6);
    say(heavy ? ['You loop the rope around it and pull... It\'s wedged in far too tight to lift yet.', '(Moving these comes in a later version. Your Carry Rope is still in your Pouch.)'] : ['You hold the knotted rope. There\'s nothing big and heavy right beside you.', '(Stand right next to something heavy, then cast it.)']);
    return;
  }
  if (target.carry === 'gate' && !G.flag('gateUnlocked')) { say(['You loop the rope around the gate... but it\'s still chained and locked. Unlock it first.']); return; }
  choice('The rope tightens around the gate. How do you want to move it?', ['🚶 Move: walk, and it comes along', '🎯 Position: stand still and steer it', 'Never mind'], k => {
    if (k > 1) return;
    carrying = { item: S.pouch[i], target, mode: k ? 'position' : 'move', a: 0.06, bumped: false, sx: S.px };
    showCarryBar();
    toast(k ? '🎯 Steer with your finger (or arrow keys) to swing the gate open. Mind you don\'t stand in its way!' : '🚶 Walk backward, away from the gate, to pull it open.', 5000);
  });
}
function showCarryBar() {
  let b = document.getElementById('carrybar');
  if (!b) {
    b = document.createElement('div'); b.id = 'carrybar';
    b.innerHTML = '<span id="carrytxt"></span><button id="carrylet">Let go</button>';
    document.body.appendChild(b);
    b.querySelector('#carrylet').addEventListener('click', e => { e.stopPropagation(); if (carrying && carrying.kind === 'boulder') placeBoulder(); else letGo(); });
  }
  b.querySelector('#carrytxt').textContent = carrying.mode === 'move' ? '🪢 Carry: Move' : '🪢 Carry: Position';
  b.querySelector('#carrylet').textContent = carrying.kind === 'boulder' ? (carrying.mode === 'move' ? 'Set down' : 'Place') : 'Let go';
  b.style.display = 'flex';
}
function hideCarryBar() { const b = document.getElementById('carrybar'); if (b) b.style.display = 'none'; }
function letGo() { if (!carrying) return; carrying = null; hideCarryBar(); toast('You let go. The charm is still in your rope.'); }
function boulderFits(map, x, y) {
  const m = MAPS[map];
  for (let ty = y; ty < y + 2; ty++) for (let tx = x; tx < x + 2; tx++) {
    if (tx < 1 || ty < 1 || tx >= m.w - 1 || ty >= m.h - 1 || solidAt(map, tx, ty)) return false;
    if (S.px > tx - 0.3 && S.px < tx + 1.3 && S.py > ty - 0.3 && S.py < ty + 1.3) return false;
    if (m.objs.some(o => objVisible(o) && o.layer !== 'wall' && tx >= o.tx && tx < o.tx + o.tw && ty >= o.ty && ty < o.ty + o.th)) return false;
  }
  return true;
}
function placeBoulder() {
  const c = carrying; let spot = null;
  const cx = Math.round(c.bx), cy = Math.round(c.by);
  const tries = c.mode === 'move' ? [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]] : [[0, 0]];
  for (const [dx, dy] of tries) if (boulderFits(S.map, cx + dx, cy + dy)) { spot = [cx + dx, cy + dy]; break; }
  if (!spot) { blip(200); toast('It won\'t fit there. Find an open spot.'); return; }
  S.boulders[c.id] = { map: S.map, x: spot[0], y: spot[1], moved: true };
  carrying = null; hideCarryBar();
  const idx = S.pouch.indexOf(c.item); if (idx >= 0) S.pouch.splice(idx, 1);
  rebuildSolids(); burst(spot[0] + 1, spot[1] + 1, '#d8d2c8', 16); blip(160); save();
  toast('🪨 Down it goes, thump. The rope slips free, its charm spent.', 3500);
  if (revealPage('carry')) setTimeout(() => learned('carry'), 1500);
  if (!G.flag('rocksCleared') && Object.values(S.boulders).every(b => b.moved)) {
    S.flags.rocksCleared = true; rebuildSolids(); save(); chime(4);
    setTimeout(() => notice('🪨 The last boulder is out of the way! The road between the Crossroads and the Western Side is open.'), 1200);
  }
}
function drawBoulder(bx, by, lifted, t) {
  const x = bx * TS - camX, y = by * TS - camY, w = TS * 2, h = TS * 2, lift = lifted ? TS * (0.25 + Math.sin(t * 3) * 0.05) : 0;
  ctx.fillStyle = `rgba(0,0,0,${lifted ? 0.12 : 0.22})`; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.85, w * 0.45, h * 0.14, 0, 0, 7); ctx.fill();
  const rg = ctx.createRadialGradient(x + w * 0.35, y + h * 0.3 - lift, 4, x + w / 2, y + h * 0.5 - lift, w * 0.55);
  rg.addColorStop(0, '#d8d2c8'); rg.addColorStop(1, '#7a746c'); ctx.fillStyle = rg;
  ctx.beginPath(); ctx.moveTo(x + w * 0.08, y + h * 0.8 - lift); ctx.quadraticCurveTo(x, y + h * 0.3 - lift, x + w * 0.35, y + h * 0.12 - lift); ctx.quadraticCurveTo(x + w * 0.7, y - lift, x + w * 0.9, y + h * 0.35 - lift); ctx.quadraticCurveTo(x + w, y + h * 0.75 - lift, x + w * 0.75, y + h * 0.85 - lift); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(80,72,66,0.5)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.3, y + h * 0.4 - lift); ctx.lineTo(x + w * 0.45, y + h * 0.55 - lift); ctx.stroke();
  if (lifted) { ctx.strokeStyle = '#c9a46a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w / 2, y + h * 0.3 - lift); ctx.lineTo(S.px * TS - camX, S.py * TS - camY - TS * 0.2); ctx.stroke();
    if (Math.sin(t * 4) > 0.3) star(x + w * 0.7, y + h * 0.2 - lift, TS * 0.07, 'rgba(255,240,200,0.9)'); }
}
function updateCarry(dt) {
  const c = carrying;
  if (c.kind === 'boulder') {
    if (c.mode === 'move') {
      const cx = c.bx + 1, cy = c.by + 1, d = Math.hypot(S.px - cx, S.py - cy);
      if (d > 1.8) { const k = (d - 1.8) / d; c.bx += (S.px - cx) * k; c.by += (S.py - cy) * k; }
    } else {
      const [mx, my] = moveInput();
      let nx = c.bx + mx * dt * 3, ny = c.by + my * dt * 3;
      if (Math.hypot(nx + 1 - S.px, ny + 1 - S.py) > 3.2) { nx = c.bx; ny = c.by; }
      c.bx = nx; c.by = ny;
    }
    return;
  }
  if (S.map !== c.target.map) { letGo(); return; }
  if (c.mode === 'move') {
    const want = clamp((Math.min(c.sx, 28.9) - S.px) / 4, 0, 1);
    if (want > c.a) c.a = Math.min(want, c.a + dt * 1.4);
  } else {
    const [mx, my] = moveInput();
    const push = clamp(-mx - my, -1, 1);
    let na = clamp(c.a + push * dt * 0.55, 0.04, 1);
    if (na > c.a) {
      const e = gateEnd(na);
      if (segDist(S.px, S.py, GATE.hx, GATE.hy, e.x, e.y) < 0.55) {
        na = c.a;
        if (!c.bumped) { c.bumped = true; blip(180); toast('Bonk! The gate swings right into you. Let go, step out of its way, and cast again.', 5000); }
      }
    }
    c.a = na;
  }
  if (c.a >= 0.97) finishGate();
}
function finishGate() {
  const c = carrying; carrying = null; hideCarryBar();
  const idx = S.pouch.indexOf(c.item); if (idx >= 0) S.pouch.splice(idx, 1);
  S.flags.gateOpen = true; rebuildSolids(); save();
  chime(4); burst(27.5, 13, '#ffe9c8', 40);
  say(['The great gate swings wide with a long, deep groan... and the rope slips off, its charm spent.', 'The road to the Copper Quarry lies open.']);
  if (revealPage('carry')) setTimeout(() => learned('carry'), 1500);
}
function kindleBuilding(o) {
  S.flags[o.kindle] = true; rebuildSolids(); save();
  chime(4); burst(o.tx + o.tw / 2, o.ty + o.th / 2, '#ffb04a', 36);
  if (o.id === 'bakery') {
    G.setZone('v_bakery', 0); spawnCreatures();
    say(['The cube flares in your hand and leaps into the oven. The bricks glow orange, and the fire settles in to stay.',
      'Warm bread smell drifts down the street... and two rabbits hop in from the meadow, tying on aprons as they settle in by the bakery door.',
      'ROSIE: Oh! An oven that never goes cold! Come in, come in. Bring me ingredients and I\'ll bake you something lovely.']);
  } else if (o.id === 'khearth') {
    G.setZone('k_kitchen', 0);
    say(['The cube tumbles into the great hearth and the old logs roar to life. Warmth floods the kitchen, and the gray drains out of the copper pots.']);
    G.keepCheck();
  } else if (o.id === 'firering') {
    say(['The cube drops into the ring of stones, and a bright campfire leaps up. It settles into a steady, endless crackle.', 'Warmth rolls across the camp... and the sleeping fox\'s ears twitch.']);
  } else if (o.id === 'paper') {
    G.setZone('v_paper', 0); spawnCreatures();
    say(['The cube settles into the little drying stove, and warm, dry air rolls through the workshop. The limp sheets on the racks crisp up at once.',
      'A large white goose marches up the street, honking importantly.',
      'MARIGOLD: Finally! Warm air! Do you know how long it takes paper to dry in a hex? Forever, that\'s how long. Come in, come in. We trade here.']);
  } else if (o.id === 'smithy') {
    G.setZone('v_smithy', 0); spawnCreatures();
    say(['The cube flies into the forge with a roar. White-hot coals bloom and settle into a steady, endless glow.',
      'A badger in a leather apron trundles up the street, sniffing the air.',
      'BRUNO: A proper forge again! Bring me iron-stone and I\'ll make you something useful. A bite of something sweet wouldn\'t hurt either.']);
  }
}
function mendThing(o) {
  S.flags[o.mend] = true; rebuildSolids(); save();
  chime(4); burst(o.tx + o.tw / 2, o.ty + o.th / 2, '#f2e6ff', 36);
  if (o.id === 'mill') {
    G.setZone('v_mill', 0); spawnCreatures();
    G.give('flour', 2);
    say(['You scatter the powder over the cracked wheel. The split wood creeps back together, and the hex lets go with a sigh.',
      'The wheel creaks... and turns! Water splashes through the paddles.',
      'A beaver in a dusty cap waddles up from the river. BARNABY: Well I never! My wheel! Here, take some flour, first sack\'s free.']);
  } else if (o.id === 'leather') {
    G.setZone('v_leather', 0); spawnCreatures();
    say(['The powder sparkles across the cracked window and the broken door. Glass knits back together, the hinge straightens, and the hex fades away.',
      'A raccoon in a tidy waistcoat strolls up, sniffing. RUFUS: Ah. My shop. Splendid. I work in mushroom leather, if you can find me some tinder fungus.']);
  } else if (o.id.startsWith('tent')) {
    say(['The powder drifts over the canvas. Rips knit closed, snapped poles straighten, and the tent pulls itself up tall and taut.'].concat(G.tentsMended() ? ['All the tents are standing again. The camp only needs a fire to feel like home.'] : []));
  } else if (o.id === 'kstairsdown') {
    G.setZone('keeplow', 0);
    say(['The powder sinks into the new planks and they knit into the old steps, solid as stone.', 'The way down is open.']);
  } else if (o.id === 'wagon') {
    const need = [G.has('wheel') ? null : 'a wheel for the empty axle', G.has('grease') ? null : 'grease for the axles', G.count('planks') >= 2 ? null : 'two planks for the sides'].filter(Boolean);
    say(['The cracked wheel knits itself whole, spokes and all. Good as new!', need.length ? 'Still needed before it rolls: ' + need.join(', ') + '.' : 'You have everything else it needs. Tap the wagon to fix it up!']);
  } else if (o.id === 'brokenpick') {
    say(['The split handle seals itself and the iron head tightens with a click. A fine pick, good as new.']);
  } else if (o.id === 'fountain') {
    G.setZone('sunnylane', 0);
    say(['The powder sinks into the crack and the stone knits together. With a gurgle, water bubbles up and splashes into the basin.', 'Sunny Lane brightens all at once, as if it remembered what sunshine felt like. Something glints in the clear water.']);
  } else if (o.id === 'musicbox') {
    G.setZone('k_ballroom', 0);
    say(['The cracked lid seals, the bent key straightens... and the music box begins to play a slow, sweet waltz.', 'Color sweeps across the ballroom floor like dancers in a circle. A single glowing feather drifts down to the floor.']);
    G.keepCheck();
  } else if (o.id === 'brokenbridge') {
    say(['You sprinkle the powder along the new planks. The wood hums, settles, and holds firm.', 'The bridge is whole again. The road west is open!']);
  }
}
function visitShop(st) {
  if (st === 'paper') { choice('MARIGOLD: Honk! What can I do for you?', ['Talk', 'Trade', 'Goodbye'], i => { if (i === 0) say(['MARIGOLD: Two bits of dry bark makes three good sheets of paper. Three inkberries, and I\'ll bottle you some proper ink.', 'MARIGOLD: Six sheets, a dab of honey and two strands of spider silk, and I\'ll bind you a book. What you\'ll fill it with, I couldn\'t say. Something magic, no doubt.', 'MARIGOLD: And yes, those are my quills down by the brook. I molt. It happens.']); else if (i === 1) openStation('paper'); }); return; }
  if (st === 'crafts') { choice('TILLY: Oh! Oh my, a customer! Hello!', ['Talk', 'Trade', 'Goodbye'], i => { if (i === 0) say(['TILLY: Just getting started here. Just opened the shop. Not much available yet, but come back soon and I\'ll have more!', 'TILLY: Today, I only have glass jars. Two apples for one? Lovely for honey, if you can find a bee tree.']); else if (i === 1) openStation('crafts'); }); return; }
  if (st === 'mill') { choice('BARNABY: Hullo! Mind the flour dust.', ['Talk', 'Trade', 'Goodbye'], i => { if (i === 0) say(['BARNABY: The mill grinds on its own, but I get hungry. Bring me one of Rosie\'s strawberry shortcakes and I\'ll give you three sacks of flour.', 'BARNABY: And for an apple turnover I\'ll cut you a bundle of planks. I\'m very good with wood.']); else if (i === 1) openStation('mill'); }); return; }
  if (st === 'leather') { choice('RUFUS: Good day. Looking for something fine?', ['Talk', 'Trade', 'Goodbye'], i => { if (i === 0) say(G.flag('bigPouch') ? ['RUFUS: Four tinder fungus and a berry tart, and I\'ll make you a leather satchel. Carries twice what you can now.'] : ['RUFUS: Tinder fungus grows on dead trees. Bring me three and one of Rosie\'s berry tarts, and I\'ll make you a proper leather spell pouch. Holds nine.', 'RUFUS: After that, I can make you a leather satchel, too.']); else if (i === 1) openStation('leather'); }); return; }
  const talk = {
    bakery: ['ROSIE: Bring me two inkberries and two wild strawberries, and I\'ll bake you a berry tart. Two apples makes a turnover.', 'ROSIE: Everyone in this village has a sweet tooth. Bruno most of all.'],
    smithy: G.flag('macheteGot')
      ? ['BRUNO: One iron-stone makes a good handful of nails.', 'BRUNO: I can wrap an orb in metal rings so it holds twice the magic. But I need copper for that, and copper comes from the old quarry out past the keep. Nobody gets out there these days.']
      : ['BRUNO: You\'ll want a machete for all these vines and brambles. Two iron-stones, a bit of dry bark for the handle, and one of Rosie\'s berry tarts.', 'BRUNO: Rusty red rocks along the old road are full of iron.'],
  }[st];
  choice(st === 'bakery' ? 'ROSIE: Hello, dear! What\'ll it be?' : 'BRUNO: Hmph. Hello. Need something?', ['Talk', 'Trade', 'Goodbye'], i => { if (i === 0) say(talk); else if (i === 1) openStation(st); });
}
function learned(p) {
  chime(4);
  notice(`✨ New spell learned: ${PAGES[p].name}! Read its page in your Spellbook.`, 'book');
}
function castWrite(i) {
  const next = PAGE_ORDER.find(p => !S.pages[p]);
  if (!next) { say(['The powder sparkles on a blank page... but no words come yet.', '(More spells are coming in the next version of Hexwood!)']); return; }
  if (uncastCount() >= 3) { say(['The book feels heavy and full. Cast some of the spells already written before writing another.']); return; }
  if (!G.has('wisp')) { say(['Write needs a Wisp Feather to cast. They are rare... keep an eye out.']); return; }
  S.pouch.splice(i, 1);
  G.take('wisp');
  S.pages[next] = { cast: false, isNew: true };
  const first = revealPage('write');
  chime(3);
  burst(S.px, S.py, '#e6d6ff', 30);
  notice(`✒️ The Wisp Feather melts into light and words write themselves: a new formula, "${PAGES[next].unknown}".`, 'book');
  if (first) setTimeout(() => notice('✨ New spell learned: Write! Read its page in your Spellbook.', 'book'), 1200);
  if (S.map === 'hut' && S.zones.hut > 0) setTimeout(() => G.setZone('hut', 0), 1500);
  save();
}
function finishSeeker() {
  const found = [];
  MAPS[S.map].objs.forEach(o => {
    if (!(o.secret || o.seekable) || S.revealed[o.id]) return;
    if (o.vis && !o.vis()) return;
    const d = Math.hypot(o.tx + 0.5 - S.px, o.ty + 0.5 - S.py);
    if (d <= 3.6) { S.revealed[o.id] = true; found.push(o); burst(o.tx + 0.5, o.ty + 0.5, '#bfe9ff', 26); }
  });
  rebuildSolids();
  if (S.map === 'village' && G.flag('craftsDoor') && !G.flag('craftsOpen') && Math.hypot(S.px - 30, S.py - 10.5) < 4) {
    S.flags.craftsOpen = true; G.setZone('v_crafts', 0); spawnCreatures(); chime(4); burst(30.4, 12.4, '#fff6c8', 30);
    setTimeout(() => say(['The Seeker\'s light sweeps through the shop... and there, on the counter, a little mouse flickers into view, wringing her paws.',
      'TILLY: Oh! You can see me! The hex made me invisible, and I\'ve been shouting for ages! Thank you, thank you!', 'TILLY: I\'m Tilly. This is my shop. Well, it will be, once it has things in it.']), 600);
  }
  const first = revealPage('seeker');
  if (found.some(o => o.id === 'hollowgate')) { chime(3); notice('🔮 The hedge was only pretending! A narrow gap opens between the leaves.'); }
  else if (found.length) { chime(3); toast('🔮 Something hidden is revealed!', 3000); }
  else toast('🔮 Nothing hidden here.', 2200);
  if (first) setTimeout(() => learned('seeker'), 800);
  save();
}

// ================================================================ Fennel
const TREATS = ['honeycake', 'dew', 'button', 'bead', 'honey', 'strawberry', 'inkberry', 'apple', 'berrytart', 'turnover'];
function treatsHeld() { return TREATS.filter(k => G.has(k)); }
function objPos(id) { const o = OBJECTS.find(o => o.id === id); return { map: o.map, x: o.tx + o.tw / 2, y: o.ty + o.th / 2 }; }
function fennelPos() {
  if (OUTDOOR.includes(S.map) && S.fairyOut && fairyRT) return { map: S.map, x: fairyRT.x, y: fairyRT.y };
  return objPos('fairy');
}
// Requests she makes as you progress. Handing over the item earns a hint and kindness.
function pendingRequest() {
  if (!G.flag('fairyFree')) return null;
  const given = (k) => S.given && S.given[k];
  // a request counts as met if you ever gave her that item, however you gave it
  if (!G.flag('bookFound') && !given('honeycake')) return { item: 'honeycake', ask: 'FENNEL: I\'m so hungry... Is there anything sweet in the cupboard? Those doors are far too heavy for me.' };
  if (G.flag('bookFound') && !(S.pages.write && S.pages.write.cast) && !given('dew')) return { item: 'dew', ask: 'FENNEL: I\'m parched. There\'s a thimble of dew on the windowsill, but it\'s heavier than I am.' };
  if (S.pages.write && S.pages.write.cast && !(S.pages.light && S.pages.light.cast) && !given('button')) return { item: 'button', ask: 'FENNEL: Ooh, that brass button in the sewing basket! It\'s so shiny. Could you bring it to me?' };
  if (G.flag('keyTaken') && !G.flag('unhexKnown')) return { item: 'honey', ask: 'FENNEL: Old Moss kept a jar of wildflower honey in the cellar. Bring me a taste and I\'ll teach you something wonderful. Something you\'ll need out there.' };
  return null;
}
function teachUnhex() {
  S.flags.unhexKnown = true; save();
  chime(4); burst(S.px, S.py - 0.5, '#d9b8ff', 30);
  return ['FENNEL: Wildflower honey! Oh, that tastes like summer.',
    'Fennel takes your hand and draws a little looping shape in the air. Your fingertips tingle.',
    'FENNEL: That\'s the un-hexing touch. Walk up to any hexed creature and tap it, gently.'];
}
// Kindness is kept quietly. It is never shown as a number.
function giveTreat(k) {
  const req = pendingRequest();
  G.take(k); S.favor = (S.favor || 0) + 1;
  S.given = S.given || {}; S.given[k] = true;
  burst(fennelPos().x, fennelPos().y, '#fff3b0', 16); blip(1400); save();
  let lines = [`You give Fennel the ${ITEMS[k].name}.`];
  if (k === 'honey' && !G.flag('unhexKnown')) return lines.concat(teachUnhex());
  if (S.fennelWants && S.fennelWants === k) {
    S.fennelWants = null; save();
    return lines.concat([`FENNEL: ${ITEMS[k].name}! Oh, I feel sparkly again. Now, what did you want enchanted?`]);
  }
  if (req && req.item === k) return lines;  // the thank-you and hint follow
  const thanks = ['FENNEL: For me? You\'re a treasure.', 'FENNEL: Oh, how lovely! Thank you, friend.', 'FENNEL: Mmm! You always know just what I like.', 'FENNEL: You spoil me. I won\'t forget it!'];
  return lines.concat([thanks[(S.favor || 0) % thanks.length]]);
}
function talkFairy() {
  const opts = ['Ask for a hint'], acts = [hintFairy];
  if (treatsHeld().length) { opts.push('Give a treat'); acts.push(treatMenu); }
  if (RECIPES.some(r => r.station === 'fairy' && S.pages[r.page])) { opts.push('Enchant something'); acts.push(() => openStation('fairy')); }
  opts.push('Goodbye'); acts.push(() => { });
  choice('FENNEL: Hello, friend! What can I do for you?', opts, i => acts[i]());
}
function treatMenu() {
  const t = treatsHeld();
  choice('Which treat?', t.map(k => `${ITEMS[k].icon} ${ITEMS[k].name}`).concat(['Never mind']), i => {
    if (i >= t.length) return;
    const req = pendingRequest();
    if (req && req.item === t[i] && req.item !== 'honey') say(giveTreat(t[i]).concat(['FENNEL: Just what I was hoping for! Now, let me think...'], smartHint()));
    else say(giveTreat(t[i]));
  });
}
function hintFairy() {
  const req = pendingRequest();
  if (req) {
    if (G.has(req.item)) {
      const lines = giveTreat(req.item);
      say(req.item === 'honey' ? lines : lines.concat(['FENNEL: Oh! Just what I wanted. Now, let me think...'], smartHint()));
    } else say([req.ask]);
    return;
  }
  say(smartHint());
}
// When her sparkle runs out she asks for one particular treat.
function fennelTired() {
  if (!S.fennelWants) S.fennelWants = S.flags.doorOpen ? (hash(S.time | 0, 3) < 0.5 ? 'strawberry' : 'inkberry') : 'inkberry';
  save();
  const where = { strawberry: 'some wild strawberries from the meadow', inkberry: 'a few inkberries' }[S.fennelWants];
  return [`FENNEL: Oh... I'm so tired, my sparkle has gone all dim. If you brought me ${where}, I'm sure I'd perk right up.`];
}
function smartHint() {
  const T = [];
  const F = (k) => G.flag(k), has = G.has, pg = S.pages;
  let pri = false;   // ingredients for the spell you're working on come first
  const at = (id, text) => { const p = objPos(id); T.push({ map: p.map, x: p.x, y: p.y, text, pri }); };
  const now = (text) => T.push({ map: null, text });
  const nextFormula = PAGE_ORDER.find(p => !pg[p]);
  if (!F('bookFound')) at('bureau', 'Old Moss locked his spellbook in the bureau. "From high to low, as light falls." He hid little marks on things. Something high, something in the middle, something low. Look closely!');
  // Write: only when there is a page to write and a feather to pay with
  if (pg.write && nextFormula && has('wisp') && uncastCount() < 3) {
    pri = true;
    if (has('writepowder_dummy')) { }
    const powder = S.pouch.some(p => p.type === 'writepowder');
    if (powder) now('You have Write Powder in your Pouch. Open the Pouch and cast it. It will use your Wisp Feather.');
    else {
      if (!has('ash')) at('hearth', 'Write needs hearth ash. Scoop some from the hearth.');
      if (!has('berryink')) {
        if (G.count('inkberry') >= 2) at('mortar', 'Grind two inkberries at the mortar to make berry ink.');
        else if (!F('berriesTaken')) at('bowl', 'There are inkberries in the bowl on the table.');
        else at('berrybush', 'Inkberries grow on a bush in the sunny meadow.');
      }
      if (!has('quill')) { if (!F('quillsTaken')) at('vase', 'Goose quills! There are some in the vase.'); else { at('goosequill', 'Write needs a goose quill. The geese drop them down by the brook, on the far bank past the stepping stones. There\'s usually one lying there.'); if (S.visited.westbank) at('goosequill2', 'Write needs a goose quill. Geese leave them by the pond at Willow Bend.'); } }
      if (has('ash') && has('berryink') && has('quill')) at('bench', 'You have everything for Write. Put it together at the workbench.');
    }
  }
  pri = false;
  // Light
  if (pg.light && !S.pouch.some(p => p.type === 'lightorb')) {
    if (has('dimorb')) now('Bring the Dim Orb to me and choose "Enchant". That makes it a real spell.');
    else {
      if (!has('candle')) at('nightstand', 'For the orb spell, you need a candle stub. Try the nightstand drawer.');
      if (!has('sunstone')) at('clock', 'The new spell wants a sunstone. Something in this hut keeps time with a warm stone...');
      if (has('candle') && has('sunstone')) at('bench', 'Join the candle stub and the sunstone at the workbench into a Dim Orb.');
    }
  }
  if (S.pouch.some(p => p.type === 'lightorb') && !(pg.light && pg.light.cast)) now('Your new orb is in your Pouch. Try casting it!');
  // Cellar, honey, door
  if (pg.light && pg.light.cast) {
    if (!F('rugRolled')) at('rug', 'Have you noticed that rug is a bit lumpy?');
    if (!F('keyTaken')) at(F('rugRolled') && S.map !== 'cellar' ? 'trapdoor' : 'keyhook', 'The cellar has been dark for ages. Take your light down there and look along the walls.');
    if (!F('crateWisp') && F('rugRolled')) at('crate', 'There\'s an old crate in the cellar. Look inside it, with some light.');
    if (!F('honeyTaken') && F('keyTaken')) at('jars', 'Old Moss kept wildflower honey in the cellar jars.');
  }
  if (F('keyTaken') && !F('doorOpen')) at('door', 'You have the key! The front door is waiting.');
  const lightOrb = S.pouch.find(p => p.type === 'lightorb'), seekOrb = S.pouch.find(p => p.type === 'seekerorb');
  if ((lightOrb && lightOrb.charges === 0) || (seekOrb && seekOrb.charges === 0)) at('hearth', 'One of your orbs has gone dark. Recharge it at the hut hearth.');
  // Seeker
  if (pg.seeker && !seekOrb) {
    if (has('clearorb')) now('Bring me the Clear Orb and choose "Enchant".');
    else {
      if (!has('petaldust')) {
        if (has('petal')) at('mortar', 'Grind the shimmer petal at the mortar.');
        else if (!F('flowerTaken')) at('shimmerflower', 'A shimmering flower grows in the meadow, way over on the east side.');
      }
      if (!has('riverglass') && !F('glassTaken')) at('riverglass', 'Look for river glass along the brook bank.');
      if ((has('petaldust') || has('petal')) && has('riverglass')) at('bench', 'Join the petal dust and river glass at the workbench.');
    }
  }
  // Outdoors
  if (F('doorOpen')) {
    if (F('unhexKnown')) {
      CREATURES.forEach(c => { if (!S.freed[c.id]) { const z = allZones().find(z => z.id === c.zone); T.push({ map: c.map, x: c.x, y: c.y, text: `I can feel a hexed ${speciesName(c.species)} somewhere around ${z ? z.name : 'here'}.` }); } });
    }
    if (pg.light && pg.light.cast && !F('groveLit')) ['lantern1', 'lantern2', 'lantern3'].forEach(id => { if (!S.lanterns[id]) at(id, 'The birch grove has old lanterns. Stand close to one while your Light glows.'); });
    if (seekOrb) OBJECTS.forEach(o => { if (o.secret && !S.revealed[o.id] && (!o.vis || o.vis())) { const z = zoneAt(o.map, o.tx, o.ty); T.push({ map: o.map, x: o.tx + 0.5, y: o.ty + 0.5, text: `Something shimmers around ${z.name}. Try your Seeker Orb there.` }); } });
    if (F('bunnyLed') && !F('bellTaken')) at('bell', 'The bunny led you somewhere. Did you pick up what it found?');
    if (F('chipsInHollow') && S.revealed.hollowgate && (!F('acornTaken') || !F('hollowWisp'))) at('hollowwisp', 'The chipmunks have treasures in their hollow.');
  }
  // the road to town and the village
  if (F('doorOpen') && !S.visited.road) T.push({ map: 'out', x: 0.5, y: 17.5, text: `There's a path west from the yard. The old road leads to ${VILLAGE_NAME}. It's hexed too, poor thing.` });
  if (pg.kindle) {
    const need = ['bakeryLit', 'smithyLit', 'paperLit'].filter(k => !F(k)).length + (F('keepOpen') && !F('keepHearth') ? 1 : 0);
    const have = S.pouch.filter(p => p.type === 'kindlecube').length + G.count('embercube');
    if (need > have) {
      if (has('embercube')) now('Bring me the Ember Cube and choose "Enchant".');
      else {
        if (!has('tinder')) { if (has('bark')) at('mortar', 'Grind the dry bark into tinder at the mortar.'); else T.push({ map: 'road', x: 5.5, y: 4.5, text: 'Dead trees along the old road have dry bark. Peel some for the Kindle spell.' }); }
        if (!has('ash')) at('hearth', 'Kindle needs a bit of hearth ash.');
        if (has('tinder') && has('ash')) at('bench', 'Join the ash and tinder at the workbench into an Ember Cube.');
      }
    }
    if (S.pouch.some(p => p.type === 'kindlecube')) {
      if (!F('bakeryLit')) at('bakery', 'The bakery oven in town is stone cold. Stand beside the bakery and cast your Kindle Cube.');
      if (!F('smithyLit')) at('smithy', 'The smithy\'s forge is cold. Stand beside it and cast a Kindle Cube.');
      if (!F('paperLit')) at('paper', 'The paper workshop needs warm, dry air. Its stove would love a Kindle Cube.');
    }
  }
  if (S.visited.village && !F('home2Open')) at('home2', 'One cottage in town has windows so dark they swallow light. Your Light Orb might chase that out.');
  if (F('bakeryLit') && !has('berrytart') && (!F('macheteGot') || G.unbandedOrbs().length)) at('bakery', 'Rosie bakes berry tarts from two inkberries and two wild strawberries. Bruno loves them.');
  if (F('smithyLit') && G.count('ironstone') < 2 && (!F('macheteGot') || G.unbandedOrbs().length)) at('iron1', 'Bruno needs iron-stone. Look for the rusty red rocks on the old road.');
  if (F('smithyLit') && !F('macheteGot') && G.count('ironstone') >= 2 && has('berrytart')) at('smithy', 'You have what Bruno wants. Go see him about a machete!');
  if (has('machete')) {
    if (!F('home1Open')) at('home1', 'Bramble Cottage is buried in hexed vines. Your machete could clear them.');
    if (!F('weedsCut')) at('appletree', 'There\'s an apple tree on the old road, choked with weeds. Cut it free!');
    if (F('chainBird') && !F('chestOpen')) at('chest', 'The songbirds\' clue... brambles beside the library. Your machete can reach whatever is hiding there.');
  }
  if (pg.mend) {
    const targets = ['millMended', 'leatherMended', 'bridgeMended'].filter(k => !F(k)).length + (S.visited.sunnylane && !F('fountainMended') ? 1 : 0) + (F('keepOpen') && !F('musicMended') ? 1 : 0);
    const have = S.pouch.filter(p => p.type === 'mendpowder').length + G.count('paste');
    if (targets > have) {
      if (has('paste')) now('Bring me the Mending Paste and choose "Enchant".');
      else {
        if (!has('resin')) T.push({ map: 'road', x: 8.5, y: 5.5, text: 'Mend needs pine resin. The tall pointed pines on the old road are sticky with it.' });
        if (!has('silk')) at('web1', 'Mend needs spider silk. Look for old webs on the dead trees along the old road.');
        if (has('resin') && has('silk')) at('bench', 'Work the resin and silk together at the workbench into Mending Paste.');
      }
    }
    if (S.pouch.some(p => p.type === 'mendpowder')) {
      if (!F('millMended')) at('mill', 'The mill\'s water wheel is cracked. Stand beside it and cast your Mend Powder.');
      else if (!F('leatherMended')) at('leather', 'The leather shop\'s door and window are broken. Your Mend Powder could fix them.');
      else if (F('bridgeBuilt') && !F('bridgeMended')) at('brokenbridge', 'The new planks on the bridge need mending to hold. Cast your Mend Powder beside it.');
    }
  }
  if (F('millMended') && !F('bridgeBuilt')) {
    if (G.count('planks') < 4) at('mill', 'Barnaby cuts planks in trade for an apple turnover. The broken bridge needs four.');
    if (G.count('nails') < 4 && F('macheteGot')) at('smithy', 'Bruno makes nails from iron-stone. The bridge needs four.');
    if (G.count('planks') >= 4 && G.count('nails') >= 4) at('brokenbridge', 'You have planks and nails. Patch the broken bridge!');
  }
  if (F('bridgeMended') && !S.visited.westbank) T.push({ map: 'village', x: 1, y: 13.5, text: 'The bridge is whole again. The road west goes down to a pond. I\'ve heard frogs there.' });
  if (F('leatherMended') && !F('bigPouch') && G.count('fungus') < 3) T.push({ map: 'road', x: 5.5, y: 4.5, text: 'Rufus needs tinder fungus. Shelf mushrooms grow on the dead trees.' });
  if (F('frogsSang') && (!F('islandWisp') || !F('pearlTaken'))) at('islandwisp', 'The frogs\' clue... lily pads in the pond. Hop across to the island!');
  // never point at places you can't reach yet
  const reachable = (m) => m === null || (m !== 'westbank' || F('bridgeMended')) && (m !== 'keep' || F('keepOpen')) && (m !== 'keeplow' || F('stairsMended')) && (!['crossroads', 'sunnylane', 'keepyard', 'westside', 'swamp', 'cquarry', 'fairygarden', 'keepup', 'keepup2'].includes(m) || S.visited[m]);
  for (let i = T.length - 1; i >= 0; i--) if (!reachable(T[i].map)) T.splice(i, 1);
  if (S.visited.village && !F('libOpen')) at('library', 'The Owl\'s Library door has a picture puzzle on it. Swap the little squares until the picture is whole.');
  if (S.visited.village && !F('craftsDoor')) at('crafts', 'The craft shop\'s lock is a puzzle of rings and rods. Turn the tiles until every line connects.');
  if (F('craftsDoor') && !F('craftsOpen')) at('crafts', S.pouch.some(p => p.type === 'seekerorb') ? 'Someone is in that craft shop, I can feel it. Use your Seeker Orb in there.' : 'Someone invisible is in the craft shop. A Seeker Orb would find them.');
  if (F('craftsOpen') && !has('jar')) at('crafts', 'Tilly trades glass jars for apples.');
  if (has('jar') && !has('honey') && F('bridgeMended')) at('beetree', 'There\'s a bee tree in Willow Bend. With a jar, you could collect honey.');
  if (F('libOpen') && Object.keys(S.booksSeen).length < 4) at('shelf1', 'Have you looked at the books in the Owl\'s Library?');
  if (F('craftsOpen') && !S.visited.crossroads) T.push({ map: 'village', x: 20, y: 26.5, text: 'The road south of town, past the bridge, goes down to the old Crossroads.' });
  if (F('chainHedge') && !F('hstashDug')) at('hstash', 'The hedgehogs are all sniffing at one spot on Sunny Lane. Go and see!');
  if (S.visited.crossroads && !F('signpostSolved')) at('signpost4', 'That signpost at the Crossroads is all spun around. Something rattles inside it. Point each arm the right way!');
  if (S.visited.sunnylane && !F('fountainMended')) at('fountain', 'The fountain on Sunny Lane is cracked. Mend Powder would fix it.');
  if (S.visited.keepyard && !F('keepOpen')) {
    const left = ['statue1', 'statue2', 'statue3', 'statue4'].filter(id => !S.statues[id]);
    if (left.length) { if (has('machete')) at(left[0], 'Those statues in front of the Keep are hiding something under all those vines.'); }
    else at('keepdoor', 'The statues each hold a symbol and a number. The door has four numbered slots...');
    if (!S.visited.keepfront) T.push({ map: 'keepyard', x: 20.5, y: 4.5, text: 'The way to the Keep\'s door is blocked by brambles.' });
  }
  if (F('keepOpen') && !F('keepAwake')) {
    if (!F('keepHearth')) at('khearth', 'That kitchen hearth in the Keep needs a fire that never goes out.');
    if (!F('chandLit')) at('chandelier', 'The Keep\'s dining room is so dim. Bring some light!');
    if (!F('musicMended')) at('musicbox', 'The ballroom\'s music box is broken. Could Mend fix it?');
  }
  if (S.visited.westside && !F('foxFree')) {
    const torn = [0, 1, 3].filter(i => !F('tentM' + i));
    if (torn.length) at('tent' + torn[0], 'The tents on the Western Side are torn and fallen down. Mend Powder could fix them, one pinch each.');
    else if (!F('westFire')) at('firering', 'The camp is mended, but it\'s so cold! That fire ring needs a fire that never goes out.');
    else if (F('unhexKnown')) at('fox', 'The campfire is warm now. That sleepy fox might wake up if you un-hex it!');
  }
  if (F('foxFree')) { const pl = [0, 1, 2].filter(i => !F('pileDug' + i)); if (pl.length) at('pile' + pl[0], S.revealed['pile' + pl[0]] ? 'Dig into that junk pile. Something is in there!' : 'Those junk piles at the camp hide something. A Seeker Orb would show you.'); }
  if (F('keepAwake') && !F('stairsMended')) at('kstairsdown', F('stairsPlanked') ? 'The new planks on the Keep\'s stairs need Mend Powder to hold.' : 'The Keep\'s stairs down are broken. Two planks would cover the gap. Barnaby trades planks at the mill.');
  if (F('stairsMended')) {
    if (!F('knobTaken')) at('doorknob', 'Something is rolling around on the floor of the first storeroom downstairs.');
    else if (!F('room2Open')) at('sdoor2', 'That storeroom door is missing its knob. You have one!');
    else if (!F('qkeyTaken')) at('quarrykey', 'There\'s a key hanging in the second storeroom.');
    if (!F('pickMended')) at('brokenpick', 'That broken pick in the storeroom could be mended. You\'ll want it for the quarry someday.');
    else if (!F('pickTaken')) at('brokenpick', 'Don\'t forget the mended pick!');
  }
  if (has('quarrykey') && !F('gateUnlocked')) at('quarrygate', 'That key says COPPER QUARRY GATE. The gate is on the east side of the Western Side.');
  if (F('gateUnlocked') && !F('gateOpen')) {
    if (!pg.carry) now('That quarry gate is far too heavy to push. Maybe a new spell could move big, heavy things... Cast Write with a Wisp Feather!');
    else if (S.pouch.some(p => p.type === 'carryrope') || S.shelf.some(p => p.type === 'carryrope')) at('quarrygate', 'Stand beside the quarry gate and cast your Carry Rope. Don\'t use it on anything else! Copper is scarce until that gate is open.');
    else {
      pri = true;
      if (!has('rope')) at('crafts', 'Carry needs a rope. Tilly makes them from bark or bramble vines.');
      if (!has('copperdust')) { if (has('copper')) at('mortar', 'Grind the copper ore at the mortar into copper dust.'); else if (F('foxFree')) at('fox', 'You need copper ore for Carry. Ask the fox. Foxes notice everything.'); }
      ['red', 'blue', 'yellow'].forEach(c => { if (!has('feather' + c)) at('feather' + c, `Carry needs a ${c} feather. The ${c} songbird in Thistledown drops them.`); });
      if (!has('silk')) now('Carry needs spider silk. Look for old webs on dead branches.');
      if (['rope', 'copperdust', 'silk', 'featherred', 'featherblue', 'featheryellow'].every(k => has(k))) at('bench', 'You have everything for Carry. Knot it together at the workbench.');
      pri = false;
    }
  }
  if (F('keepAwake') && !F('stairGate')) at('kstairsup', 'The stairs up have an old gate spell, cracked to pieces by the hex. Fit the pieces back into their square!');
  if (pg.carry && !F('rocksCleared') && S.visited.crossroads && F('gateOpen')) T.push({ map: 'crossroads', x: 16, y: 17.5, text: 'Those boulders at the Crossroads could be moved with Carry, one at a time. Then there\'s a shortcut south to the Western Side!' });
  if (S.visited.cquarry && !F('veilOpen')) T.push({ map: 'crossroads', x: 29.5, y: 10.5, text: (S.favor || 0) < 3 ? 'That shimmer at the Crossroads is the way to my home, the Fairy Garden! I\'d need more magic to open it... treats help!' : 'That shimmer at the Crossroads is the way to my home! Ask me about it there, and I\'ll try to open it.' });
  if (F('veilOpen') && !F('fbenchFound')) { if (S.revealed.vinemound) at('vinemound', 'Cut away those vines! Something magic is under there.'); else if (S.visited.fairygarden) at('vinemound', 'That mound of vines in my garden sparkles... I wonder what a Seeker Orb would show?'); }
  if (S.fq && S.fq.want) { const w = S.fq.want; if (!has(w.flower)) at('cv_' + w.flower.slice(2), `The fairy wants a ${ITEMS[w.flower].name}. They grow in the conservatory, upstairs in the Keep.`); else if (!has(w.treat)) now(`The fairy wants a ${ITEMS[w.treat].name} too.`); else at('gfairy' + S.fq.active, 'Take the flower and the treat to the fairy!'); }
  if (F('gateOpen') && !S.visited.cquarry) T.push({ map: 'westside', x: 30.5, y: 13.5, text: 'The quarry gate is open! The Copper Quarry is just past it.' });
  if (S.visited.cquarry) {
    const softens = S.pouch.some(p => p.type === 'softpowder') || S.shelf.some(p => p.type === 'softpowder');
    if (!pg.soften) {
      if (has('shard') && has('wisp')) now('Those crystal shards are bursting with magic. Cast Write with a Wisp Feather. I think a new spell is waiting!');
      else if (has('glowcrystal')) at('mortar', 'Grind that glowing crystal at the mortar. It should break into lots of little shards.');
      else if (has('crystal')) now(F('firstCrystal') ? 'Bring me a quarry crystal and choose Enchant, and I\'ll fill it with magic.' : 'A quarry crystal! Those can hold magic, you know. Tap me and choose Enchant. I\'ll do your first one for free!');
      else if (!has('shard')) at('cr0', 'Those little crystals in the quarry sparkle with magic. Pick one!');
    } else if (!softens) {
      pri = true;
      if (!has('shard')) { if (has('glowcrystal')) at('mortar', 'Grind the glowing crystal into shards at the mortar.'); else if (has('crystal')) now('Bring me a quarry crystal to enchant. Then the mortar breaks it into shards.'); else at('cr0', 'Soften needs a crystal shard. Pick a quarry crystal first.'); }
      if (!has('sand')) at('sandpile0', 'Soften needs quarry sand. Scoop some from a sand pile.');
      if (!has('ash')) at('hearth', 'Soften needs a pinch of hearth ash.');
      if (has('shard') && has('sand') && has('ash')) at('mortar', 'Grind a shard, sand and ash together at the mortar. That\'s Soften!');
      pri = false;
    } else if (!has('pick')) at('brokenpick', 'Soft ore still needs digging out. Remember that pick in the Keep\'s storeroom?');
    else if (!S.mineSkill) at('cv4', 'Stand near a dark ore vein, cast Soften, then dig with your pick!');
    if (G.count('copper') >= G.cap('copper') && !F('wagonFixed')) now(F('wagonSeen') ? 'Your pack is full of ore! That old wagon you found in the Keep\'s storeroom could haul a lot more.' : 'Ore is so heavy! You can\'t carry much. You\'d need something with wheels.');
  }
  if (F('wagonSeen') && !F('wagonFixed')) {
    if (!F('foxTrade')) { if (F('foxFree')) at('fox', has('goblet') ? 'Fox loves shiny things. That silver goblet would make him very happy... ask him about a wagon wheel!' : 'That wagon you found is missing a wheel. Fox collects all sorts of things. Ask him!'); }
    else if (!F('wagonMended')) at('wagon', 'The wagon\'s cracked wheel needs Mend Powder.');
    else if (G.count('planks') < 2) at('mill', 'Fixing up the wagon will take two planks as well. Barnaby has them.');
    else at('wagon', 'You have the wheel, the grease and the planks. Go fix up the wagon!');
  }
  if (F('foxWheel') && !F('foxTrade') && has('goblet')) at('fox', 'Fox wanted something silver and shiny for his wagon wheel. That goblet!');
  if (S.wagon && S.wagon.ore >= 6 && S.map !== 'village') now('That\'s a good load of ore! Bruno at the smithy would store it for you.');
  if (!T.length) return ['FENNEL: Explore! Watch for shimmers and glows. Something is always hiding.', 'FENNEL: And bring me treats from your travels. Kindness makes my magic stronger.'];
  const fp = fennelPos();
  const dist = (t) => (t.pri ? -100 : 0) + (t.map === null ? -1 : t.map === S.map ? Math.hypot(t.x - S.px, t.y - S.py) : 60 + Math.hypot(t.x - fp.x, t.y - fp.y));
  T.sort((a, b) => dist(a) - dist(b));
  return ['FENNEL: ' + T[0].text];
}

// ================================================================ input
const keys = {};
let joy = null, down = null;
window.addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  if (!started) return;
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'e' || k === 'enter') { e.preventDefault(); if (dlg.open) advance(); else if (!panelOpen() && acts.length) doTarget(acts[0]); }
  if (k === 'escape') closePanel();
  if (!dlg.open) {
    if (k === 'b' && G.flag('bookFound')) openPanel('book');
    if (k === 'i') openPanel('satchel');
    if (k === 'p' && G.flag('bookFound')) openPanel('pouch');
    if (k === 'j' && G.flag('bookFound')) openPanel('journal');
  }
});
window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
window.addEventListener('keydown', e => { if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'w', 'a', 's', 'd'].includes(e.key.toLowerCase())) dismissByMove(); });
cv.addEventListener('pointerdown', e => {
  audioInit();
  down = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
  if (dlg.open) { if (!dismissByMove()) return; down.moveStart = true; }
  joy = { id: e.pointerId, ox: e.clientX, oy: e.clientY, x: e.clientX, y: e.clientY };
  cv.setPointerCapture(e.pointerId);
});
cv.addEventListener('pointermove', e => { if (joy && e.pointerId === joy.id) { joy.x = e.clientX; joy.y = e.clientY; } });
const endJoy = e => {
  if (down && e.pointerId === down.id && e.type === 'pointerup') {
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t;
    if (moved < 12 && dt < 450 && !down.moveStart) handleTap(e.clientX, e.clientY);
  }
  down = null;
  if (joy && e.pointerId === joy.id) joy = null;
};
cv.addEventListener('pointerup', endJoy);
cv.addEventListener('pointercancel', endJoy);

function moveInput() {
  let mx = 0, my = 0;
  if (keys['arrowleft'] || keys['a']) mx -= 1;
  if (keys['arrowright'] || keys['d']) mx += 1;
  if (keys['arrowup'] || keys['w']) my -= 1;
  if (keys['arrowdown'] || keys['s']) my += 1;
  if (joy) {
    const dx = joy.x - joy.ox, dy = joy.y - joy.oy, d = Math.hypot(dx, dy);
    if (d > 8) { const m = Math.min(1, d / 45); mx = dx / d * m; my = dy / d * m; }
  }
  const d = Math.hypot(mx, my);
  if (d > 1) { mx /= d; my /= d; }
  return [mx, my];
}

// ================================================================ interaction: nearby things glow; tap them
let acts = [];
function findActs() {
  if (seeker) return [];
  const m = MAPS[S.map], out = [];
  for (const o of m.objs) {
    if (!objVisible(o)) continue;
    const a = o.act();
    if (!a) continue;
    const nx = clamp(S.px, o.tx, o.tx + o.tw), ny = clamp(S.py, o.ty, o.ty + o.th);
    let d = Math.hypot(S.px - nx, S.py - ny);
    if (o.id === 'fairy') { d = Math.hypot(S.px - (o.tx + 0.5), S.py - (o.ty + 0.4)) - 0.3; }
    if (d < 0.95) out.push({ d, a, x: o.tx, y: o.ty, w: o.tw, h: o.th, id: o.id });
  }
  if (wagonNear()) out.push({ d: Math.hypot(S.px - S.wagon.x, S.py - S.wagon.y), a: wagonAct(), x: S.wagon.x - 0.75, y: S.wagon.y - 0.7, w: 1.5, h: 1, id: 'wagonx' });
  for (let ty = Math.floor(S.py) - 1; ty <= Math.floor(S.py) + 1; ty++) for (let tx = Math.floor(S.px) - 1; tx <= Math.floor(S.px) + 1; tx++) {
    const c = m.rows[ty] && m.rows[ty][tx];
    if (c !== 'K' && c !== 't' && c !== 'P') continue;
    const key = S.map + ':' + tx + ',' + ty;
    if (c === 't' && S.cut[key]) continue;
    const d = Math.hypot(S.px - clamp(S.px, tx, tx + 1), S.py - clamp(S.py, ty, ty + 1));
    if (d >= 0.95) continue;
    let a;
    if (c === 'P') a = G.count('resin') < G.cap('resin') ? { label: 'Collect pine resin', fn: () => G.give('resin') } : { label: 'Look at the pine', fn: () => say(['A tall pine. Sticky resin beads on its bark.']) };
    else if (c === 'K') {
      const opts = [];
      if (G.count('bark') < G.cap('bark')) opts.push(['Peel some dry bark', () => G.give('bark')]);
      if (G.count('fungus') < G.cap('fungus')) opts.push(['Pick a tinder fungus', () => G.give('fungus')]);
      a = !opts.length ? { label: 'Look at the dead tree', fn: () => say(['A long-dead tree, its bark dry and papery. Shelf mushrooms grow in its cracks.']) }
        : opts.length === 1 ? { label: opts[0][0], fn: opts[0][1] }
        : { label: 'Gather from the dead tree', fn: () => choice('A long-dead tree. Dry bark, and shelf mushrooms in the cracks.', opts.map(o => o[0]).concat(['Never mind']), i => { if (i < opts.length) opts[i][1](); }) };
    }
    else a = G.has('machete') ? { label: 'Cut the thicket', fn: () => { S.cut[key] = true; if (G.count('bramble') < G.cap('bramble')) { G.give('bramble'); toast('🌿 You save a length of bramble vine.'); } burst(tx + 0.5, ty + 0.5, '#9ad370', 20); blip(500); save(); } }
      : { label: 'Look at the thicket', fn: () => say(['A thorny tangle of brambles. You\'d need a sharp blade to get through.']) };
    out.push({ d, a, x: tx, y: ty - (c !== 't' ? 0.6 : 0), w: 1, h: c !== 't' ? 1.6 : 1, id: key });
  }
  for (const c of creatures) {
    if (c.mode !== 'hexed') continue;
    const d = Math.hypot(S.px - c.x, S.py - c.y) - 0.3;
    if (d < 1.0) {
      const a = G.flag('unhexKnown') ? { label: `Unhex the ${speciesName(c.def.species)}`, fn: () => unhex(c) }
        : { label: 'Look at the creature', fn: () => say(['A little creature, wrapped in a gray hex. It looks miserable, but you don\'t know how to help it... yet.', 'Maybe Fennel knows something.']) };
      out.push({ d, a, x: c.x - 0.4, y: c.y - 0.45, w: 0.8, h: 0.8, id: c.id });
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out.slice(0, 3);
}
function doTarget(t) { if (paused) return; audioInit(); t.a.fn(); rebuildSolids(); }
function handleTap(x, y) {
  if (dlg.open) { if (!dlg.choosing) advance(); return; }
  if (paused) return;
  for (const t of acts) if (t.pill && inRect(x, y, t.pill)) { doTarget(t); return; }
  for (const t of acts) if (t.box && inRect(x, y, t.box)) { doTarget(t); return; }
  // Fennel outdoors: only when you tap her
  if (OUTDOOR.includes(S.map) && S.fairyOut && fairyRT) {
    const fx = fairyRT.x * TS - camX, fy = fairyRT.y * TS - camY - TS * 0.1;
    if (Math.hypot(x - fx, y - fy) < TS * 0.7) { audioInit(); talkFairy(); }
  }
}
function inRect(x, y, r) { return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h; }
function drawActs(t) {
  const fs = Math.round(clamp(TS * 0.32, 13, 17));
  ctx.font = `${fs}px Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const placed = [];
  acts.forEach(a => {
    const x = a.x * TS - camX, y = a.y * TS - camY, w = a.w * TS, h = a.h * TS;
    const pulse = 0.5 + 0.5 * Math.sin(t * 4);
    ctx.save();
    ctx.shadowColor = 'rgba(255,230,140,0.9)'; ctx.shadowBlur = 8 + pulse * 8;
    ctx.strokeStyle = `rgba(255,236,160,${0.6 + 0.35 * pulse})`; ctx.lineWidth = 2.5;
    rr(x - 3, y - 3, w + 6, h + 6, 9); ctx.stroke();
    ctx.restore();
    const label = a.a.label;
    const tw = ctx.measureText(label).width + 22, ph = fs + 14;
    let px = clamp(x + w / 2 - tw / 2, 6, VW - tw - 6), py = y - ph - 6;
    if (py < 70) py = y + h + 6;
    for (const p of placed) if (Math.abs(p.y - py) < ph && px < p.x + p.w && px + tw > p.x) py = p.y - ph - 4;
    ctx.fillStyle = 'rgba(250,244,230,0.96)'; ctx.strokeStyle = '#c9a96e'; ctx.lineWidth = 2;
    rr(px, py, tw, ph, ph / 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#4a3a6a'; ctx.fillText(label, px + tw / 2, py + ph / 2 + 1);
    a.pill = { x: px - 4, y: py - 4, w: tw + 8, h: ph + 8 };
    a.box = { x: x - 8, y: y - 8, w: w + 16, h: h + 16 };
    placed.push({ x: px, y: py, w: tw });
  });
}

// ================================================================ dialog
const dlg = { open: false, lines: [], cb: null, shown: 0 };
function say(lines, cb) {
  if (!Array.isArray(lines)) lines = [lines];
  if (dlg.open) { dlg.lines.push(...lines); if (cb) { const old = dlg.cb; dlg.cb = () => { old && old(); cb(); }; } return; }
  dlg.open = true; dlg.lines = lines.slice(); dlg.cb = cb || null;
  $('dialog').classList.add('show');
  $('dchoices').innerHTML = '';
  showLine();
}
function showLine() {
  const t = dlg.lines[0] || '';
  const m = t.match(/^([A-Z]+):\s(.*)$/);
  $('dtext').innerHTML = m ? `<b>${m[1][0] + m[1].slice(1).toLowerCase()}</b> ${esc(m[2])}` : esc(t);
  $('dmore').style.display = dlg.lines.length > 1 ? 'block' : 'none';
  dlg.shown = performance.now();
}
function esc(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function lastPage() { return dlg.open && !dlg.choosing && dlg.lines.length <= 1; }
function dismissByMove() { if (lastPage() && performance.now() - dlg.shown > 250) { dlg.shown = 0; advance(); return true; } return false; }
function advance() {
  if (!dlg.open || dlg.choosing) return;
  if (performance.now() - dlg.shown < 300) return;
  dlg.lines.shift();
  if (dlg.lines.length) { showLine(); return; }
  dlg.open = false;
  $('dialog').classList.remove('show');
  const cb = dlg.cb; dlg.cb = null;
  if (cb) cb();
}
function choice(q, opts, cb) {
  const go = () => {
    dlg.open = true; dlg.choosing = true; dlg.lines = [q];
    $('dialog').classList.add('show');
    showLine(); $('dmore').style.display = 'none';
    const box = $('dchoices'); box.innerHTML = '';
    opts.forEach((o, i) => {
      const b = document.createElement('button'); b.textContent = o;
      b.addEventListener('click', ev => {
        ev.stopPropagation();
        dlg.open = false; dlg.choosing = false; box.innerHTML = '';
        $('dialog').classList.remove('show'); cb(i);
      });
      box.appendChild(b);
    });
  };
  if (dlg.open) { const old = dlg.cb; dlg.cb = () => { old && old(); go(); }; } else go();
}
$('dialog').addEventListener('pointerdown', e => { e.stopPropagation(); audioInit(); });
$('dialog').addEventListener('click', e => { e.stopPropagation(); if (!dlg.choosing) advance(); });

// ================================================================ toasts
function toast(text, ms = 2200, cls) {
  const el = document.createElement('div');
  el.className = 'toast' + (cls ? ' ' + cls : ''); el.textContent = text;
  $('toasts').appendChild(el);
  while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 600);
}

// ================================================================ panels
function panelOpen() { return $('panel').classList.contains('show'); }
function closePanel() {
  $('panel').classList.remove('show');
  if (reading) { reading = null; toast('📚 You put the book back on the shelf.', 2500); }
}
$('pclose').addEventListener('click', e => { e.stopPropagation(); closePanel(); });
$('panel').addEventListener('pointerdown', e => e.stopPropagation());
document.querySelectorAll('#topbar button').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); audioInit(); if (!dlg.open) openPanel(b.dataset.p); }));

function pageHtml(p, n, compact) {
  const st = S.pages[p], pg = PAGES[p];
  let html = `<div class="page${compact ? ' compact' : ''}"><div class="pn">Page ${n + 1}${st.isNew && !compact ? ' <span class="new">NEW</span>' : ''}</div><h3>${st.cast ? pg.name : '???'}</h3>` +
    (st.cast ? '' : `<div class="muted">${pg.unknown}. Cast it to learn its name.</div>`) +
    `<div class="shape">${SHAPES[pg.shape]}</div><h4>Formula</h4><ul>${pg.formula.map(f => `<li>${f}</li>`).join('')}</ul>`;
  if (st.cast && !compact) {
    const eff = pg.effects.map(e => `<li>${e}</li>`);
    Object.keys(LATE_EFFECTS).forEach(k => { if (S.late[k] && LATE_EFFECTS[k].page === p) eff.push(`<li>✦ ${LATE_EFFECTS[k].text}${S.lateNew && S.lateNew[k] ? ' <span class="new">NEW</span>' : ''}</li>`); });
    html += `<h4>Effects</h4><ul>${eff.join('')}</ul>`;
  }
  return html + '</div>';
}
function openPanel(kind) {
  const body = $('pbody');
  let title = '', html = '';
  if (kind === 'satchel') {
    title = '🎒 Satchel';
    const groups = [['ingredient', 'Ingredients'], ['worked', 'Worked'], ['trinket', 'Treats & Trinkets'], ['flower', 'Flowers'], ['tool', 'Tools'], ['gear', 'Gear']];
    let any = false;
    groups.forEach(([k, label]) => {
      const items = Object.keys(S.inv).filter(id => ITEMS[id] && ITEMS[id].kind === k && S.inv[id] > 0);
      if (!items.length) return;
      any = true;
      html += `<h3>${label}</h3><div class="grid">` + items.map(id =>
        `<div class="item"><span class="ic">${ITEMS[id].icon}</span><span class="nm">${ITEMS[id].name}${S.inv[id] > 1 ? ' ×' + S.inv[id] : ''}</span><span class="ds">${ITEMS[id].desc}</span></div>`).join('') + '</div>';
    });
    if (!any) html = '<p class="muted">Empty. Look closely at things to find what you need.</p>';
  } else if (kind === 'pouch') {
    title = '👝 Spell Pouch';
    if (!S.pouch.length) html = '<p class="muted">No spells ready. Craft them from the formulas in your Spellbook.</p>';
    html += S.pouch.map((p, i) => {
      const d = SPELL_ITEMS[p.type];
      const known = S.pages[d.page] && S.pages[d.page].cast;
      const nm = known ? d.name : ({ orb: 'Unknown Orb', powder: 'Unknown Powder', cube: 'Unknown Cube' }[d.shape]);
      const ch = d.shape === 'orb' ? `<span class="charges">${'●'.repeat(p.charges)}${'○'.repeat(Math.max(0, (p.max || S.maxCharge) - p.charges))}${p.band ? ' · silver band' : ''}</span>` : d.shape === 'cube' ? '<span class="charges">cast beside its target</span>' : '<span class="charges">single use</span>';
      return `<div class="spell"><span class="ic${p.band ? ' banded' : ''}">${d.icon}</span><span class="nm">${nm}<br>${ch}</span><button data-use="${i}">Cast</button></div>`;
    }).join('');
    html += `<p class="muted small">${SHAPES.powder}. ${SHAPES.orb}. ${SHAPES.cube}.</p>`;
  } else if (kind === 'book') {
    title = '📖 Spellbook';
    PAGE_ORDER.forEach((p, n) => { if (S.pages[p]) html += pageHtml(p, n); });
    html += `<p class="muted small">The remaining pages are blank. Uncast formulas: ${uncastCount()} of 3.</p>`;
    PAGE_ORDER.forEach(p => { if (S.pages[p]) delete S.pages[p].isNew; });
    S.lateNew = {}; S.newBook = false;
  } else if (kind === 'journal') {
    title = '📜 Journal';
    html += '<h3>Clues</h3>';
    html += S.clues.length ? S.clues.map(c => `<div class="clue ${c.done ? 'done' : ''}">${c.done ? '✔ ' : ''}${c.isNew ? '<span class="new">NEW</span> ' : ''}${esc(c.text)}</div>`).join('') : '<p class="muted">No clues yet.</p>';
    html += '<h3>Curios</h3><div class="grid">';
    Object.keys(ITEMS).filter(k => ITEMS[k].kind === 'curio').forEach(k => {
      html += S.curios[k] ? `<div class="item"><span class="ic">${ITEMS[k].icon}</span><span class="nm">${ITEMS[k].name}</span><span class="ds">${ITEMS[k].desc}</span></div>`
        : '<div class="item unknown"><span class="ic">❔</span><span class="nm">???</span></div>';
    });
    html += '</div>';
    const freed = Object.keys(S.freed).length;
    html += `<h3>Creatures freed</h3><p>${freed} of ${CREATURES.length}</p>`;
    if (S.log && S.log.length) html += '<h3>Recent happenings</h3>' + S.log.slice(0, 15).map(l => `<div class="logline">${esc(l)}</div>`).join('');
    S.clues.forEach(c => delete c.isNew); S.newJournal = false;
  }
  $('ptitle').textContent = title;
  body.innerHTML = html;
  body.scrollTop = 0;
  body.querySelectorAll('[data-use]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); useSpell(+b.dataset.use); }));
  $('panel').classList.add('show');
  hudCache = ''; save();
}

function openStation(st, backTo) {
  const list = RECIPES.filter(r => r.station === st && (r.page ? S.pages[r.page] : (!r.req || r.req())));
  let html = '';
  if (['bakery', 'smithy', 'mill', 'leather', 'paper', 'crafts'].includes(st) && !list.length) html += '<p class="muted">Nothing to trade right now.</p>';
  if (!list.length) html += '<p class="muted">Nothing you know how to make here yet.</p>';
  const have = (k) => G.count(k) + (st === 'smithy' && k === 'copper' ? S.oreBin || 0 : 0);
  if (st === 'smithy' && S.oreBin) html += `<p class="muted small">⚒️ Bruno's ore bin: ${S.oreBin} copper ore of yours.</p>`;
  list.forEach(r => {
    const ok = Object.keys(r.needs).every(k => have(k) >= r.needs[k]);
    const out = r.special ? { icon: r.icon, name: r.label } : r.makes ? { icon: ITEMS[r.makes].icon, name: ITEMS[r.makes].name + (r.n ? ' ×' + r.n : '') } : SPELL_ITEMS[r.spell];
    const known = r.spell ? (S.pages[r.page].cast ? out.name : ({ orb: 'an unknown orb', powder: 'an unknown powder', cube: 'an unknown cube', rope: 'an unknown rope charm' }[out.shape])) : out.name;
    html += `<div class="recipe"><div class="out">${out.icon} ${r.verb} → ${known}</div><div class="needs">` +
      Object.keys(r.needs).map(k => `<span class="${have(k) >= r.needs[k] ? 'have' : 'miss'}">${ITEMS[k].icon} ${ITEMS[k].name} ${have(k)}/${r.needs[k]}</span>`).join('') + '</div>';
    // shortcut: missing a ground ingredient that you can grind right next door
    if (st === 'bench' && S.map === 'hut') Object.keys(r.needs).forEach(k => {
      if (G.has(k, r.needs[k])) return;
      const g = RECIPES.find(x => x.station === 'mortar' && x.makes === k && S.pages[x.page]);
      if (g && Object.keys(g.needs).every(n => G.has(n, g.needs[n]))) html += `<button class="side" data-grind="1">🥣 Grind ${ITEMS[Object.keys(g.needs)[0]].name} at the mortar</button> `;
    });
    if (r.note && !ok) html += `<div class="muted small">${r.note}</div>`;
    html += `<button data-make="${r.id}" ${ok ? '' : 'disabled'}>${r.verb}</button></div>`;
  });
  // the formulas from the book, right where you work
  const pages = [...new Set(list.map(r => r.page).filter(Boolean))];
  if (pages.length) html += '<h3>📖 From your Spellbook</h3>' + pages.map(p => pageHtml(p, PAGE_ORDER.indexOf(p), true)).join('');
  if (backTo) html = `<button class="side back" data-back="1">← Back to the ${STATION_NAMES[backTo]}</button>` + html;
  $('ptitle').textContent = ({ fbench: '🌿 ', fairy: '🧚 ', mortar: '🥣 ', bench: '🔨 ', bakery: '🍞 ', smithy: '⚒️ ', mill: '🌾 ', leather: '👜 ', paper: '📜 ', crafts: '✂️ ' }[st]) + STATION_NAMES[st];
  $('pbody').innerHTML = html;
  $('pbody').scrollTop = 0;
  $('pbody').querySelectorAll('[data-make]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); make(b.dataset.make, backTo); }));
  $('pbody').querySelectorAll('[data-grind]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); openStation('mortar', 'bench'); }));
  $('pbody').querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); openStation(backTo); }));
  $('panel').classList.add('show');
}
function make(id, backTo) {
  const r = RECIPES.find(r => r.id === id);
  const binOre = r.station === 'smithy' ? S.oreBin || 0 : 0;
  if (!Object.keys(r.needs).every(k => G.count(k) + (k === 'copper' ? binOre : 0) >= r.needs[k])) return;
  if (binOre && r.needs.copper) { const fromBin = Math.min(binOre, r.needs.copper); S.oreBin -= fromBin; G.give('copper', fromBin); }
  const freeOne = r.free && r.free();
  if (r.station === 'fairy' && !freeOne && (S.favor || 0) < 1) { closePanel(); say(fennelTired()); return; }
  if (r.spell && S.pouch.length >= (S.pouchMax || 6)) { closePanel(); say(['Your pouch is full.']); return; }
  if (r.special === 'satchel') {
    Object.keys(r.needs).forEach(k => G.take(k, r.needs[k]));
    S.flags.bigSatchel = true; save(); closePanel(); chime(3);
    say(['Rufus cuts and stitches a roomy satchel from the mushroom leather, with a stout strap and a brass buckle.', 'RUFUS: Room for twice as much. Apples, berries, stones, whatever you like.', '🎒 You can now carry twice as much of everything you gather.']);
    return;
  }
  if (r.special === 'bigpouch') {
    Object.keys(r.needs).forEach(k => G.take(k, r.needs[k]));
    S.flags.bigPouch = true; S.pouchMax = 9; save(); closePanel(); chime(3);
    say(['Rufus pounds and smooths the fungus into soft, supple leather, then stitches it into a handsome pouch.', 'RUFUS: There. Nine spells, snug as you like.', '👝 Your Spell Pouch now holds 9.']);
    return;
  }
  if (r.special === 'band') {
    const orbs = G.unbandedOrbs();
    closePanel();
    choice('BRUNO: Which orb shall I band?', orbs.map(o => SPELL_ITEMS[o.type].name).concat(['Never mind']), i => {
      if (i >= orbs.length) return;
      Object.keys(r.needs).forEach(k => G.take(k, r.needs[k]));
      const o = orbs[i]; o.band = true; o.max = 6; chime(3); save();
      say([`Bruno heats a thin silver wire until it glows, then wraps it twice around your ${SPELL_ITEMS[o.type].name}, like a pendant.`, `BRUNO: There. It'll hold six charges now. The new ones start empty, mind. Recharge it at the hut.`]);
    });
    return;
  }
  Object.keys(r.needs).forEach(k => { if (!(r.keep || []).includes(k)) G.take(k, r.needs[k]); });
  if (r.station === 'fairy' && !freeOne) S.favor--;
  if (r.id === 'enchcrystal') S.flags.firstCrystal = true;
  if (S.map === 'hut') burst(S.px, S.py - 0.5, '#fff3b0', 12);
  if (r.makes === 'machete') { G.give('machete'); S.flags.macheteGot = true; save(); closePanel(); chime(3); say(['Bruno hammers, quenches, and polishes. He hands you a fine machete with a bark-wrapped grip.', 'BRUNO: For vines and brambles. Not fingers.', '(You can cut thickets, vines and weeds now.)']); return; }
  if (['smithy', 'mill', 'leather', 'paper', 'crafts'].includes(r.station)) {
    G.give(r.makes, r.n || 1); closePanel(); chime(2); /* trades */
    say([{ smithy: 'Bruno hammers away at the anvil, sparks flying.', mill: 'Barnaby bustles off and comes back with his paws full.', leather: 'Rufus gets to work.', paper: 'Marigold honks, flaps, and bustles about the racks.', crafts: 'Tilly scurries up a shelf and comes back down with it, beaming.' }[r.station], `You get ${ITEMS[r.makes].name}${r.n ? ' ×' + r.n : ''}.`]);
    return;
  }
  if (r.station === 'bakery') { G.give(r.makes); closePanel(); chime(2); say([`Rosie bustles about, and soon hands you a warm ${ITEMS[r.makes].name}.`, 'ROSIE: Fresh from the oven! It never goes cold now, you know.']); return; }
  if (r.id === 'enchcrystal') {
    G.give('glowcrystal'); closePanel(); chime(3); save();
    say(freeOne ? ['FENNEL: Ooh, a quarry crystal! These are special stones. They can hold magic, if someone shows them how.', 'Fennel hugs the crystal and spins, trailing sparkles... and it begins to glow, white and blue turning to gold and orange.', 'FENNEL: There! Your first one\'s free. Grind it at the mortar and it\'ll break into lots of little shards, each one full of magic.']
      : ['Fennel hugs the crystal and spins, trailing sparkles. It glows gold and orange.', 'FENNEL: Another one, all filled up!']);
    return;
  }
  if (r.makes) {
    G.give(r.makes, r.n || 1); blip(800);
    // stay at the station (or hop back) so the next step is one tap away
    const nm = ITEMS[r.makes].name + (r.n ? ' ×' + r.n : '');
    if (backTo) { toast(`🥣 You grind it into ${nm}.`); openStation(backTo); }
    else { toast(['mortar', 'fbench'].includes(r.station) ? `🥣 Grind, grind... ${nm}!` : `🔨 You join them into a ${nm}.`); openStation(r.station); }
    return;
  }
  closePanel();
  const d = SPELL_ITEMS[r.spell];
  S.pouch.push({ type: r.spell, charges: d.charges || 1 });
  chime(2); save();
  const nm = S.pages[r.page].cast ? d.name : ({ orb: 'an unknown orb', powder: 'an unknown powder', cube: 'an unknown cube', rope: 'an unknown rope charm' }[d.shape]);
  say(r.station === 'fairy'
    ? ['Fennel circles it three times, trailing fairy dust. It begins to glow from the inside.', `${d.icon} You put ${nm} in your Spell Pouch.`]
    : [`You work everything together on the bench into ${nm}.`, `${d.icon} It goes into your Spell Pouch. Open the Pouch to cast it.`]);
}

// ---------------------------------------------------------------- door puzzles (6x6)
const PZ = { cell: 0, sel: -1, kind: null };
function puzzleCanvasSize() { return Math.min(342, Math.floor(($('panel').clientWidth || 360) - 40)); }
function makeLampPicture(N) {
  const c = document.createElement('canvas'); c.width = c.height = N; const x = c.getContext('2d');
  const bg = x.createRadialGradient(N * 0.5, N * 0.35, N * 0.05, N * 0.5, N * 0.5, N * 0.75);
  bg.addColorStop(0, '#fff2c8'); bg.addColorStop(0.5, '#e8c890'); bg.addColorStop(1, '#6a4a6a'); x.fillStyle = bg; x.fillRect(0, 0, N, N);
  x.strokeStyle = 'rgba(255,240,190,0.35)'; x.lineWidth = N * 0.012; for (let i = 0; i < 14; i++) { const a = i / 14 * Math.PI * 2; x.beginPath(); x.moveTo(N * 0.5, N * 0.3); x.lineTo(N * 0.5 + Math.cos(a) * N, N * 0.3 + Math.sin(a) * N); x.stroke(); }
  x.strokeStyle = '#5b3a5a'; x.lineWidth = N * 0.025; x.strokeRect(N * 0.03, N * 0.03, N * 0.94, N * 0.94);
  [[0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]].forEach(([a, b]) => { x.fillStyle = '#c99a3e'; x.beginPath(); x.arc(N * a, N * b, N * 0.03, 0, 7); x.fill(); });
  // open book
  x.fillStyle = '#7a3a3a'; x.beginPath(); x.moveTo(N * 0.12, N * 0.86); x.lineTo(N * 0.88, N * 0.86); x.lineTo(N * 0.84, N * 0.62); x.lineTo(N * 0.16, N * 0.62); x.fill();
  const pageL = x.createLinearGradient(N * 0.15, 0, N * 0.5, 0); pageL.addColorStop(0, '#e8dcc0'); pageL.addColorStop(1, '#fffaf0');
  x.fillStyle = pageL; x.beginPath(); x.moveTo(N * 0.5, N * 0.84); x.quadraticCurveTo(N * 0.33, N * 0.8, N * 0.15, N * 0.83); x.lineTo(N * 0.19, N * 0.6); x.quadraticCurveTo(N * 0.35, N * 0.57, N * 0.5, N * 0.62); x.fill();
  const pageR = x.createLinearGradient(N * 0.5, 0, N * 0.85, 0); pageR.addColorStop(0, '#fffaf0'); pageR.addColorStop(1, '#e0d2b4');
  x.fillStyle = pageR; x.beginPath(); x.moveTo(N * 0.5, N * 0.84); x.quadraticCurveTo(N * 0.67, N * 0.8, N * 0.85, N * 0.83); x.lineTo(N * 0.81, N * 0.6); x.quadraticCurveTo(N * 0.65, N * 0.57, N * 0.5, N * 0.62); x.fill();
  x.strokeStyle = 'rgba(80,60,40,0.5)'; x.lineWidth = N * 0.005; for (let i = 0; i < 6; i++) { const yy = N * (0.65 + i * 0.03); x.beginPath(); x.moveTo(N * 0.22, yy); x.lineTo(N * 0.46, yy + N * 0.005); x.stroke(); x.beginPath(); x.moveTo(N * 0.54, yy + N * 0.005); x.lineTo(N * 0.78, yy); x.stroke(); }
  // oil lamp
  x.fillStyle = '#b8862a'; x.beginPath(); x.ellipse(N * 0.5, N * 0.58, N * 0.13, N * 0.03, 0, 0, 7); x.fill();
  const body = x.createLinearGradient(N * 0.38, 0, N * 0.62, 0); body.addColorStop(0, '#8a5a1a'); body.addColorStop(0.4, '#e8b84a'); body.addColorStop(1, '#7a4a12');
  x.fillStyle = body; x.beginPath(); x.ellipse(N * 0.5, N * 0.5, N * 0.11, N * 0.08, 0, 0, 7); x.fill();
  x.fillRect(N * 0.47, N * 0.52, N * 0.06, N * 0.06);
  x.strokeStyle = '#8a5a1a'; x.lineWidth = N * 0.018; x.beginPath(); x.arc(N * 0.64, N * 0.5, N * 0.04, -1.2, 1.4); x.stroke();
  x.fillStyle = '#6a4212'; x.fillRect(N * 0.45, N * 0.41, N * 0.1, N * 0.03);
  const glass = x.createLinearGradient(N * 0.43, 0, N * 0.57, 0); glass.addColorStop(0, 'rgba(220,240,250,0.55)'); glass.addColorStop(0.5, 'rgba(255,255,255,0.85)'); glass.addColorStop(1, 'rgba(200,225,240,0.55)');
  x.fillStyle = glass; x.beginPath(); x.moveTo(N * 0.45, N * 0.41); x.quadraticCurveTo(N * 0.4, N * 0.33, N * 0.45, N * 0.24); x.lineTo(N * 0.55, N * 0.24); x.quadraticCurveTo(N * 0.6, N * 0.33, N * 0.55, N * 0.41); x.fill();
  const fl = x.createRadialGradient(N * 0.5, N * 0.33, 0, N * 0.5, N * 0.33, N * 0.06); fl.addColorStop(0, '#fff8d0'); fl.addColorStop(0.5, '#ffb840'); fl.addColorStop(1, 'rgba(255,140,40,0)');
  x.fillStyle = fl; x.beginPath(); x.ellipse(N * 0.5, N * 0.33, N * 0.03, N * 0.055, 0, 0, 7); x.fill();
  x.fillStyle = '#6a4212'; x.fillRect(N * 0.46, N * 0.22, N * 0.08, N * 0.02);
  return c;
}
function openPuzzle(kind) {
  PZ.kind = kind; PZ.sel = -1;
  if (kind === 'swap' && !S.puz.swap) {
    const R = rng(Date.now() & 0xffff), a = [...Array(36).keys()];
    do { for (let i = 35; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } } while (a.filter((v, i) => v === i).length > 3);
    S.puz.swap = a; save();
  }
  if (kind === 'pipes' && !S.puz.pipes) { S.puz.pipes = makePipes(); save(); }
  const N = puzzleCanvasSize();
  $('ptitle').textContent = kind === 'swap' ? '📚 The Library Door' : '✂️ The Craft Shop Door';
  $('pbody').innerHTML = `<p class="muted small">${kind === 'swap' ? 'Tap a square, then tap another: they swap places. Make the picture whole.' : 'Tap a tile to turn it a quarter turn. Connect every rod so there are no loose ends.'}</p>` +
    `<canvas id="pzc" width="${N * DPR}" height="${N * DPR}" style="width:${N}px;height:${N}px;display:block;margin:8px auto;border-radius:8px;touch-action:none"></canvas>` +
    '<button class="wide" id="pzdone">Step back</button>';
  const c = $('pzc'); PZ.cell = N / 6; PZ.N = N;
  if (kind === 'swap') {
    PZ.pic = makeLampPicture(N * DPR);
    const prev = document.createElement('div'); prev.className = 'muted small'; prev.style.textAlign = 'center';
    prev.innerHTML = `The finished picture:<br><img src="${PZ.pic.toDataURL()}" style="width:96px;height:96px;border-radius:6px;margin-top:4px">`;
    $('pzdone').before(prev);
  }
  c.addEventListener('click', e => { e.stopPropagation(); const r = c.getBoundingClientRect(); puzzleTap(Math.floor((e.clientX - r.left) / PZ.cell), Math.floor((e.clientY - r.top) / PZ.cell)); });
  $('pzdone').addEventListener('click', e => { e.stopPropagation(); closePanel(); });
  $('panel').classList.add('show');
  drawPuzzle();
}
function puzzleTap(cx, cy) {
  if (cx < 0 || cy < 0 || cx > 5 || cy > 5) return;
  const i = cy * 6 + cx;
  if (PZ.kind === 'swap') {
    if (PZ.sel < 0) { PZ.sel = i; blip(900); }
    else { const a = S.puz.swap; [a[PZ.sel], a[i]] = [a[i], a[PZ.sel]]; PZ.sel = -1; blip(1200); save(); }
  } else {
    S.puz.pipes.r[i] = (S.puz.pipes.r[i] + 1) % 4; blip(700 + (i % 6) * 60); save();
    PZ.anim = PZ.anim || {}; PZ.anim[i] = performance.now(); animatePuzzle();
  }
  drawPuzzle();
  if (puzzleSolved()) setTimeout(puzzleWin, PZ.kind === 'pipes' ? 700 : 400);
}
// tiles turn smoothly over half a second
function animatePuzzle() {
  if (PZ.raf) return;
  const step = () => { drawPuzzle(); PZ.raf = Object.keys(PZ.anim || {}).length && $('pzc') ? requestAnimationFrame(step) : 0; };
  PZ.raf = requestAnimationFrame(step);
}
function puzzleSolved() {
  if (PZ.kind === 'swap') return S.puz.swap.every((v, i) => v === i);
  const P = S.puz.pipes, m = (i) => rotMask(P.conn[i], P.r[i]);
  for (let i = 0; i < 36; i++) {
    const x = i % 6, y = (i / 6) | 0, k = m(i);
    if ((k & 1) && (y === 0 || !(m(i - 6) & 4))) return false;
    if ((k & 2) && (x === 5 || !(m(i + 1) & 8))) return false;
    if ((k & 4) && (y === 5 || !(m(i + 6) & 1))) return false;
    if ((k & 8) && (x === 0 || !(m(i - 1) & 2))) return false;
  }
  const seen = new Set([0]), q = [0];
  while (q.length) { const i = q.pop(), k = m(i); [[1, -6], [2, 1], [4, 6], [8, -1]].forEach(([b, d]) => { if (k & b && !seen.has(i + d)) { seen.add(i + d); q.push(i + d); } }); }
  return seen.size === 36;
}
function puzzleWin() {
  if (!panelOpen()) return;
  closePanel(); chime(4);
  if (PZ.kind === 'swap') {
    S.flags.libOpen = true; G.setZone('v_library', 0); save(); burst(11, 5, '#fff3b0', 36);
    say(['The last tile clicks into place. The picture glows, lamp and book together, and the hex around the library breaks like thin ice.',
      'The door swings open. From somewhere inside comes a soft "Hoo?"']);
  } else {
    S.flags.craftsDoor = true; save(); burst(30, 12, '#e7c36a', 30);
    say(['Every rod connects. The rings spin, the lock clicks, and the door creaks open.', 'Inside, the shop looks empty... but you hear tiny, worried squeaks.']);
  }
}
function rotMask(k, r) { for (let i = 0; i < r; i++) k = ((k << 1) | (k >> 3)) & 15; return k; }
function makePipes() {
  const R = rng(Date.now() & 0xffff), conn = new Array(36).fill(0), seen = new Set([0]), stack = [0];
  while (stack.length) {
    const i = stack[stack.length - 1], x = i % 6, y = (i / 6) | 0;
    const opts = [[1, 4, -6, y > 0], [2, 8, 1, x < 5], [4, 1, 6, y < 5], [8, 2, -1, x > 0]].filter(o => o[3] && !seen.has(i + o[2]));
    if (!opts.length) { stack.pop(); continue; }
    const [b, ob, d] = opts[Math.floor(R() * opts.length)];
    conn[i] |= b; conn[i + d] |= ob; seen.add(i + d); stack.push(i + d);
  }
  const r = conn.map(() => R() < 0.08 ? 0 : 1 + Math.floor(R() * 3));
  return { conn, r };
}
function drawPuzzle() {
  const c = $('pzc'); if (!c) return;
  const x = c.getContext('2d'), N = PZ.N, cs = N / 6;
  x.setTransform(DPR, 0, 0, DPR, 0, 0); x.clearRect(0, 0, N, N);
  if (PZ.kind === 'swap') {
    const a = S.puz.swap, src = PZ.pic.width / 6;
    for (let i = 0; i < 36; i++) {
      const v = a[i], sx = (v % 6) * src, sy = ((v / 6) | 0) * src, dx = (i % 6) * cs, dy = ((i / 6) | 0) * cs;
      x.drawImage(PZ.pic, sx, sy, src, src, dx, dy, cs, cs);
      x.strokeStyle = 'rgba(60,40,30,0.35)'; x.lineWidth = 1; x.strokeRect(dx + 0.5, dy + 0.5, cs - 1, cs - 1);
      if (i === PZ.sel) { x.strokeStyle = '#7b6fd6'; x.lineWidth = 4; x.strokeRect(dx + 2, dy + 2, cs - 4, cs - 4); }
    }
  } else {
    const P = S.puz.pipes, solved = puzzleSolved();
    for (let i = 0; i < 36; i++) {
      const dx = (i % 6) * cs, dy = ((i / 6) | 0) * cs, k = rotMask(P.conn[i], P.r[i]);
      const bg = x.createLinearGradient(dx, dy, dx + cs, dy + cs); bg.addColorStop(0, '#5a4a3a'); bg.addColorStop(1, '#3a2e26');
      x.fillStyle = bg; x.fillRect(dx, dy, cs, cs); x.strokeStyle = 'rgba(0,0,0,0.4)'; x.strokeRect(dx + 0.5, dy + 0.5, cs - 1, cs - 1);
      const cx = dx + cs / 2, cy = dy + cs / 2;
      let ang = 0, km = k;
      const t0 = PZ.anim && PZ.anim[i];
      if (t0 !== undefined) {
        const p = (performance.now() - t0) / 500;
        if (p >= 1) delete PZ.anim[i];
        else { const e = 1 - Math.pow(1 - p, 3); km = rotMask(P.conn[i], (P.r[i] + 3) % 4); ang = e * Math.PI / 2; }
      }
      x.save(); x.translate(cx, cy); x.rotate(ang);
      // a brass disk under the rods so the turn is easy to see
      const dg = x.createRadialGradient(-cs * 0.1, -cs * 0.1, cs * 0.05, 0, 0, cs * 0.44);
      dg.addColorStop(0, 'rgba(150,120,80,0.55)'); dg.addColorStop(1, 'rgba(90,70,50,0.35)');
      x.fillStyle = dg; x.beginPath(); x.arc(0, 0, cs * 0.44, 0, 7); x.fill();
      x.strokeStyle = 'rgba(230,200,140,0.35)'; x.lineWidth = 1.5; x.beginPath(); x.arc(0, 0, cs * 0.44, 0, 7); x.stroke();
      x.fillStyle = 'rgba(230,200,140,0.6)'; x.beginPath(); x.arc(cs * 0.33, -cs * 0.33, cs * 0.025, 0, 7); x.fill();
      x.lineCap = 'round'; x.strokeStyle = solved ? '#ffe39a' : '#d8a84a'; x.lineWidth = cs * 0.14;
      [[1, 0, -1], [2, 1, 0], [4, 0, 1], [8, -1, 0]].forEach(([b, ux, uy]) => { if (km & b) { x.beginPath(); x.moveTo(0, 0); x.lineTo(ux * cs / 2, uy * cs / 2); x.stroke(); } });
      x.strokeStyle = '#f0d080'; x.lineWidth = cs * 0.045; [[1, 0, -1], [2, 1, 0], [4, 0, 1], [8, -1, 0]].forEach(([b, ux, uy]) => { if (km & b) { x.beginPath(); x.moveTo(ux * cs * 0.1, uy * cs * 0.1); x.lineTo(ux * cs / 2, uy * cs / 2); x.stroke(); } });
      const deg = [1, 2, 4, 8].filter(b => km & b).length;
      x.strokeStyle = solved ? '#fff2b0' : '#e8c060'; x.lineWidth = cs * 0.07; x.beginPath(); x.arc(0, 0, cs * (deg === 1 ? 0.2 : 0.13), 0, 7); x.stroke();
      x.fillStyle = '#3a2e26'; x.beginPath(); x.arc(0, 0, cs * (deg === 1 ? 0.15 : 0.08), 0, 7); x.fill();
      x.restore();
    }
  }
}

function drawGate(hx, hy, a, g, chained) {
  ctx.save(); ctx.translate(hx, hy); ctx.rotate(a * Math.PI / 2);
  const L = GATE.len * TS, W = TS * 0.62;
  ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(-W / 2 + 4, 6, W, L);
  for (let i = 0; i < 6; i++) { ctx.fillStyle = C(i % 2 ? '#7a543b' : '#8a6448', g); ctx.fillRect(-W / 2, i * L / 6 + 2, W, L / 6 - 3); }
  ctx.fillStyle = C('#5f412d', g); ctx.fillRect(-W / 2, 0, 5, L); ctx.fillRect(W / 2 - 5, 0, 5, L);
  ctx.strokeStyle = C('#5f412d', g); ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(-W / 2, 4); ctx.lineTo(W / 2, L - 4); ctx.stroke();
  if (chained) { ctx.strokeStyle = C('#8f8a96', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(-W / 2, L * 0.55); ctx.lineTo(W / 2, L * 0.62); ctx.stroke(); ctx.fillStyle = C('#3a3a42', g); ctx.fillRect(-5, L * 0.56, 10, 9); }
  if (!G.flag('gateOpen')) { ctx.fillStyle = '#4a6a42'; for (let i = 0; i < 18; i++) { ctx.beginPath(); ctx.ellipse(-W / 2 + W * hash(i, 7), L * hash(3, i), 5, 3, i, 0, 7); ctx.fill(); } }
  ctx.restore();
}

// ---------------------------------------------------------------- symbol images, signpost, door seal
const _symImgs = {};
function symImg(k) {
  if (_symImgs[k]) return _symImgs[k];
  const im = new Image();
  im.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${SYM[k]}</svg>`);
  return (_symImgs[k] = im);
}
const SIGN_PLACES = ['Thistledown', 'The Keep', 'Fairy Woods', 'The Quarry'];
const SIGN_DIRS = [['North', 0], ['East', 2], ['South', 3], ['West', 1]];   // correct place index for each arm
function openSignpost() {
  S.puz.sign = S.puz.sign || [2, 3, 0, 1];
  const draw = () => {
    $('ptitle').textContent = '🪧 The Old Signpost';
    $('pbody').innerHTML = '<p class="muted small">Tap an arm to turn it to the next place. Point each place the right way.</p>' +
      '<div class="signgrid">' + SIGN_DIRS.map(([d], i) => `<div class="signarm a${i}"><div class="dir">${d}</div><button data-arm="${i}">${SIGN_PLACES[S.puz.sign[i]]} ${['⬆', '➡', '⬇', '⬅'][i]}</button></div>`).join('') + '<div class="signpole"></div></div>' +
      '<button class="wide" id="sgdone">Step back</button>';
    $('pbody').querySelectorAll('[data-arm]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation(); const i = +b.dataset.arm; S.puz.sign[i] = (S.puz.sign[i] + 1) % 4; blip(800 + i * 120); save();
      if (SIGN_DIRS.every(([, c], k) => S.puz.sign[k] === c)) { closePanel(); S.flags.signpostSolved = true; save(); chime(4); burst(17.5, 7.5, '#fff3b0', 30); G.give('compass'); G.curio('compass'); say(['With the last arm pointing true, there\'s a click, and a little door pops open in the post.']); }
      else draw();
    }));
    $('sgdone').addEventListener('click', e => { e.stopPropagation(); closePanel(); });
  };
  draw();
  $('panel').classList.add('show');
}
const OWL_BOOKS = {
  symbols: ['AMBROSE: Symbols! The marks carved all over this land. The rune by your hut, the signs on the Keep. Very useful, if you want to read the land like a book.'],
  vegetation: ['AMBROSE: Vegetation. Every plant from here to the hills, and which ones are good for what. Spell-makers swear by it.'],
  creatures: ['AMBROSE: Creatures of Hexwood. Who lives where, and what they like. You\'ll find friends in there you haven\'t met yet.'],
  moss: ['AMBROSE: Old Moss. Ah. That one is about the keeper of this land, before the hex. Read it. Then come and ask me about Moss.'],
};
const OWL_ITEMS = {
  crystal: ['Hmm! Clear as ice, and cold... and it hums. Do you hear that? Very faint.', 'I confess I don\'t know what it is. A fairy would know more about such things than an old owl. Ask Fennel.'],
  glowcrystal: ['That crystal is full of fairy magic now. Fennel\'s doing, I\'d wager. Grind it and the magic goes wherever the dust goes.'],
  shard: ['A crystal shard. Tiny, but it carries a great deal of magic. That\'s why your powders work.'],
  crystaldust: ['Crystal dust, fine as flour. It spreads magic thin and wide. Fennel would know best how to use it.'],
  tbutton: ['A silver coat button with a curly T. Very fine work. Somebody important lost that... or somebody dreamy and careless.'],
  locket: ['A locket engraved "Tig". I remember that name. Ask me about Tig, if you like.'],
  goblet: ['Silver, from the Keep. The looping knot on it is the Keep\'s old mark. They drank toasts from those at the Games.'],
  compass: ['A brass compass from the old signpost. It always points true north. North is where the Blue Tower stands, they say.'],
  mossnote: ['"Keep the fires lit, the lights on, the music playing." That\'s Moss\'s hand. I\'d know it anywhere.'],
  wisp: ['A Wisp Feather! Wisps were the land\'s little lantern-keepers. Their feathers are pure writing magic.'],
  bead: ['A blue glass bead. Pretty, and nothing more. Fennel adores that sort of thing.'],
  pick: ['A miner\'s pick, from the Keep\'s storeroom. The quarry folk used to sing while they swung those.'],
};
function openAskOwl() {
  const ks = Object.keys(S.inv).filter(k => G.count(k) > 0 && ITEMS[k]);
  $('ptitle').textContent = '🦉 Ask Ambrose about...';
  $('pbody').innerHTML = '<p class="muted small">Tap something from your backpack.</p><div class="askgrid">' + ks.map(k => `<button data-ask="${k}">${ITEMS[k].icon}<br><span>${ITEMS[k].name}</span></button>`).join('') + '</div>';
  $('pbody').querySelectorAll('[data-ask]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); G.owlAbout(b.dataset.ask); }));
  $('panel').classList.add('show');
}
function gardenFairyPos(i) { const o = OBJECTS.find(o => o.id === 'gfairy' + i); return { x: o.tx + 0.5, y: o.ty + 0.5 }; }
function pick(a) { return a[Math.floor(Math.random() * a.length)]; }

// ---------------------------------------------------------------- the cracked gate spell on the Keep's stairs: slide the pieces back into the square
const GP_SHAPE = ['AAABBB', 'ACCCBD', 'ACEEDD', 'FCEEDG', 'FFEGGG', 'FFFGGG'];
const GP_START = { A: [0.8, 0.8], B: [7.6, 1.6], C: [13.2, 0.9], D: [14.6, 7.2], E: [14.2, 12.8], F: [7.4, 13.2], G: [0.8, 7.0] };
const GP_COLORS = { A: '#f5b3b3', B: '#f7cf9e', C: '#f3ef9c', D: '#b9eaa8', E: '#a8e3e0', F: '#aac6f2', G: '#d4b8f0' };
function openGatePuzzle() {
  const pieces = Object.keys(GP_START).map(id => {
    const cells = []; GP_SHAPE.forEach((r, y) => r.split('').forEach((c, x) => { if (c === id) cells.push([x, y]); }));
    const mx = Math.min(...cells.map(c => c[0])), my = Math.min(...cells.map(c => c[1]));
    return { id, cells: cells.map(([x, y]) => [x - mx, y - my]), tx: 6 + mx, ty: 6 + my, x: GP_START[id][0], y: GP_START[id][1] };
  });
  $('ptitle').textContent = '✨ The Cracked Gate Spell';
  const size = Math.min(360, Math.floor(($('panel').clientWidth || 380) - 36));
  $('pbody').innerHTML = `<p class="muted small">Drag the drifting pieces back into the square. They don't turn. When every piece is close to its place, the spell mends itself.</p><canvas id="gpc" width="${size * 2}" height="${size * 2}" style="width:${size}px;height:${size}px;touch-action:none;display:block;margin:6px auto;border-radius:14px"></canvas><button class="wide" id="gpdone">Step back</button>`;
  const cv = $('gpc'), c2 = cv.getContext('2d'), U = size * 2 / 18;
  let drag = null, solved = 0, raf;
  const draw = (tm) => {
    c2.clearRect(0, 0, cv.width, cv.height);
    const bg = c2.createRadialGradient(cv.width / 2, cv.height / 2, U, cv.width / 2, cv.height / 2, U * 12); bg.addColorStop(0, '#e8e6ef'); bg.addColorStop(1, '#b9b6c6'); c2.fillStyle = bg; c2.fillRect(0, 0, cv.width, cv.height);
    for (let i = 0; i < 14; i++) { const t = tm / 4000 + i; c2.fillStyle = 'rgba(255,255,255,0.18)'; c2.beginPath(); c2.ellipse((Math.sin(t * 0.7 + i) * 0.4 + 0.5) * cv.width, ((i * 0.37 + t * 0.03) % 1) * cv.height, U * 3, U * 1.2, 0, 0, 7); c2.fill(); }
    c2.strokeStyle = 'rgba(70,66,84,0.75)'; c2.lineWidth = U * 0.12; c2.setLineDash([U * 0.4, U * 0.25]); c2.strokeRect(6 * U, 6 * U, 6 * U, 6 * U); c2.setLineDash([]);
    c2.fillStyle = 'rgba(70,66,84,0.12)'; c2.fillRect(6 * U, 6 * U, 6 * U, 6 * U);
    pieces.forEach(p => {
      const px = solved ? p.tx : p.x, py = solved ? p.ty : p.y;
      c2.fillStyle = GP_COLORS[p.id]; c2.globalAlpha = drag && drag.p === p ? 0.95 : 0.82;
      p.cells.forEach(([cx, cy]) => { c2.beginPath(); c2.roundRect ? c2.roundRect((px + cx) * U + 1, (py + cy) * U + 1, U - 2, U - 2, U * 0.2) : c2.rect((px + cx) * U + 1, (py + cy) * U + 1, U - 2, U - 2); c2.fill(); });
      c2.globalAlpha = 1;
    });
    if (solved) { const k = Math.min(1, (tm - solved) / 500); c2.fillStyle = `rgba(255,240,180,${0.6 * Math.sin(k * Math.PI)})`; c2.fillRect(5.5 * U, 5.5 * U, 7 * U, 7 * U); if (k >= 1) { finish(); return; } }
    raf = requestAnimationFrame(draw);
  };
  const finish = () => { cancelAnimationFrame(raf); closePanel(); S.flags.stairGate = true; ['k_uphall', 'k_study', 'k_living', 'keepup2'].forEach(z => G.setZone(z, 0)); save(); chime(4); burst(3, 13.5, '#fff3b0', 36);
    say(['The last piece slides home. The whole square flashes gold... and the gate spell lets out a long, contented sigh and fades away.', 'The stairs up are open.']); };
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 18, (e.clientY - r.top) / r.height * 18]; };
  cv.addEventListener('pointerdown', e => { e.stopPropagation(); if (solved) return; const [x, y] = pt(e);
    for (let i = pieces.length - 1; i >= 0; i--) { const p = pieces[i]; if (p.cells.some(([cx, cy]) => x >= p.x + cx && x < p.x + cx + 1 && y >= p.y + cy && y < p.y + cy + 1)) { drag = { p, ox: x - p.x, oy: y - p.y }; pieces.splice(i, 1); pieces.push(p); cv.setPointerCapture(e.pointerId); break; } } });
  cv.addEventListener('pointermove', e => { if (!drag) return; e.stopPropagation(); const [x, y] = pt(e); drag.p.x = clamp(x - drag.ox, 0, 18 - 1); drag.p.y = clamp(y - drag.oy, 0, 18 - 1); });
  cv.addEventListener('pointerup', e => { if (!drag) return; e.stopPropagation(); drag = null; blip(600);
    if (pieces.every(p => Math.abs(p.x - p.tx) <= 0.5 && Math.abs(p.y - p.ty) <= 0.5)) { solved = performance.now(); chime(3); } });
  $('gpdone').addEventListener('click', e => { e.stopPropagation(); cancelAnimationFrame(raf); closePanel(); });
  $('panel').classList.add('show');
  raf = requestAnimationFrame(draw);
  window._gp = pieces;   // for testing
}

// Fennel opens the veil in three steps. She always recounts where you are, then asks for the next piece.
const VEIL_STEPS = [
  { name: 'something bright and pretty to focus on: the blue glass bead, or a shiny button', has: () => ['bead', 'button'].find(k => G.has(k)), done: 'the blue glass bead to focus on' },
  { name: 'Crystal Dust, a shard ground fine at the mortar, to spread the magic thin and wide', has: () => G.has('crystaldust') ? 'crystaldust' : null, done: 'crystal dust, hanging all across the veil' },
  { name: 'a finished Kindle Cube, so the fire can carry the magic across the whole veil', has: () => S.pouch.some(p => p.type === 'kindlecube') ? 'kindle' : null, done: 'a Kindle Cube' },
];
function veilTalk() {
  const step = S.veilStep || 0;
  if (step === 0 && (S.favor || 0) < 3) { G.say(['FENNEL: That\'s the way to the Fairy Garden. My home! But opening the veil takes powerful magic.', 'FENNEL: I\'m not strong enough right now. Maybe once I\'ve had a few more treats...']); return; }
  const recap = step === 0 ? ['FENNEL: I think I can open it! But I need to build my magic up, one piece at a time, in this order:',
      '1. ' + VEIL_STEPS[0].name + '.', '2. ' + VEIL_STEPS[1].name + '.', '3. ' + VEIL_STEPS[2].name + '.']
    : ['FENNEL: So far we\'ve given the veil ' + VEIL_STEPS.slice(0, step).map(v => v.done).join(', and ') + '.', 'FENNEL: Next I need ' + VEIL_STEPS[step].name + '.'];
  const have = VEIL_STEPS[step].has();
  if (!have) { G.say(recap.concat(['FENNEL: Bring it back here to the veil when you have it. I\'ll be ready.'])); return; }
  const label = have === 'kindle' ? 'your Kindle Cube' : 'the ' + ITEMS[have].name;
  G.say(recap, () => choice(`FENNEL: Oh, you have ${label}! Shall we try it now?`, [`Give Fennel ${label}`, 'Remind me what you need', 'Not yet'], c => {
    if (c === 1) { G.say(['FENNEL: Three things, in order: ' + VEIL_STEPS.map((v, i) => (i < step ? '✓ ' : '') + v.name.split(',')[0]).join('; ') + '.']); return; }
    if (c) return;
    if (have === 'kindle') {
      S.pouch.splice(S.pouch.findIndex(p => p.type === 'kindlecube'), 1); S.veilStep = 3; S.flags.veilOpen = true; rebuildSolids(); save(); chime(4); burst(30.5, 11, '#ffd27a', 40); burst(30.5, 11, '#d9b8ff', 30);
      G.say(['Fennel flings the cube into the glittering dust. A ripple of golden fire races across the veil, and the whole shimmer peels open like a curtain.', 'FENNEL: Home! Come on, come see the Fairy Garden!']);
      return;
    }
    G.take(have); S.veilStep = step + 1; save(); burst(S.px, S.py - 1, '#d9b8ff', 20); chime(2);
    G.say(step === 0 ? ['Fennel holds the bead up to the veil. It ripples, like a pond when a pebble drops in.', 'FENNEL: It\'s listening! Next: Crystal Dust. Grind a crystal shard at the mortar, fine as flour.']
      : ['Fennel tosses the crystal dust into the air. It hangs there, glittering, all across the veil.', 'FENNEL: Last thing: a Kindle Cube. A little fire to make it all catch!']);
  }));
}

function openShelf() {
  const draw = () => {
    $('ptitle').textContent = '🗄️ Spell Shelf';
    const max = S.pouchMax || 6;
    let html = '<p class="muted small">Set ready spells aside here and take them back any time. Charges stay as they are.</p><h3>In your Pouch (' + S.pouch.length + '/' + max + ')</h3>';
    html += S.pouch.length ? S.pouch.map((p, i) => `<div class="recipe"><div class="out">${SPELL_ITEMS[p.type].icon} ${S.pages[SPELL_ITEMS[p.type].page] && S.pages[SPELL_ITEMS[p.type].page].cast ? SPELL_ITEMS[p.type].name : 'Unknown ' + SPELL_ITEMS[p.type].shape}${SPELL_ITEMS[p.type].charges ? ' (' + p.charges + ')' : ''}</div><button data-put="${i}">Put on shelf</button></div>`).join('') : '<p class="muted">Empty.</p>';
    html += '<h3>On the shelf</h3>' + (S.shelf.length ? S.shelf.map((p, i) => `<div class="recipe"><div class="out">${SPELL_ITEMS[p.type].icon} ${S.pages[SPELL_ITEMS[p.type].page] && S.pages[SPELL_ITEMS[p.type].page].cast ? SPELL_ITEMS[p.type].name : 'Unknown ' + SPELL_ITEMS[p.type].shape}${SPELL_ITEMS[p.type].charges ? ' (' + p.charges + ')' : ''}</div><button data-take="${i}" ${S.pouch.length >= max ? 'disabled' : ''}>Take</button></div>`).join('') : '<p class="muted">Nothing here yet.</p>');
    $('pbody').innerHTML = html;
    $('pbody').querySelectorAll('[data-put]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); S.shelf.push(S.pouch.splice(+b.dataset.put, 1)[0]); blip(700); save(); draw(); }));
    $('pbody').querySelectorAll('[data-take]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); if (S.pouch.length >= max) return; S.pouch.push(S.shelf.splice(+b.dataset.take, 1)[0]); blip(900); save(); draw(); }));
  };
  draw();
  $('panel').classList.add('show');
}
const SEAL_SYMS = ['knot', 'eye', 'wave', 'spiral', 'branch', 'moon'];
const SEAL_ANSWER = ['wave', 'knot', 'moon', 'branch'];
function openSeal() {
  S.puz.seal = S.puz.seal || [1, 3, 1, 5];
  const draw = () => {
    $('ptitle').textContent = '🏰 The Sealed Door';
    $('pbody').innerHTML = '<p class="muted small">Four numbered slots, each showing a symbol. Tap a slot to turn it.</p><div class="seal">' +
      ['I', 'II', 'III', 'IV'].map((n, i) => `<div class="slot"><div class="num">${n}</div><button data-slot="${i}"><img src="${symImg(SEAL_SYMS[S.puz.seal[i]]).src}" width="56" height="56"></button></div>`).join('') +
      '</div><button class="wide" id="slpush">Press the door</button><br><button class="wide" id="sldone" style="margin-top:8px">Step back</button>';
    $('pbody').querySelectorAll('[data-slot]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); const i = +b.dataset.slot; S.puz.seal[i] = (S.puz.seal[i] + 1) % 6; blip(700 + i * 150); save(); draw(); }));
    $('slpush').addEventListener('click', e => {
      e.stopPropagation();
      if (SEAL_ANSWER.every((k, i) => SEAL_SYMS[S.puz.seal[i]] === k)) {
        closePanel(); S.flags.keepOpen = true; G.setZone('keepyard', 0); save(); chime(4); burst(15, 10, '#e6e6ff', 40);
        say(['The four symbols glow, one after another: I, II, III, IV. The ring of gray light around the door cracks... and shatters into sparkles.', 'The great door of the Keep swings slowly open.']);
      } else { blip(300); toast('The seal hums, but nothing happens.'); }
    });
    $('sldone').addEventListener('click', e => { e.stopPropagation(); closePanel(); });
  };
  draw();
  $('panel').classList.add('show');
}

// ---------------------------------------------------------------- reading library books
let reading = null;
function openBook(id) {
  reading = { id, page: 0 }; if (S.booksRead) { S.booksRead[id] = true; save(); }
  renderBook();
  $('panel').classList.add('show');
}
function renderBook() {
  const b = BOOKS[reading.id], pages = b.pages(), n = pages.length;
  reading.page = clamp(reading.page, 0, n - 1);
  $('ptitle').textContent = '📕 ' + b.title;
  $('pbody').innerHTML = `<div class="page bookpage">${pages[reading.page]}</div>` +
    `<div class="booknav"><button id="bkprev" ${reading.page ? '' : 'disabled'}>‹ Back</button><span>${reading.page + 1} / ${n}</span><button id="bknext" ${reading.page < n - 1 ? '' : 'disabled'}>Next ›</button></div>` +
    '<button class="wide" id="bkclose">Close the book</button>';
  $('pbody').scrollTop = 0;
  $('bkprev').addEventListener('click', e => { e.stopPropagation(); reading.page--; blip(900); renderBook(); });
  $('bknext').addEventListener('click', e => { e.stopPropagation(); reading.page++; blip(1000); renderBook(); });
  $('bkclose').addEventListener('click', e => { e.stopPropagation(); closePanel(); });
}

// ---------------------------------------------------------------- bureau dial puzzle
const DIAL = ['🌙', '⭐', '🍃', '🌰'];
const DIAL_ANSWER = [0, 2, 3];
let dialVals = [1, 0, 1];
function openBureau() {
  let html = '<p>A heavy bureau with one locked drawer. Three little brass dials sit above the keyhole.</p><p class="plaque">"From high to low, as light falls."</p><div class="dials">';
  dialVals.forEach((v, i) => { html += `<button class="dial" data-dial="${i}">${DIAL[v]}</button>`; });
  html += '</div><button id="trydrawer" class="wide">Try the drawer</button>';
  $('ptitle').textContent = '🗄️ The Bureau';
  $('pbody').innerHTML = html;
  $('pbody').querySelectorAll('[data-dial]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation(); const i = +b.dataset.dial; dialVals[i] = (dialVals[i] + 1) % DIAL.length; b.textContent = DIAL[dialVals[i]]; blip(900 + i * 150);
  }));
  $('trydrawer').addEventListener('click', e => {
    e.stopPropagation();
    if (dialVals.every((v, i) => v === DIAL_ANSWER[i])) {
      closePanel();
      S.flags.bookFound = true; S.pages.write = { cast: false };
      chime(4); burst(11, 7.5, '#fff3b0', 30);
      S.inv.wisp = (S.inv.wisp || 0) + 1;
      save(); refreshHud();
      say(['Click! The drawer slides open.', 'Inside: an old leather spellbook, and a single glowing feather.',
        'You take the 📖 Spellbook and a 💫 Wisp Feather.',
        'The book falls open to its first page. "A spell for writing magic," it says, with a list of ingredients.',
        '(Tap 📖 at the top of the screen to read your Spellbook.)']);
    } else { blip(300); toast('The drawer won\'t budge.'); }
  });
  $('panel').classList.add('show');
}

// ================================================================ audio
let AC = null;
function audioInit() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } }
  if (AC && AC.state === 'suspended') AC.resume();
}
function tone(f, delay, dur, type = 'sine', vol = 0.12) {
  if (!AC) return;
  const t = AC.currentTime + delay;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(AC.destination); o.start(t); o.stop(t + dur + 0.05);
}
function chime(n = 1) {
  const sets = { 1: [880, 1318], 2: [659, 880, 1318], 3: [523, 659, 784, 1047], 4: [523, 659, 784, 1047, 1319, 1568] };
  (sets[n] || sets[1]).forEach((f, i) => { tone(f, i * 0.11, 1.1, 'sine', 0.1); tone(f * 2, i * 0.11, 0.5, 'triangle', 0.025); });
}
function blip(f = 1200) { tone(f, 0, 0.12, 'triangle', 0.06); }
function sparkleSound() { [1568, 1976, 2349, 2637].forEach((f, i) => tone(f, i * 0.05, 0.3, 'sine', 0.05)); }

// ================================================================ particles
function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = 0.5 + Math.random() * 2.2;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 0.5, life: 0.8 + Math.random() * 0.8, max: 1.6, color, r: 0.04 + Math.random() * 0.05 });
  }
}

// ================================================================ update
let last = performance.now(), saveT = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (started) update(dt);
  render(now / 1000);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
requestAnimationFrame(frame);
}
function update(dt) {
  paused = dlg.open || panelOpen() || fade > 0.5;
  S.time += dt;
  for (const z of allZones()) {
    const t = S.zones[z.id];
    if (typeof t !== 'number') { S.zones[z.id] = 1; continue; }
    if (typeof zoneDisp[z.id] !== 'number' || isNaN(zoneDisp[z.id])) zoneDisp[z.id] = t;
    zoneDisp[z.id] += (t - zoneDisp[z.id]) * Math.min(1, dt * 0.9);
    if (Math.abs(zoneDisp[z.id] - t) < 0.002) zoneDisp[z.id] = t;
  }
  if (lightT > 0) lightT = Math.max(0, lightT - dt);
  if (seeker) { seeker.t += dt; if (seeker.t > 2.2) { seeker = null; finishSeeker(); } }
  if (fadeDir) {
    fade += fadeDir * dt * 4;
    if (fadeDir > 0 && fade >= 1) { fade = 1; fadeDir = -1; if (fadeCb) { fadeCb(); fadeCb = null; } }
    if (fadeDir < 0 && fade <= 0) { fade = 0; fadeDir = 0; }
  }
  if (carrying && !paused) updateCarry(dt);
  if (!paused) updateWagon();
  if (!paused && !seeker) {
    const [mx, my] = moveInput();
    if ((mx || my) && !(carrying && carrying.mode === 'position')) {
      const sp = (G.has('boots') ? 4.3 : 3.6) * dt, r = 0.3;
      const nx = S.px + mx * sp, ny = S.py + my * sp;
      if (boxFree(S.map, nx, S.py, r)) S.px = nx;
      if (boxFree(S.map, S.px, ny, r)) S.py = ny;
      if (Math.abs(mx) > 0.2) S.dir = mx < 0 ? -1 : 1;
      S.walk = (S.walk || 0) + dt * 9;
    }
  }
  updateCreatures(dt);
  updateChain(dt);
  edgeExits();
  if (S.map === 'keepyard' && S.py > 7.5 && !S.visited.keepfront) S.visited.keepfront = true;
  particles.forEach(p => { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.94; p.vy *= 0.94; p.life -= dt; });
  particles = particles.filter(p => p.life > 0);
  // zone entry
  const z = zoneAt(S.map, Math.floor(S.px), Math.floor(S.py));
  if (z !== curZone) { curZone = z; showZoneName(z.name); }
  updateFairy(dt);
  acts = paused ? [] : findActs();
  refreshHud();
  saveT += dt; if (saveT > 5) { saveT = 0; save(); }
}
// map edges that lead somewhere: [from, edge, min, max (along the edge), to, x, y]
const EXITS = [
  ['out', 'W', 0, 99, 'road', -0.9, 8.5], ['road', 'E', 0, 99, 'out', 0.9, 17.5],
  ['road', 'W', 0, 99, 'village', -0.9, 25.5], ['village', 'E', 0, 99, 'road', 0.9, 8.5],
  ['village', 'W', 0, 99, 'westbank', -0.9, 13.5], ['westbank', 'E', 0, 99, 'village', 0.9, 13.5],
  ['village', 'S', 17, 23, 'crossroads', 15.5, 0.9], ['crossroads', 'N', 13, 18, 'village', 19.5, -0.9],
  ['crossroads', 'W', 0, 99, 'sunnylane', -0.9, 11.5], ['sunnylane', 'E', 0, 99, 'crossroads', 0.9, 10.5],
  ['westbank', 'S', 10, 15, 'sunnylane', 8.5, 0.9], ['sunnylane', 'N', 6, 11, 'westbank', 12.5, -0.9],
  ['sunnylane', 'S', 13, 18, 'keepyard', 15.5, 0.9], ['keepyard', 'N', 13, 18, 'sunnylane', 15.5, -0.9],
  ['keepyard', 'E', 12, 16, 'westside', 0.9, 13.5], ['westside', 'W', 11, 16, 'keepyard', -0.9, 14.5],
  ['westside', 'E', 11, 16, 'cquarry', 0.9, 13.5, () => G.flag('gateOpen')], ['cquarry', 'W', 11, 16, 'westside', -0.9, 13.5],
  ['westside', 'S', 13, 18, 'swamp', 15.5, 0.9],
  ['crossroads', 'S', 13, 18, 'westside', 15.5, 0.9, () => G.flag('rocksCleared')], ['westside', 'N', 13, 18, 'crossroads', 15.5, -0.9, () => G.flag('rocksCleared')],
  ['crossroads', 'E', 8, 13, 'fairygarden', 0.9, 10.5, () => G.flag('veilOpen')], ['fairygarden', 'W', 8, 13, 'crossroads', -0.9, 10.5], ['swamp', 'N', 13, 18, 'westside', 15.5, -0.9],
];
function edgeExits() {
  if (fadeDir || paused) return;
  const m = MAPS[S.map];
  for (const [from, edge, a, b, to, x, y, ok] of EXITS) {
    if (from !== S.map || (ok && !ok())) continue;
    const along = edge === 'N' || edge === 'S' ? S.px : S.py;
    if (along < a || along > b) continue;
    const hit = edge === 'W' ? S.px < 0.45 : edge === 'E' ? S.px > m.w - 0.45 : edge === 'N' ? S.py < 0.45 : S.py > m.h - 0.45;
    if (!hit) continue;
    const t = MAPS[to];   // negative coordinates count from the far edge
    G.goMap(to, x < 0 ? t.w + x : x, y < 0 ? t.h + y : y);
    return;
  }
}
function updateFairy(dt) {
  if (!OUTDOOR.includes(S.map) || !G.flag('fairyFree')) return;
  if (!S.fairyOut) {
    if (S.map !== 'out') return;
    const r = OBJECTS.find(o => o.id === 'rune');
    if (S.px > r.tx && S.px < r.tx + r.tw && S.py > r.ty && S.py < r.ty + r.th) {
      S.fairyOut = true; fairyRT = { x: 7.8, y: 15.4 }; chime(2);
      notice('✨ Fennel zips out of the hut to join you! Tap her anytime to talk. She goes home when you go inside.');
    }
    return;
  }
  if (!fairyRT) fairyRT = { x: S.px, y: S.py - 1 };
  const tx = S.px - 0.8 * S.dir, ty = S.py - 0.75;
  const d = Math.hypot(tx - fairyRT.x, ty - fairyRT.y);
  const k = Math.min(1, dt * (d > 4 ? 4 : 2));
  fairyRT.x += (tx - fairyRT.x) * k; fairyRT.y += (ty - fairyRT.y) * k;
}
function showZoneName(n) {
  const el = $('zonename'); el.textContent = n; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
}
function startFade(cb) { fadeDir = 1; fadeCb = cb; }

let hudCache = '';
function refreshHud() {
  const st = `${G.flag('bookFound')}|${Math.ceil(lightT)}|${seeker ? 1 : 0}|${S.newBook}|${S.newJournal}`;
  if (st === hudCache) return;
  hudCache = st;
  document.querySelectorAll('#topbar [data-p]').forEach(b => {
    b.style.display = (b.dataset.p === 'satchel' || G.flag('bookFound')) ? '' : 'none';
    b.classList.toggle('badge', (b.dataset.p === 'book' && !!S.newBook) || (b.dataset.p === 'journal' && !!S.newJournal));
  });
  let s = '';
  if (lightT > 0) s += `<span>🌕 Light ${Math.ceil(lightT)}s</span>`;
  if (seeker) s += '<span>🔮 Seeking...</span>';
  $('status').innerHTML = s;
}

// ================================================================ render
let camX = 0, camY = 0;
function render(t) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = '#1d1a24'; ctx.fillRect(0, 0, VW, VH);
  if (!S) return;
  const m = MAPS[S.map];
  // camera
  const mw = m.w * TS, mh = m.h * TS;
  let cx = S.px * TS - VW / 2, cy = S.py * TS - VH / 2;
  cx = mw <= VW ? (mw - VW) / 2 : clamp(cx, 0, mw - VW);
  cy = mh <= VH ? (mh - VH) / 2 : clamp(cy, -40, mh - VH + 40);
  camX = cx; camY = cy;
  const x0 = Math.max(0, Math.floor(cx / TS)), y0 = Math.max(0, Math.floor(cy / TS));
  const x1 = Math.min(m.w - 1, Math.ceil((cx + VW) / TS)), y1 = Math.min(m.h - 1, Math.ceil((cy + VH) / TS));
  const sx = (x) => x * TS - camX, sy = (y) => y * TS - camY;

  // ground
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) drawTile(m, x, y, sx(x), sy(y), tileGray(S.map, x, y), t);
  // floor objects, wall objects
  m.objs.forEach(o => { if (o.layer === 'floor' && objVisible(o)) drawObj(o, t); });
  m.objs.forEach(o => { if (o.layer === 'wall' && objVisible(o)) drawObj(o, t); });
  // sorted sprites
  const list = [];
  m.objs.forEach(o => { if (o.layer === 'normal' && objVisible(o) && o.draw !== 'none') list.push({ y: o.ty + o.th, f: () => drawObj(o, t) }); });
  // trees, bushes and hedges as painted sprites so the hero can walk "behind" them
  const isHedge = (x, y) => { const c = m.rows[y] && m.rows[y][x]; return c === 'h' || (c === 'x' && !hollowOpen()); };
  for (let y = y0; y <= y1 + 3 && y < m.h; y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(m.w - 1, x1 + 1); x++) {
    const c = m.rows[y][x];
    if (c === 'P') {
      list.push({ y: y + 0.95, f: () => drawSprite('pine', (hash(x, y) * 3) | 0, tileGray(S.map, x, y), sx(x) + TS / 2, sy(y) + TS * 0.95, Math.sin(t * 0.8 + x * 0.7 + y) * 0.02) });
    } else if (c === 'K') {
      list.push({ y: y + 0.95, f: () => drawSprite('dead', (hash(x, y) * 3) | 0, tileGray(S.map, x, y), sx(x) + TS / 2, sy(y) + TS * 0.95, Math.sin(t * 0.6 + x) * 0.01) });
    } else if (c === 't' && !S.cut[S.map + ':' + x + ',' + y]) {
      list.push({ y: y + 0.9, f: () => drawSprite('bramble', (hash(x, y) * 3) | 0, tileGray(S.map, x, y), sx(x) + TS / 2, sy(y) + TS * 0.98) });
    } else if (c === 'T' || c === 'B') {
      const sway = Math.sin(t * 0.8 + x * 0.7 + y) * 0.025;
      list.push({ y: y + 0.95, f: () => drawSprite(treeKind(c, x, y, m), (hash(x, y + 5) * 3) | 0, tileGray(S.map, x, y), sx(x) + TS / 2, sy(y) + TS * 0.95, sway) });
    } else if (c === 'b') {
      list.push({ y: y + 0.9, f: () => drawSprite(bushKind(x, y), (hash(x + 3, y) * 3) | 0, tileGray(S.map, x, y), sx(x) + TS / 2, sy(y) + TS * 0.95) });
    } else if (isHedge(x, y)) {
      const v = (isHedge(x - 1, y) ? 1 : 0) | (isHedge(x + 1, y) ? 2 : 0);
      list.push({ y: y + 0.9, f: () => drawSprite('hedge', v, tileGray(S.map, x, y), sx(x), sy(y) + TS * 0.98) });
    }
  }
  creatures.forEach(c => { if (!c.gone) list.push({ y: c.y + 0.2, f: () => drawCreature(c, t) }); });
  list.push({ y: S.py + 0.3, f: () => drawHero(t) });
  m.objs.forEach(o => { if (o.secret && !S.revealed[o.id] && (!o.vis || o.vis())) { const k = Math.sin(t * 1.3 + o.tx * 1.7 + o.ty); if (k > 0.93) list.push({ y: o.ty + 1, f: () => star(sx(o.tx) + TS * 0.5, sy(o.ty) + TS * 0.4, TS * 0.06 * (k - 0.9) * 12, 'rgba(255,255,235,0.85)') }); } });
  Object.keys(S.boulders || {}).forEach(id => { const b = S.boulders[id], car = carrying && carrying.kind === 'boulder' && carrying.id === id;
    if (car || b.map === S.map) { const bx = car ? carrying.bx : b.x, by = car ? carrying.by : b.y; list.push({ y: by + 2, f: () => drawBoulder(bx, by, car, t) }); } });
  if (S.wagon && S.wagon.map === S.map) { const w = S.wagon; list.push({ y: w.y + 0.3, f: () => {
    const wx = w.x * TS - camX - TS * 0.75, wy = w.y * TS - camY - TS * 0.75;
    if (w.pulling) { ctx.strokeStyle = '#6a4a32'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(wx + TS * 1.4, wy + TS * 0.55); ctx.lineTo(S.px * TS - camX, S.py * TS - camY - TS * 0.1); ctx.stroke(); }
    DRAW.wagon({ fixed: true, ore: w.ore }, wx, wy, TS * 1.5, TS, 0, t); } }); }
  if (OUTDOOR.includes(S.map) && S.fairyOut && fairyRT) list.push({ y: fairyRT.y + 1, f: () => DRAW.fairy(null, fairyRT.x * TS - camX - TS / 2, fairyRT.y * TS - camY - TS * 0.4, TS, TS, 0, t) });
  list.sort((a, b) => a.y - b.y).forEach(i => i.f());

  // particles
  particles.forEach(p => {
    ctx.globalAlpha = clamp(p.life / 0.6, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), p.r * TS, 0, 7); ctx.fill();
  });
  ctx.globalAlpha = 1;

  // darkness
  drawDarkness(m, x0, y0, x1, y1, sx, sy, t);

  // tells: secret shimmer, hexed eyes in the dark
  m.objs.forEach(o => {
    if (!o.secret || S.revealed[o.id] || (o.vis && !o.vis())) return;
    const ph = (t * 1.3 + hash(o.tx, o.ty) * 6) % 3;
    if (ph < 1.4) {
      const a = Math.sin(ph / 1.4 * Math.PI);
      for (let k = 0; k < 3; k++) {
        const px = sx(o.tx + 0.5 + Math.sin(t * 2 + k * 2.1) * 0.25), py = sy(o.ty + 0.5 + Math.cos(t * 1.7 + k * 2.1) * 0.2);
        star(px, py, TS * 0.09 * a, `rgba(220,240,255,${0.85 * a})`);
      }
    }
  });
  creatures.forEach(c => {
    if (c.mode !== 'hexed') return;
    const z = zoneAt(S.map, Math.floor(c.x), Math.floor(c.y));
    if (!zoneDark(z)) return;
    ctx.fillStyle = `rgba(200,150,255,${0.5 + 0.3 * Math.sin(t * 3)})`;
    ctx.beginPath(); ctx.arc(sx(c.x) - TS * 0.1, sy(c.y) - TS * 0.08, TS * 0.04, 0, 7); ctx.arc(sx(c.x) + TS * 0.1, sy(c.y) - TS * 0.08, TS * 0.04, 0, 7); ctx.fill();
  });

  drawActs(t);

  // seeker sweep
  if (seeker) {
    const k = clamp(seeker.t / 2.0, 0, 1);
    const px = sx(S.px), py = sy(S.py);
    ctx.strokeStyle = `rgba(170,220,255,${0.6 * (1 - k * 0.5)})`; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(px, py, 3.6 * TS * k, 0, 7); ctx.stroke();
    const a = seeker.t * 3.2;
    const g = ctx.createRadialGradient(px, py, 0, px, py, 3.6 * TS);
    g.addColorStop(0, 'rgba(190,230,255,0.35)'); g.addColorStop(1, 'rgba(190,230,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(px, py); ctx.arc(px, py, 3.6 * TS, a, a + 0.7); ctx.closePath(); ctx.fill();
  }

  // joystick
  if (joy && !paused) {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(joy.ox, joy.oy, 45, 0, 7); ctx.stroke();
    const dx = joy.x - joy.ox, dy = joy.y - joy.oy, d = Math.hypot(dx, dy), k = d > 45 ? 45 / d : 1;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath(); ctx.arc(joy.ox + dx * k, joy.oy + dy * k, 18, 0, 7); ctx.fill();
  }
  if (fade > 0) { ctx.fillStyle = `rgba(20,16,28,${fade})`; ctx.fillRect(0, 0, VW, VH); }
}

function drawDarkness(m, x0, y0, x1, y1, sx, sy, t) {
  const sources = [{ x: S.px, y: S.py, r: lightT > 0 ? 4.4 : 1.5 }];
  if (S.map === 'out') ['lantern1', 'lantern2', 'lantern3'].forEach(id => {
    if (!S.lanterns[id]) return;
    const o = m.objs.find(o => o.id === id); sources.push({ x: o.tx + 0.5, y: o.ty + 0.5, r: 3.2 + Math.sin(t * 5 + o.tx) * 0.1 });
  });
  const half = TS / 2;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!zoneDark(zoneAt(S.map, x, y))) continue;
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
      const cxp = x + qx * 0.5 + 0.25, cyp = y + qy * 0.5 + 0.25;
      let lit = 0;
      for (const s of sources) { const d = Math.hypot(cxp - s.x, cyp - s.y); lit = Math.max(lit, clamp((s.r - d) / (s.r * 0.55), 0, 1)); }
      const a = 0.93 * (1 - lit);
      if (a <= 0.01) continue;
      ctx.fillStyle = `rgba(12,10,22,${a})`;
      ctx.fillRect(Math.floor(sx(x) + qx * half), Math.floor(sy(y) + qy * half), Math.ceil(half) + 1, Math.ceil(half) + 1);
    }
  }
}

// ---------------------------------------------------------------- color
const _rgb = {};
function rgbOf(hex) {
  if (_rgb[hex]) return _rgb[hex];
  const h = hex.replace('#', '');
  return (_rgb[hex] = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]);
}
function C(hex, g, a) {
  const [r, gg, b] = rgbOf(hex);
  const l = 0.3 * r + 0.59 * gg + 0.11 * b;
  const d = 1 - 0.12 * g;
  const R = (r + (l - r) * g) * d, Gg = (gg + (l - gg) * g) * d, B = (b + (l - b) * g) * d;
  return a === undefined ? `rgb(${R | 0},${Gg | 0},${B | 0})` : `rgba(${R | 0},${Gg | 0},${B | 0},${a})`;
}
function hollowOpen() { return !!(S.revealed.hollowgate && G.flag('chainChip')); }
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
function circ(x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); }
function star(x, y, r, col) {
  ctx.fillStyle = col; ctx.beginPath();
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, rad = i % 2 ? r * 0.35 : r; ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad); }
  ctx.closePath(); ctx.fill();
}

// ---------------------------------------------------------------- tiles
function drawGrass(x, y, g, tx, ty) {
  ctx.fillStyle = C('#9bd47f', g); ctx.fillRect(x, y, TS + 1, TS + 1);
  const h = hash(tx, ty);
  ctx.fillStyle = C('#86c56d', g);
  for (let i = 0; i < 3; i++) { const hx = hash(tx + i * 3.1, ty + 7), hy = hash(tx + 5, ty + i * 2.3); ctx.fillRect(x + hx * TS * 0.85, y + hy * TS * 0.85, TS * 0.08, TS * 0.12); }
  if (h > 0.8) { ctx.fillStyle = C('#b3e294', g); circ(x + TS * 0.6, y + TS * 0.4, TS * 0.12); ctx.fill(); }
}
function drawTile(m, tx, ty, x, y, g, t) {
  const c = m.rows[ty][tx];
  switch (c) {
    case '.': {
      ctx.fillStyle = C('#e2bf92', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.fillStyle = C('#cfa679', g); ctx.fillRect(x, y + TS * 0.48, TS + 1, 2);
      if ((tx + ty) % 2) ctx.fillRect(x + TS * 0.5, y, 2, TS * 0.48); else ctx.fillRect(x + TS * 0.25, y + TS * 0.5, 2, TS * 0.5);
      break;
    }
    case '#': case 'D': {
      ctx.fillStyle = C('#a7795a', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.fillStyle = C('#8e6448', g); for (let i = 1; i < 4; i++) ctx.fillRect(x, y + TS * i / 4, TS + 1, 2);
      if (ty === m.h - 1 || ty === 0) { ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x, ty === 0 ? y + TS - 5 : y, TS + 1, 5); }
      break;
    }
    case 'w': {
      ctx.fillStyle = C('#a7795a', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.fillStyle = C('#cfeaff', g); rr(x + TS * 0.15, y + TS * 0.15, TS * 0.7, TS * 0.6, 4); ctx.fill();
      ctx.fillStyle = C('#ffffff', g, 0.5); ctx.fillRect(x + TS * 0.2, y + TS * 0.2, TS * 0.15, TS * 0.5);
      ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + TS * 0.48, y + TS * 0.15, 3, TS * 0.6); ctx.fillRect(x + TS * 0.15, y + TS * 0.43, TS * 0.7, 3);
      ctx.fillRect(x, y + TS - 5, TS + 1, 5);
      break;
    }
    case ',': case 'T': case 'B': case 'H': case 'K': case 't': case 'P': drawGrass(x, y, g, tx, ty); break;
    case 'S': {
      ctx.fillStyle = C('#8f8a96', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.strokeStyle = C('#6f6a78', g); ctx.lineWidth = 1.5;
      for (let r = 0; r < 3; r++) { const yy = y + r * TS / 3; ctx.beginPath(); ctx.moveTo(x, yy); ctx.lineTo(x + TS, yy); ctx.stroke(); const off = (r + tx) % 2 ? TS / 2 : 0; ctx.beginPath(); ctx.moveTo(x + off + TS / 4, yy); ctx.lineTo(x + off + TS / 4, yy + TS / 3); ctx.stroke(); }
      if (m.rows[ty + 1] && m.rows[ty + 1][tx] !== 'S') { ctx.fillStyle = C('#6f6a78', g); ctx.fillRect(x, y + TS - 5, TS + 1, 5); }
      break;
    }
    case 'Y': {
      ctx.fillStyle = C('#e2c27a', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.fillStyle = C('#cfa95e', g); for (let i = 0; i < 4; i++) { circ(x + TS * hash(tx + i, ty * 3), y + TS * hash(ty + i, tx * 7), 1.5); ctx.fill(); }
      if (hash(tx, ty) > 0.7) { ctx.strokeStyle = C('#d4b06a', g); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x + TS * 0.5, y + TS * 0.9, TS * 0.35, 3.6, 5.8); ctx.stroke(); }
      break;
    }
    case 'm': {
      ctx.fillStyle = C('#7d6e4a', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      const h = hash(tx, ty); ctx.fillStyle = C('#6a5c3c', g);
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.ellipse(x + TS * hash(tx + i, ty), y + TS * hash(ty, tx + i), TS * 0.16, TS * 0.07, 0, 0, 7); ctx.fill(); }
      if (h > 0.6) { ctx.fillStyle = C('#8fa35a', g); ctx.beginPath(); ctx.ellipse(x + TS * 0.7, y + TS * 0.3, TS * 0.12, TS * 0.05, 0, 0, 7); ctx.fill(); }
      break;
    }
    case 'W': {
      ctx.fillStyle = C('#4f6b52', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.strokeStyle = C('#6f8f6a', g); ctx.lineWidth = 2;
      const off = Math.sin(t * 0.8 + tx * 0.7 + ty) * TS * 0.06;
      ctx.beginPath(); ctx.moveTo(x + TS * 0.15, y + TS * 0.4 + off); ctx.quadraticCurveTo(x + TS * 0.4, y + TS * 0.32 + off, x + TS * 0.6, y + TS * 0.4 + off); ctx.stroke();
      if (hash(tx * 3, ty) > 0.7) { ctx.fillStyle = C('#7aa860', g); ctx.beginPath(); ctx.arc(x + TS * 0.65, y + TS * 0.7, TS * 0.14, 0.4, 6); ctx.lineTo(x + TS * 0.65, y + TS * 0.7); ctx.fill(); }
      if (hash(tx, ty * 5) > 0.85) { const k = (t * 0.6 + hash(tx, ty)) % 1; ctx.fillStyle = `rgba(200,220,190,${0.6 * (1 - k)})`; circ(x + TS * 0.3, y + TS * (0.8 - k * 0.3), 2 + k * 2); ctx.fill(); }
      break;
    }
    case 'q': {
      ctx.fillStyle = C('#7d6e4a', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.lineWidth = 2.5; ctx.lineCap = 'round';
      for (let i = 0; i < 7; i++) { const bx = x + TS * (0.12 + i * 0.12), sw = Math.sin(t * 1.2 + i + tx) * TS * 0.04;
        ctx.strokeStyle = C(i % 2 ? '#6f8f3a' : '#8aa648', g); ctx.beginPath(); ctx.moveTo(bx, y + TS); ctx.quadraticCurveTo(bx + sw, y + TS * 0.5, bx + sw * 2, y + TS * (0.05 + hash(i, tx) * 0.2)); ctx.stroke();
        if (i % 3 === 1) { ctx.fillStyle = C('#6b4a2a', g); rr(bx + sw * 2 - 2.5, y + TS * 0.12, 5, TS * 0.22, 2.5); ctx.fill(); } }
      ctx.lineCap = 'butt';
      break;
    }
    case '_': {
      ctx.fillStyle = C((tx + ty) % 2 ? '#d8d2c6' : '#c8c0b2', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.strokeStyle = C('#b0a898', g); ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, TS, TS);
      break;
    }
    case 'r': {
      ctx.fillStyle = C('#a8344a', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.fillStyle = C('#e7c36a', g);
      const l = m.rows[ty][tx - 1] !== 'r', rt = m.rows[ty][tx + 1] !== 'r';
      if (l) ctx.fillRect(x + 2, y, 3, TS + 1); if (rt) ctx.fillRect(x + TS - 5, y, 3, TS + 1);
      break;
    }
    case 'L': {
      ctx.fillStyle = C('#86c8ea', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.strokeStyle = C('#b8e2f7', g); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + TS * 0.15, y + TS * 0.3); ctx.quadraticCurveTo(x + TS * 0.35, y + TS * 0.2, x + TS * 0.55, y + TS * 0.3); ctx.stroke();
      if (G.flag('frogsSang')) {
        ctx.fillStyle = C('#5aa65a', g); ctx.beginPath(); ctx.arc(x + TS / 2, y + TS / 2, TS * 0.42, 0.3, Math.PI * 2 - 0.1); ctx.lineTo(x + TS / 2, y + TS / 2); ctx.fill();
        ctx.fillStyle = C('#7cc677', g); ctx.beginPath(); ctx.arc(x + TS * 0.45, y + TS * 0.45, TS * 0.22, 0, 7); ctx.fill();
        if ((tx + ty) % 2) { ctx.fillStyle = C('#f7c8e0', g); circ(x + TS * 0.7, y + TS * 0.3, TS * 0.08); ctx.fill(); }
      }
      break;
    }
    case 'n': {
      ctx.fillStyle = C('#86c8ea', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      const vert = (m.rows[ty - 1] && 'n='.includes(m.rows[ty - 1][tx])) || (m.rows[ty + 1] && 'n='.includes(m.rows[ty + 1][tx]));
      ctx.fillStyle = C('#a7794f', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.strokeStyle = C('#7a5432', g); ctx.lineWidth = 2;
      for (let i = 1; i < 5; i++) { ctx.beginPath(); if (vert) { ctx.moveTo(x, y + i * TS / 5); ctx.lineTo(x + TS, y + i * TS / 5); } else { ctx.moveTo(x + i * TS / 5, y); ctx.lineTo(x + i * TS / 5, y + TS); } ctx.stroke(); }
      ctx.fillStyle = C('#5f412d', g);
      if (vert) { ctx.fillRect(x, y, 3, TS + 1); ctx.fillRect(x + TS - 3, y, 3, TS + 1); } else { ctx.fillRect(x, y, TS + 1, 3); ctx.fillRect(x, y + TS - 3, TS + 1, 3); }
      break;
    }
    case ':': {
      drawGrass(x, y, g, tx, ty);
      const cols = ['#f7a8c8', '#ffe37a', '#c9b3ff', '#ffffff'];
      for (let i = 0; i < 3; i++) {
        const fx = x + (0.2 + hash(tx * 3 + i, ty) * 0.6) * TS, fy = y + (0.2 + hash(tx, ty * 3 + i) * 0.6) * TS;
        ctx.fillStyle = C(cols[(tx + ty + i) % 4], g); circ(fx, fy, TS * 0.07); ctx.fill();
        ctx.fillStyle = C('#ffd34d', g); circ(fx, fy, TS * 0.025); ctx.fill();
      }
      break;
    }
    case '=': {
      ctx.fillStyle = C('#e8d3a6', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.fillStyle = C('#d6bf8e', g);
      for (let i = 0; i < 3; i++) { circ(x + hash(tx + i, ty * 2) * TS, y + hash(tx * 2, ty + i) * TS, TS * 0.05); ctx.fill(); }
      break;
    }
    case '~': case 'o': {
      ctx.fillStyle = C('#86c8ea', g); ctx.fillRect(x, y, TS + 1, TS + 1);
      ctx.strokeStyle = C('#b8e2f7', g); ctx.lineWidth = 2;
      const off = Math.sin(t * 1.5 + tx * 0.8) * TS * 0.08;
      ctx.beginPath(); ctx.moveTo(x + TS * 0.1 + off, y + TS * 0.35); ctx.quadraticCurveTo(x + TS * 0.3 + off, y + TS * 0.25, x + TS * 0.5 + off, y + TS * 0.35); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x + TS * 0.45 - off, y + TS * 0.72); ctx.quadraticCurveTo(x + TS * 0.65 - off, y + TS * 0.62, x + TS * 0.85 - off, y + TS * 0.72); ctx.stroke();
      if (c === 'o') { ctx.fillStyle = C('#cfc8bd', g); rr(x + TS * 0.14, y + TS * 0.18, TS * 0.72, TS * 0.64, TS * 0.3); ctx.fill(); ctx.fillStyle = C('#e2ddd4', g); rr(x + TS * 0.22, y + TS * 0.22, TS * 0.45, TS * 0.3, TS * 0.15); ctx.fill(); }
      break;
    }
    case 'b': drawGrass(x, y, g, tx, ty); break;
    case 'R': {
      drawGrass(x, y, g, tx, ty);
      const rg = ctx.createRadialGradient(x + TS * 0.38, y + TS * 0.38, TS * 0.05, x + TS * 0.5, y + TS * 0.6, TS * 0.5);
      rg.addColorStop(0, C('#d6d1c8', g)); rg.addColorStop(0.6, C('#a9a39b', g)); rg.addColorStop(1, C('#77716a', g));
      ctx.fillStyle = 'rgba(30,40,20,0.25)'; ctx.beginPath(); ctx.ellipse(x + TS * 0.52, y + TS * 0.86, TS * 0.42, TS * 0.1, 0, 0, 7); ctx.fill();
      ctx.fillStyle = rg; rr(x + TS * 0.1, y + TS * 0.22, TS * 0.8, TS * 0.66, TS * 0.28); ctx.fill();
      ctx.strokeStyle = C('#8a847b', g, 0.6); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x + TS * 0.3, y + TS * 0.5); ctx.lineTo(x + TS * 0.45, y + TS * 0.62); ctx.lineTo(x + TS * 0.6, y + TS * 0.55); ctx.stroke();
      ctx.fillStyle = C('#7fae5a', g, 0.8); ctx.beginPath(); ctx.ellipse(x + TS * 0.7, y + TS * 0.32, TS * 0.1, TS * 0.05, 0.4, 0, 7); ctx.fill();
      break;
    }
    case 'h': case 'x': {
      drawGrass(x, y, g, tx, ty);
      if (c === 'x' && hollowOpen()) { ctx.fillStyle = C('#e8d3a6', g, 0.6); ctx.fillRect(x + TS * 0.2, y, TS * 0.6, TS); }
      break;
    }
    case 'O': {
      drawGrass(x, y, g, tx, ty);
      ctx.fillStyle = 'rgba(30,40,20,0.3)'; ctx.beginPath(); ctx.ellipse(x + TS * 0.5, y + TS * 0.9, TS * 0.36, TS * 0.1, 0, 0, 7); ctx.fill();
      const sg = ctx.createLinearGradient(x + TS * 0.22, 0, x + TS * 0.78, 0);
      sg.addColorStop(0, C('#c4c1cc', g)); sg.addColorStop(0.45, C('#a29fae', g)); sg.addColorStop(1, C('#6f6c7a', g));
      ctx.fillStyle = sg; rr(x + TS * 0.22, y - TS * 0.4, TS * 0.56, TS * 1.25, TS * 0.18); ctx.fill();
      ctx.fillStyle = C('#7fae5a', g, 0.7); ctx.beginPath(); ctx.ellipse(x + TS * 0.35, y + TS * 0.75, TS * 0.12, TS * 0.06, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = G.flag('groveLit') || S.zones.stones === 0 ? 'rgba(126,200,230,0.9)' : C('#7ec8e6', g, 0.5); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x + TS * 0.5, y + TS * 0.12, TS * 0.1, 0, 7); ctx.moveTo(x + TS * 0.5, y + TS * 0.22); ctx.lineTo(x + TS * 0.5, y + TS * 0.4); ctx.stroke();
      break;
    }
    default: drawGrass(x, y, g, tx, ty);
  }
}
function drawTree(c, x, y, g, tx, ty, t) {
  const sway = Math.sin(t * 0.8 + tx * 0.7 + ty) * TS * 0.02;
  ctx.fillStyle = 'rgba(30,40,30,0.18)'; ctx.beginPath(); ctx.ellipse(x + TS * 0.5, y + TS * 0.85, TS * 0.45, TS * 0.15, 0, 0, 7); ctx.fill();
  if (c === 'B') {
    ctx.fillStyle = C('#f2efe8', g); ctx.fillRect(x + TS * 0.42, y + TS * 0.1, TS * 0.16, TS * 0.8);
    ctx.fillStyle = C('#4a4a4a', g); ctx.fillRect(x + TS * 0.42, y + TS * 0.4, TS * 0.08, 2); ctx.fillRect(x + TS * 0.5, y + TS * 0.62, TS * 0.08, 2);
    ctx.fillStyle = C('#8fcc72', g); circ(x + TS * 0.5 + sway, y - TS * 0.05, TS * 0.42); ctx.fill();
    ctx.fillStyle = C('#ade08e', g); circ(x + TS * 0.38 + sway, y - TS * 0.15, TS * 0.18); ctx.fill();
  } else {
    ctx.fillStyle = C('#8a5a3c', g); ctx.fillRect(x + TS * 0.4, y + TS * 0.3, TS * 0.2, TS * 0.6);
    ctx.fillStyle = C('#4f9a57', g); circ(x + TS * 0.5 + sway, y - TS * 0.02, TS * 0.55); ctx.fill();
    ctx.fillStyle = C('#62b064', g); circ(x + TS * 0.35 + sway, y - TS * 0.15, TS * 0.28); ctx.fill();
    ctx.fillStyle = C('#7cc677', g); circ(x + TS * 0.3 + sway, y - TS * 0.22, TS * 0.12); ctx.fill();
  }
}

// ---------------------------------------------------------------- objects
function drawObj(o, t) {
  const x = o.tx * TS - camX, y = o.ty * TS - camY, w = o.tw * TS, h = o.th * TS;
  const g = tileGray(S.map, o.tx, o.ty + o.th - 1);
  const f = DRAW[o.draw];
  if (f) f(o, x, y, w, h, g, t);
}
const DRAW = {
  bed(o, x, y, w, h, g) {
    ctx.fillStyle = C('#8a5a3c', g); rr(x + 4, y + 4, w - 8, h - 6, 6); ctx.fill();
    ctx.fillStyle = C('#f4f1ea', g); rr(x + 8, y + 8, w - 16, h * 0.28, 6); ctx.fill();
    ctx.fillStyle = C('#e88fa7', g); rr(x + 8, y + h * 0.4, w - 16, h * 0.52, 6); ctx.fill();
    ctx.fillStyle = C('#f6c3d1', g); for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) { rr(x + 14 + i * (w - 28) / 3, y + h * 0.46 + j * h * 0.22, (w - 28) / 3 - 4, h * 0.18, 3); ctx.fill(); }
  },
  nightstand(o, x, y, w, h, g) {
    ctx.fillStyle = C('#9b6b49', g); rr(x + 6, y + 8, w - 12, h - 12, 4); ctx.fill();
    ctx.fillStyle = C('#7f5539', g); ctx.fillRect(x + 10, y + h * 0.5, w - 20, 3);
    ctx.fillStyle = C('#e7c36a', g); circ(x + w / 2, y + h * 0.65, 3); ctx.fill();
  },
  shelf(o, x, y, w, h, g, t) {
    ctx.fillStyle = C('#8e6448', g); ctx.fillRect(x + 2, y + 2, w - 4, h * 0.3);
    ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + 2, y + h * 0.3, w - 4, 5);
    ctx.fillStyle = C('#b0d0c8', g); rr(x + w * 0.1, y - h * 0.15, w * 0.12, h * 0.42, 3); ctx.fill();
    ctx.fillStyle = C('#d9a0b6', g); rr(x + w * 0.75, y - h * 0.1, w * 0.13, h * 0.36, 3); ctx.fill();
    if (!G.flag('fairyFree')) {
      ctx.fillStyle = 'rgba(220,235,245,0.55)'; rr(x + w * 0.38, y - h * 0.45, w * 0.24, h * 0.72, 8); ctx.fill();
      ctx.fillStyle = C('#9b6b49', g); ctx.fillRect(x + w * 0.37, y - h * 0.5, w * 0.26, 5);
      const a = 0.25 + 0.15 * Math.sin(t * 2);
      ctx.fillStyle = `rgba(255,240,170,${a})`; circ(x + w * 0.5, y - h * 0.1, TS * 0.12); ctx.fill();
    }
  },
  painting(o, x, y, w, h, g) {
    ctx.fillStyle = C('#c99a3e', g); ctx.fillRect(x + w * 0.12, y + h * 0.12, w * 0.76, h * 0.66);
    ctx.fillStyle = C('#bfe3ff', g); ctx.fillRect(x + w * 0.18, y + h * 0.18, w * 0.64, h * 0.3);
    ctx.fillStyle = C('#8fcf7a', g); ctx.fillRect(x + w * 0.18, y + h * 0.46, w * 0.64, h * 0.26);
    ctx.fillStyle = C('#ffd34d', g); circ(x + w * 0.7, y + h * 0.3, w * 0.07); ctx.fill();
    ctx.fillStyle = C('#e6b422', 0); circ(x + w * 0.25, y + h * 0.66, w * 0.035); ctx.fill();
  },
  sill(o, x, y, w, h, g) {
    ctx.fillStyle = C('#9b6b49', g); rr(x + 4, y + 2, w - 8, h * 0.55, 4); ctx.fill();
    if (!G.flag('dewTaken')) { ctx.fillStyle = C('#c0c4cc', g); rr(x + w * 0.4, y + h * 0.05, w * 0.2, h * 0.25, 3); ctx.fill(); ctx.fillStyle = C('#9fd6ff', g); circ(x + w * 0.5, y + h * 0.06, w * 0.07); ctx.fill(); }
    ctx.fillStyle = C('#e88fa7', g); circ(x + w * 0.2, y + h * 0.15, w * 0.1); ctx.fill();
  },
  clock(o, x, y, w, h, g) {
    ctx.fillStyle = C('#7a543b', g); rr(x + w * 0.2, y - h * 0.5, w * 0.6, h * 1.4, 6); ctx.fill();
    ctx.fillStyle = C('#f4efe2', g); circ(x + w * 0.5, y - h * 0.15, w * 0.22); ctx.fill();
    ctx.strokeStyle = C('#333333', g); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.5, y - h * 0.15); ctx.lineTo(x + w * 0.5, y - h * 0.3); ctx.moveTo(x + w * 0.5, y - h * 0.15); ctx.lineTo(x + w * 0.6, y - h * 0.1); ctx.stroke();
    ctx.fillStyle = C('#cfe6ff', g, 0.5); rr(x + w * 0.3, y + h * 0.2, w * 0.4, h * 0.55, 3); ctx.fill();
    if (!G.flag('sunTaken')) { ctx.fillStyle = C('#ffd34d', g); circ(x + w * 0.5, y + h * 0.6, w * 0.1); ctx.fill(); }
  },
  hearth(o, x, y, w, h, g, t) {
    ctx.fillStyle = C('#a9a39b', g); rr(x + 2, y + 2, w - 4, h - 4, 6); ctx.fill();
    ctx.fillStyle = C('#3a2e2a', g); rr(x + w * 0.2, y + h * 0.25, w * 0.6, h * 0.55, 8); ctx.fill();
    const f = 0.8 + 0.2 * Math.sin(t * 9);
    ctx.fillStyle = C('#ff9a3c', g * 0.6); ctx.beginPath(); ctx.ellipse(x + w * 0.5, y + h * 0.66, w * 0.18 * f, h * 0.12 * f, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#ffd27a', g * 0.6); ctx.beginPath(); ctx.ellipse(x + w * 0.5, y + h * 0.68, w * 0.09 * f, h * 0.07 * f, 0, 0, 7); ctx.fill();
  },
  table(o, x, y, w, h, g) {
    ctx.fillStyle = C('#9b6b49', g); rr(x + 2, y + 6, w - 4, h - 10, 8); ctx.fill();
    ctx.fillStyle = C('#b5835d', g); rr(x + 6, y + 9, w - 12, h * 0.3, 6); ctx.fill();
  },
  bowl(o, x, y, w, h, g) {
    ctx.fillStyle = C('#9b6b49', g); rr(x - 2, y + 6, w * 0.6, h - 10, 8); ctx.fill();
    ctx.fillStyle = C('#e9e3d6', g); ctx.beginPath(); ctx.ellipse(x + w * 0.45, y + h * 0.45, w * 0.3, h * 0.16, 0, 0, 7); ctx.fill();
    if (!G.flag('berriesTaken')) { ctx.fillStyle = C('#4b3a8c', g); [[0.35, 0.4], [0.5, 0.38], [0.45, 0.47], [0.58, 0.45]].forEach(([a, b]) => { circ(x + w * a, y + h * b, w * 0.06); ctx.fill(); }); }
  },
  fairy(o, x, y, w, h, g, t) {
    const fx = x + w * 0.5 + Math.sin(t * 1.3) * w * 0.15, fy = y + h * 0.4 + Math.sin(t * 2.6) * h * 0.08;
    const gl = ctx.createRadialGradient(fx, fy, 0, fx, fy, TS * 0.45);
    gl.addColorStop(0, 'rgba(255,245,180,0.55)'); gl.addColorStop(1, 'rgba(255,245,180,0)');
    ctx.fillStyle = gl; circ(fx, fy, TS * 0.45); ctx.fill();
    const flap = Math.abs(Math.sin(t * 18));
    ctx.fillStyle = 'rgba(205,238,254,0.85)';
    ctx.beginPath(); ctx.ellipse(fx - TS * 0.09, fy - TS * 0.04, TS * 0.1 * (0.4 + flap * 0.6), TS * 0.06, -0.4, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(fx + TS * 0.09, fy - TS * 0.04, TS * 0.1 * (0.4 + flap * 0.6), TS * 0.06, 0.4, 0, 7); ctx.fill();
    ctx.fillStyle = '#a6e3a1'; rr(fx - TS * 0.04, fy - TS * 0.02, TS * 0.08, TS * 0.12, 3); ctx.fill();
    ctx.fillStyle = '#ffe1c4'; circ(fx, fy - TS * 0.06, TS * 0.045); ctx.fill();
    ctx.fillStyle = '#f2a65a'; circ(fx, fy - TS * 0.09, TS * 0.04); ctx.fill();
  },
  mortar(o, x, y, w, h, g) {
    ctx.fillStyle = C('#9b6b49', g); rr(x + 4, y + h * 0.35, w - 8, h * 0.6, 4); ctx.fill();
    ctx.fillStyle = C('#b9b4ad', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.35, w * 0.3, h * 0.2, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#77736d', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.32, w * 0.2, h * 0.1, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = C('#d8d3cc', g); ctx.lineWidth = TS * 0.09; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x + w * 0.5, y + h * 0.3); ctx.lineTo(x + w * 0.75, y + h * 0.02); ctx.stroke(); ctx.lineCap = 'butt';
  },
  bench(o, x, y, w, h, g) {
    ctx.fillStyle = C('#7f5539', g); ctx.fillRect(x + 6, y + h * 0.5, 6, h * 0.45); ctx.fillRect(x + w - 12, y + h * 0.5, 6, h * 0.45);
    ctx.fillStyle = C('#a9764f', g); rr(x + 2, y + h * 0.15, w - 4, h * 0.45, 4); ctx.fill();
    ctx.fillStyle = C('#c99a6e', g); ctx.fillRect(x + 6, y + h * 0.2, w - 12, 3);
    ctx.fillStyle = C('#8c8c96', g); ctx.fillRect(x + w * 0.6, y + h * 0.25, w * 0.18, 5); ctx.fillStyle = C('#7f5539', g); ctx.fillRect(x + w * 0.52, y + h * 0.24, w * 0.09, 7);
  },
  rug(o, x, y, w, h, g) {
    ctx.fillStyle = C('#c9758c', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w * 0.48, h * 0.45, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = C('#f2d27a', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w * 0.4, h * 0.36, 0, 0, 7); ctx.stroke();
    ctx.fillStyle = C('#e8a2b4', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w * 0.22, h * 0.2, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#8a5a3c', g); circ(x + w * 0.5, y + h * 0.88, TS * 0.06); ctx.fill();
  },
  rugrolled(o, x, y, w, h, g) {
    ctx.fillStyle = C('#c9758c', g); rr(x + w * 0.2, y + 4, w * 0.5, h - 8, w * 0.25); ctx.fill();
    ctx.strokeStyle = C('#f2d27a', g); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.45, y + 6); ctx.lineTo(x + w * 0.45, y + h - 6); ctx.stroke();
  },
  trapdoor(o, x, y, w, h, g) {
    ctx.fillStyle = C('#7a543b', g); rr(x + 2, y + h * 0.15, w - 4, h * 0.7, 4); ctx.fill();
    ctx.fillStyle = C('#5f412d', g); for (let i = 1; i < 4; i++) ctx.fillRect(x + 4, y + h * 0.15 + i * h * 0.17, w - 8, 2);
    ctx.strokeStyle = C('#3a3a3a', g); ctx.lineWidth = 3; circ(x + w / 2, y + h * 0.5, TS * 0.1); ctx.stroke();
  },
  bureau(o, x, y, w, h, g) {
    ctx.fillStyle = C('#8a5a3c', g); rr(x + 2, y - h * 0.3, w - 4, h * 1.2, 6); ctx.fill();
    ctx.fillStyle = C('#a9764f', g); for (let i = 0; i < 3; i++) { rr(x + 7, y - h * 0.22 + i * h * 0.36, w - 14, h * 0.3, 3); ctx.fill(); }
    ctx.fillStyle = C('#e7c36a', g); for (let i = 0; i < 3; i++) { circ(x + w / 2, y - h * 0.07 + i * h * 0.36, 3); ctx.fill(); }
    if (!G.flag('bookFound')) { ctx.fillStyle = C('#c99a3e', g); for (let i = 0; i < 3; i++) { circ(x + w * 0.35 + i * w * 0.15, y - h * 0.28, 4); ctx.fill(); } }
  },
  cupboard(o, x, y, w, h, g) {
    ctx.fillStyle = C('#9b6b49', g); rr(x + 3, y - h * 0.35, w - 6, h * 1.25, 4); ctx.fill();
    ctx.fillStyle = C('#b5835d', g); rr(x + 7, y - h * 0.28, w / 2 - 9, h * 1.1, 3); ctx.fill(); rr(x + w / 2 + 2, y - h * 0.28, w / 2 - 9, h * 1.1, 3); ctx.fill();
    ctx.fillStyle = C('#e7c36a', g); circ(x + w / 2 - 4, y + h * 0.3, 2.5); ctx.fill(); circ(x + w / 2 + 4, y + h * 0.3, 2.5); ctx.fill();
  },
  vase(o, x, y, w, h, g) {
    ctx.fillStyle = C('#6fa3c9', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.62, w * 0.22, h * 0.28, 0, 0, 7); ctx.fill();
    ctx.fillRect(x + w * 0.42, y + h * 0.22, w * 0.16, h * 0.2);
    if (!G.flag('quillsTaken')) { ctx.fillStyle = C('#ffffff', g); ctx.beginPath(); ctx.ellipse(x + w * 0.42, y + h * 0.05, w * 0.06, h * 0.22, -0.3, 0, 7); ctx.fill(); ctx.beginPath(); ctx.ellipse(x + w * 0.6, y + h * 0.02, w * 0.06, h * 0.24, 0.3, 0, 7); ctx.fill(); }
  },
  basket(o, x, y, w, h, g) {
    ctx.fillStyle = C('#c99a5e', g); rr(x + w * 0.15, y + h * 0.4, w * 0.7, h * 0.45, 8); ctx.fill();
    ctx.strokeStyle = C('#a87a42', g); ctx.lineWidth = 2; for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(x + w * 0.15 + i * w * 0.175, y + h * 0.42); ctx.lineTo(x + w * 0.15 + i * w * 0.175, y + h * 0.83); ctx.stroke(); }
    ctx.fillStyle = C('#e88fa7', g); circ(x + w * 0.38, y + h * 0.38, w * 0.1); ctx.fill(); ctx.fillStyle = C('#7fb3e8', g); circ(x + w * 0.6, y + h * 0.36, w * 0.09); ctx.fill();
  },
  door(o, x, y, w, h, g) {
    const open = G.flag('doorOpen');
    ctx.fillStyle = open ? C('#cfe9b8', g) : C('#7a543b', g); rr(x + w * 0.12, y + 2, w * 0.76, h - 2, 6); ctx.fill();
    if (!open) { ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + w * 0.48, y + 4, 2, h - 6); ctx.fillStyle = C('#e7c36a', g); circ(x + w * 0.7, y + h * 0.55, 3); ctx.fill(); }
  },
  stairs(o, x, y, w, h, g) {
    ctx.fillStyle = C('#8e6448', g); for (let i = 0; i < 4; i++) { ctx.fillRect(x + 4, y + i * h / 4 + 2, w - 8, h / 4 - 3); }
    ctx.fillStyle = 'rgba(255,240,200,0.25)'; ctx.fillRect(x + 4, y + 2, w - 8, h / 4 - 3);
  },
  jars(o, x, y, w, h, g) {
    ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + 2, y + h * 0.7, w - 4, 5);
    ['#a8c97a', '#d9a066', '#9fb3d9', '#c9a0d9'].forEach((c, i) => { ctx.fillStyle = C(c, g); rr(x + 6 + i * (w - 12) / 4, y + h * 0.3, (w - 12) / 4 - 4, h * 0.4, 3); ctx.fill(); });
  },
  keyhook(o, x, y, w, h, g) {
    ctx.fillStyle = C('#555555', g); ctx.fillRect(x + w * 0.48, y + h * 0.4, 3, h * 0.2);
    ctx.strokeStyle = C('#8a8a8a', g); ctx.lineWidth = 3; circ(x + w * 0.5, y + h * 0.7, TS * 0.07); ctx.stroke();
    ctx.fillStyle = C('#8a8a8a', g); ctx.fillRect(x + w * 0.48, y + h * 0.75, 3, h * 0.25);
  },
  crate(o, x, y, w, h, g) {
    ctx.fillStyle = C('#b08a5a', g); rr(x + 4, y + 4, w - 8, h - 8, 3); ctx.fill();
    ctx.strokeStyle = C('#8a6a40', g); ctx.lineWidth = 3; ctx.strokeRect(x + 7, y + 7, w - 14, h - 14); ctx.beginPath(); ctx.moveTo(x + 7, y + 7); ctx.lineTo(x + w - 7, y + h - 7); ctx.stroke();
    ctx.fillStyle = C('#e8cf7a', g); ctx.fillRect(x + 8, y + 2, w - 16, 5);
  },
  hutx(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(30,40,30,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h - 4, w * 0.56, h * 0.14, 0, 0, 7); ctx.fill();
    // walls: plaster with timber frame
    const wg = ctx.createLinearGradient(x, 0, x + w, 0); wg.addColorStop(0, C('#e9dcc2', g)); wg.addColorStop(1, C('#c7b190', g));
    ctx.fillStyle = wg; rr(x + w * 0.08, y + h * 0.32, w * 0.84, h * 0.68, 4); ctx.fill();
    ctx.fillStyle = C('#7a543b', g);
    ctx.fillRect(x + w * 0.08, y + h * 0.32, w * 0.84, h * 0.04); ctx.fillRect(x + w * 0.08, y + h * 0.32, w * 0.04, h * 0.68); ctx.fillRect(x + w * 0.88, y + h * 0.32, w * 0.04, h * 0.68);
    ctx.fillRect(x + w * 0.08, y + h * 0.94, w * 0.84, h * 0.06);
    // stone footing
    ctx.fillStyle = C('#9d978e', g); for (let i = 0; i < 7; i++) { rr(x + w * (0.1 + i * 0.115), y + h * 0.9, w * 0.1, h * 0.09, 3); ctx.fill(); }
    // roof with shingle rows
    const rg = ctx.createLinearGradient(0, y - h * 0.3, 0, y + h * 0.45); rg.addColorStop(0, C('#c4718a', g)); rg.addColorStop(1, C('#8a4a5e', g));
    ctx.fillStyle = rg; ctx.beginPath(); ctx.moveTo(x - w * 0.05, y + h * 0.42); ctx.lineTo(x + w * 0.5, y - h * 0.3); ctx.lineTo(x + w * 1.05, y + h * 0.42); ctx.closePath(); ctx.fill();
    ctx.save(); ctx.clip();
    ctx.strokeStyle = C('#7a3f52', g, 0.55); ctx.lineWidth = 1.5;
    for (let r = 0; r < 7; r++) { const yy = y - h * 0.2 + r * h * 0.09; ctx.beginPath(); ctx.moveTo(x - w * 0.05, yy); ctx.lineTo(x + w * 1.05, yy); ctx.stroke();
      for (let i = 0; i < 14; i++) { const xx = x + i * w * 0.08 + (r % 2) * w * 0.04; ctx.beginPath(); ctx.moveTo(xx, yy); ctx.lineTo(xx, yy + h * 0.09); ctx.stroke(); } }
    ctx.restore();
    ctx.fillStyle = C('#e8a0b4', g, 0.5); ctx.beginPath(); ctx.moveTo(x + w * 0.5, y - h * 0.3); ctx.lineTo(x + w * 0.12, y + h * 0.36); ctx.lineTo(x + w * 0.2, y + h * 0.36); ctx.closePath(); ctx.fill();
    // chimney
    ctx.fillStyle = C('#9d978e', g); ctx.fillRect(x + w * 0.7, y - h * 0.12, w * 0.11, h * 0.3); ctx.fillStyle = C('#77716a', g); ctx.fillRect(x + w * 0.68, y - h * 0.15, w * 0.15, h * 0.05);
    // door
    const open = G.flag('doorOpen');
    ctx.fillStyle = C('#5f412d', g); rr(x + w * 0.34, y + h * 0.58, w * 0.24, h * 0.37, 10); ctx.fill();
    ctx.fillStyle = C(open ? '#2a201c' : '#8a5e3c', g); rr(x + w * 0.36, y + h * 0.61, w * 0.2, h * 0.34, 8); ctx.fill();
    if (!open) { ctx.fillStyle = C('#e7c36a', g); circ(x + w * 0.52, y + h * 0.8, w * 0.015); ctx.fill(); }
    // windows with flower boxes
    [[0.66, 0.5], [0.14, 0.5]].forEach(([a, b]) => {
      ctx.fillStyle = C('#5f412d', g); rr(x + w * a - 2, y + h * b - 2, w * 0.18 + 4, h * 0.22 + 4, 3); ctx.fill();
      ctx.fillStyle = C('#cfeaff', g); rr(x + w * a, y + h * b, w * 0.18, h * 0.22, 2); ctx.fill();
      ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + w * (a + 0.085), y + h * b, 2, h * 0.22); ctx.fillRect(x + w * a, y + h * (b + 0.1), w * 0.18, 2);
      ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + w * a - 3, y + h * (b + 0.22), w * 0.18 + 6, h * 0.06);
      ['#f7a8c8', '#fff3b0', '#e85a7a'].forEach((c, i) => { ctx.fillStyle = C(c, g); circ(x + w * (a + 0.03 + i * 0.06), y + h * (b + 0.21), w * 0.02); ctx.fill(); });
    });
  },
  lantern(o, x, y, w, h, g, t) {
    const lit = S.lanterns[o.id];
    ctx.fillStyle = C('#4a4a52', lit ? 0 : g); ctx.fillRect(x + w * 0.46, y - h * 0.3, w * 0.08, h * 1.15);
    ctx.fillStyle = C('#5c5c66', lit ? 0 : g); rr(x + w * 0.3, y - h * 0.55, w * 0.4, h * 0.38, 4); ctx.fill();
    if (lit) { const gl = ctx.createRadialGradient(x + w / 2, y - h * 0.36, 0, x + w / 2, y - h * 0.36, TS * 0.6); gl.addColorStop(0, 'rgba(255,215,120,0.9)'); gl.addColorStop(1, 'rgba(255,215,120,0)'); ctx.fillStyle = gl; circ(x + w / 2, y - h * 0.36, TS * 0.6); ctx.fill(); }
    ctx.fillStyle = lit ? '#ffe39a' : C('#8a8a96', g); rr(x + w * 0.36, y - h * 0.48, w * 0.28, h * 0.24, 3); ctx.fill();
  },
  berrybush(o, x, y, w, h, g) { drawSprite('berry', 0, g, x + w / 2, y + h * 0.95); },
  shimmerflower(o, x, y, w, h, g, t) {
    ctx.strokeStyle = C('#4f9a57', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w / 2, y + h * 0.9); ctx.lineTo(x + w / 2, y + h * 0.45); ctx.stroke();
    const hue = (t * 60) % 360;
    for (let i = 0; i < 5; i++) { const a = i * 1.256 + t * 0.4; ctx.fillStyle = `hsla(${(hue + i * 40) % 360},80%,80%,${1 - g * 0.6})`; circ(x + w / 2 + Math.cos(a) * w * 0.13, y + h * 0.4 + Math.sin(a) * w * 0.13, w * 0.1); ctx.fill(); }
    ctx.fillStyle = '#fff6c8'; circ(x + w / 2, y + h * 0.4, w * 0.06); ctx.fill();
  },
  pickup(o, x, y, w, h, g, t) {
    const b = Math.sin(t * 3 + o.tx) * TS * 0.05;
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.75, w * 0.2, h * 0.07, 0, 0, 7); ctx.fill();
    ctx.font = `${Math.round(TS * 0.5)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(o.icon, x + w / 2, y + h * 0.5 + b);
    if (Math.sin(t * 2.3 + o.ty) > 0.6) star(x + w * 0.75, y + h * 0.25 + b, TS * 0.07, 'rgba(255,255,230,0.9)');
  },
  rune(o, x, y, w, h, g, t) {
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) * 0.46;
    ctx.fillStyle = C('#b9b4a8', g); ctx.beginPath(); ctx.ellipse(cx, cy, r, r * 0.8, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#cfcabd', g); ctx.beginPath(); ctx.ellipse(cx, cy, r * 0.86, r * 0.68, 0, 0, 7); ctx.fill();
    const glow = G.flag('fairyFree') && !S.fairyOut ? 0.5 + 0.5 * Math.sin(t * 2) : 0;
    ctx.strokeStyle = glow ? `rgba(150,120,230,${0.55 + 0.4 * glow})` : C('#7d776b', g); ctx.lineWidth = Math.max(2, TS * 0.06);
    for (let i = 0; i < 3; i++) { const a = i * 2.094 - 1.57; ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * r * 0.28, cy + Math.sin(a) * r * 0.22, r * 0.36, r * 0.29, 0, 0, 7); ctx.stroke(); }
    ctx.beginPath(); ctx.ellipse(cx, cy, r * 0.72, r * 0.57, 0, 0, 7); ctx.stroke();
  },
  strawpatch(o, x, y, w, h, g) {
    for (let i = 0; i < 4; i++) { const px = x + w * (0.2 + (i % 2) * 0.5) + (i > 1 ? w * 0.1 : 0), py = y + h * (0.35 + (i > 1 ? 0.35 : 0));
      ctx.fillStyle = C('#3f8a47', g); ctx.beginPath(); ctx.ellipse(px, py, w * 0.14, h * 0.08, i, 0, 7); ctx.fill(); ctx.beginPath(); ctx.ellipse(px + w * 0.06, py + h * 0.05, w * 0.12, h * 0.07, -i, 0, 7); ctx.fill();
      ctx.fillStyle = C('#e8434f', g); ctx.beginPath(); ctx.moveTo(px - w * 0.05, py + h * 0.04); ctx.lineTo(px + w * 0.05, py + h * 0.04); ctx.lineTo(px, py + h * 0.15); ctx.closePath(); ctx.fill(); }
  },
  building(o, x, y, w, h, g, t) {
    const b = o.b, lit = o.kindle ? G.flag(o.kindle) : o.mend ? G.flag(o.mend) : o.lit ? G.flag(o.lit) : o.id === 'home1' ? G.flag('home1Open') : o.id === 'home2' ? G.flag('home2Open') : false;
    const gg = lit ? 0 : 1;
    ctx.fillStyle = 'rgba(30,40,30,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h - 4, w * 0.55, h * 0.14, 0, 0, 7); ctx.fill();
    const wg = ctx.createLinearGradient(x, 0, x + w, 0); wg.addColorStop(0, C(b.wall, gg)); wg.addColorStop(1, C('#b8a688', gg));
    ctx.fillStyle = wg; rr(x + w * 0.06, y + h * 0.3, w * 0.88, h * 0.7, 4); ctx.fill();
    if (b.stone) { ctx.strokeStyle = C('#8a847b', gg, 0.6); ctx.lineWidth = 1.5; for (let r = 0; r < 5; r++) for (let i = 0; i < 6; i++) { rr(x + w * (0.08 + i * 0.145 + (r % 2) * 0.07), y + h * (0.34 + r * 0.12), w * 0.13, h * 0.1, 3); ctx.stroke(); } }
    else { ctx.fillStyle = C('#7a543b', gg); ctx.fillRect(x + w * 0.06, y + h * 0.3, w * 0.88, h * 0.035); ctx.fillRect(x + w * 0.06, y + h * 0.3, w * 0.03, h * 0.7); ctx.fillRect(x + w * 0.91, y + h * 0.3, w * 0.03, h * 0.7); }
    const rg = ctx.createLinearGradient(0, y - h * 0.3, 0, y + h * 0.42); rg.addColorStop(0, C(b.roof, gg)); rg.addColorStop(1, C('#3a3040', gg * 0.5 + 0.2));
    ctx.fillStyle = rg; ctx.beginPath(); ctx.moveTo(x - w * 0.04, y + h * 0.38); ctx.lineTo(x + w * 0.12, y - h * 0.22); ctx.lineTo(x + w * 0.88, y - h * 0.22); ctx.lineTo(x + w * 1.04, y + h * 0.38); ctx.closePath(); ctx.fill();
    ctx.save(); ctx.clip(); ctx.strokeStyle = 'rgba(0,0,0,0.18)'; ctx.lineWidth = 1.5;
    for (let r = 0; r < 6; r++) { const yy = y - h * 0.15 + r * h * 0.1; ctx.beginPath(); ctx.moveTo(x - w * 0.05, yy); ctx.lineTo(x + w * 1.05, yy); ctx.stroke(); }
    ctx.restore();
    // chimney (+ smoke when lit)
    ctx.fillStyle = C('#9d978e', gg); ctx.fillRect(x + w * 0.74, y - h * 0.38, w * 0.09, h * 0.3);
    if (lit && (b.oven || b.forge || o.id.startsWith('home'))) for (let i = 0; i < 3; i++) { const k = ((t * 0.4 + i / 3) % 1); ctx.fillStyle = `rgba(235,235,240,${0.45 * (1 - k)})`; circ(x + w * 0.785 + Math.sin(t + i) * 4, y - h * 0.4 - k * h * 0.6, TS * (0.08 + k * 0.12)); ctx.fill(); }
    // windows
    const dark = b.dark && !lit;
    [[0.14, 0.48], [0.68, 0.48]].forEach(([a, c]) => {
      ctx.fillStyle = C('#5f412d', gg); rr(x + w * a - 2, y + h * c - 2, w * 0.18 + 4, h * 0.24 + 4, 3); ctx.fill();
      const glow = lit && (b.oven || b.forge) ? '#ffb05a' : lit ? '#ffe9a8' : '#cfeaff';
      ctx.fillStyle = dark ? '#120e18' : C(glow, gg); rr(x + w * a, y + h * c, w * 0.18, h * 0.24, 2); ctx.fill();
      if (dark) { ctx.fillStyle = 'rgba(160,110,220,0.5)'; circ(x + w * (a + 0.06), y + h * (c + 0.09), 2); ctx.fill(); circ(x + w * (a + 0.12), y + h * (c + 0.09), 2); ctx.fill(); }
      ctx.fillStyle = C('#5f412d', gg); ctx.fillRect(x + w * (a + 0.085), y + h * c, 2, h * 0.24);
    });
    // residents peeking out of the windows
    const movingIn = creatures.some(c => c.mode === 'enter' && !c.gone);
    const peek = movingIn ? null : o.id === 'home2' && G.flag('home2Open') ? '#c98a55' : o.id === 'home1' && G.flag('home1Open') ? '#c9773f' : null;
    if (peek) [[0.14, 0.48], [0.68, 0.48]].forEach(([a, c], i) => {
      const bob = Math.max(0, Math.sin(t * 1.3 + i * 2.1)) * h * 0.05;
      const px = x + w * (a + 0.09), py = y + h * (c + 0.2) - bob;
      ctx.save(); rr(x + w * a, y + h * c, w * 0.18, h * 0.24, 2); ctx.clip();
      ctx.fillStyle = peek; circ(px, py, w * 0.05); ctx.fill();
      circ(px - w * 0.035, py - w * 0.04, w * 0.018); ctx.fill(); circ(px + w * 0.035, py - w * 0.04, w * 0.018); ctx.fill();
      ctx.fillStyle = '#222'; circ(px - w * 0.017, py - w * 0.006, w * 0.007); ctx.fill(); circ(px + w * 0.017, py - w * 0.006, w * 0.007); ctx.fill();
      ctx.fillStyle = '#f3e2c8'; circ(px, py + w * 0.02, w * 0.016); ctx.fill();
      ctx.restore();
    });
    // door
    ctx.fillStyle = C('#5f412d', gg); rr(x + w * 0.4, y + h * 0.6, w * 0.2, h * 0.4, 8); ctx.fill();
    ctx.fillStyle = C(lit ? '#a7794f' : '#8a6a4a', gg); rr(x + w * 0.42, y + h * 0.63, w * 0.16, h * 0.37, 6); ctx.fill();
    if (b.vines && !lit) { ctx.strokeStyle = '#4a6a42'; ctx.lineWidth = 3; for (let i = 0; i < 9; i++) { ctx.beginPath(); const sx0 = x + w * (0.3 + i * 0.05); ctx.moveTo(sx0, y + h); ctx.bezierCurveTo(sx0 + 10, y + h * 0.8, sx0 - 12, y + h * 0.6, sx0 + 4, y + h * 0.35); ctx.stroke(); }
      ctx.fillStyle = '#5c7f52'; for (let i = 0; i < 26; i++) { ctx.beginPath(); ctx.ellipse(x + w * (0.3 + hash(i, 1) * 0.45), y + h * (0.4 + hash(i, 2) * 0.6), 4, 2.5, hash(i, 3) * 3, 0, 7); ctx.fill(); } }
    // sign
    if (b.sign) { ctx.fillStyle = C('#e8d6a8', gg); rr(x + w * 0.62, y + h * 0.3, w * 0.16, h * 0.18, 4); ctx.fill(); ctx.strokeStyle = C('#7a543b', gg); ctx.lineWidth = 2; ctx.stroke();
      ctx.save(); if (!lit) ctx.filter = 'grayscale(1)'; ctx.font = `${Math.round(TS * 0.32)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(b.sign, x + w * 0.7, y + h * 0.4); ctx.restore(); }
    if (o.id === 'leather' && !lit) { ctx.strokeStyle = 'rgba(40,40,40,0.8)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x + w * 0.14, y + h * 0.5); ctx.lineTo(x + w * 0.24, y + h * 0.6); ctx.lineTo(x + w * 0.2, y + h * 0.68); ctx.lineTo(x + w * 0.31, y + h * 0.7); ctx.stroke(); }
    if (b.wheel && !lit) { ctx.strokeStyle = '#2a2a2a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x - w * 0.1, y + h * 0.5); ctx.lineTo(x + w * 0.05, y + h * 0.75); ctx.lineTo(x - w * 0.05, y + h * 0.95); ctx.stroke(); }
    if (b.wheel) { ctx.strokeStyle = C('#6a4a32', gg); ctx.lineWidth = 4; circ(x + w * 0.02, y + h * 0.75, h * 0.3); ctx.stroke(); for (let i = 0; i < 6; i++) { const a = i * 1.047 + (lit ? t : 0); ctx.beginPath(); ctx.moveTo(x + w * 0.02, y + h * 0.75); ctx.lineTo(x + w * 0.02 + Math.cos(a) * h * 0.3, y + h * 0.75 + Math.sin(a) * h * 0.3); ctx.stroke(); } }
    // the hex: drifting purple wisps
    if (!lit) for (let i = 0; i < 4; i++) { const k = (t * 0.25 + i / 4) % 1; ctx.fillStyle = `rgba(150,110,210,${0.35 * Math.sin(k * Math.PI)})`; circ(x + w * (0.15 + i * 0.22) + Math.sin(t + i) * 6, y + h * (0.9 - k * 1.1), TS * 0.16); ctx.fill(); }
  },
  appletree(o, x, y, w, h, g, t) {
    drawSprite('oak', 1, g, x + w / 2, y + h * 0.95, Math.sin(t * 0.8) * 0.02);
    if (G.flag('weedsCut')) { const n = 3; for (let i = 0; i < 6; i++) { ctx.fillStyle = C('#e2403f', g); circ(x + w * (0.1 + hash(i, 7) * 0.8), y - h * (0.6 + hash(i, 8) * 1.1), TS * 0.07); ctx.fill(); } }
    else { ctx.strokeStyle = C('#6a7a42', g); ctx.lineWidth = 2.5; for (let i = 0; i < 10; i++) { const sx0 = x + w * (0.1 + hash(i, 4) * 0.8); ctx.beginPath(); ctx.moveTo(sx0, y + h); ctx.bezierCurveTo(sx0 + 8, y + h * 0.3, sx0 - 10, y - h * 0.4, sx0 + 4, y - h * (0.6 + hash(i, 5) * 0.8)); ctx.stroke(); }
      ctx.fillStyle = C('#7a8a4a', g); for (let i = 0; i < 18; i++) { ctx.beginPath(); ctx.ellipse(x + w * hash(i, 6), y + h * (0.9 - hash(i, 9) * 2), 4, 2.5, i, 0, 7); ctx.fill(); } }
  },
  bookshelf(o, x, y, w, h, g) {
    ctx.fillStyle = C('#6a4a32', g); rr(x + 2, y - h * 0.6, w - 4, h * 1.55, 4); ctx.fill();
    ctx.fillStyle = C('#4e3220', g); for (let r = 0; r < 3; r++) ctx.fillRect(x + 6, y - h * 0.5 + r * h * 0.48, w - 12, h * 0.4);
    const cols = ['#a0566b', '#5b6aa8', '#4f9346', '#c99a3e', '#7a5a9a', '#3a8a8a', '#c4704a'];
    for (let r = 0; r < 3; r++) { let bx = x + 8; let i = 0; while (bx < x + w - 12) { const lx = Math.round(bx - x), bw = 5 + hash(lx, r + o.tx) * 6, bh = h * (0.28 + hash(r, lx) * 0.1); ctx.fillStyle = C(cols[(i + r + o.tx) % cols.length], g); ctx.fillRect(bx, y - h * 0.12 + r * h * 0.48 - bh, bw, bh); bx += bw + 1.5; i++; } }
    if (o.book && BOOKS[o.book] && !S.booksSeen[o.book]) { const k = 0.5 + 0.5 * Math.sin(Date.now() / 300); star(x + w * 0.8, y - h * 0.5, TS * 0.07 * (0.6 + k * 0.4), 'rgba(255,240,180,0.9)'); }
  },
  owldesk(o, x, y, w, h, g, t) {
    // owl on a perch behind the desk
    const ox = x + w / 2, oy = y - h * 0.15 + Math.sin(t * 1.2) * 1.5, s = TS;
    ctx.fillStyle = '#8a6a4a'; ctx.beginPath(); ctx.ellipse(ox, oy, s * 0.26, s * 0.32, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#c9a882'; ctx.beginPath(); ctx.ellipse(ox, oy + s * 0.08, s * 0.16, s * 0.2, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#8a6a4a'; ctx.beginPath(); ctx.moveTo(ox - s * 0.24, oy - s * 0.2); ctx.lineTo(ox - s * 0.18, oy - s * 0.42); ctx.lineTo(ox - s * 0.08, oy - s * 0.26); ctx.fill(); ctx.beginPath(); ctx.moveTo(ox + s * 0.24, oy - s * 0.2); ctx.lineTo(ox + s * 0.18, oy - s * 0.42); ctx.lineTo(ox + s * 0.08, oy - s * 0.26); ctx.fill();
    ctx.fillStyle = '#fff6e0'; circ(ox - s * 0.1, oy - s * 0.14, s * 0.09); ctx.fill(); circ(ox + s * 0.1, oy - s * 0.14, s * 0.09); ctx.fill();
    const blink = (t % 4) < 0.15;
    ctx.fillStyle = '#222'; if (!blink) { circ(ox - s * 0.1, oy - s * 0.14, s * 0.045); ctx.fill(); circ(ox + s * 0.1, oy - s * 0.14, s * 0.045); ctx.fill(); } else { ctx.fillRect(ox - s * 0.17, oy - s * 0.15, s * 0.34, 2); }
    ctx.strokeStyle = '#c99a3e'; ctx.lineWidth = 1.5; circ(ox - s * 0.1, oy - s * 0.14, s * 0.1); ctx.stroke(); circ(ox + s * 0.1, oy - s * 0.14, s * 0.1); ctx.stroke();
    ctx.fillStyle = '#e8a63a'; ctx.beginPath(); ctx.moveTo(ox - s * 0.03, oy - s * 0.06); ctx.lineTo(ox + s * 0.03, oy - s * 0.06); ctx.lineTo(ox, oy + s * 0.02); ctx.fill();
    // desk
    ctx.fillStyle = C('#7a543b', g); rr(x + 2, y + h * 0.15, w - 4, h * 0.8, 6); ctx.fill();
    ctx.fillStyle = C('#9a6c42', g); rr(x + 4, y + h * 0.15, w - 8, h * 0.25, 4); ctx.fill();
    ctx.fillStyle = '#f4efe2'; ctx.fillRect(x + w * 0.62, y + h * 0.05, w * 0.2, h * 0.16); ctx.fillStyle = '#e7c36a'; circ(x + w * 0.18, y + h * 0.12, s * 0.06); ctx.fill();
  },
  ldoor(o, x, y, w, h, g) {
    ctx.fillStyle = C('#cfe9b8', g); rr(x + w * 0.12, y + 2, w * 0.76, h - 2, 6); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.4)'; ctx.fillRect(x + w * 0.2, y + 6, w * 0.6, 3);
  },
  beetree(o, x, y, w, h, g, t) {
    drawSprite('oak', 2, g, x + w / 2, y + h * 0.95, Math.sin(t * 0.8) * 0.02);
    ctx.fillStyle = '#3a2416'; ctx.beginPath(); ctx.ellipse(x + w * 0.52, y + h * 0.15, w * 0.1, h * 0.14, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#e8b84a'; ctx.beginPath(); ctx.ellipse(x + w * 0.52, y + h * 0.2, w * 0.06, h * 0.06, 0, 0, 7); ctx.fill();
    for (let i = 0; i < 4; i++) { const a = t * 3 + i * 1.6; const bx = x + w * 0.52 + Math.cos(a) * w * 0.35, by = y + h * 0.1 + Math.sin(a * 1.3) * h * 0.25; ctx.fillStyle = '#f0c43a'; circ(bx, by, 2.5); ctx.fill(); ctx.fillStyle = '#222'; ctx.fillRect(bx - 1, by - 2.5, 1.5, 5); }
  },
  tent(o, x, y, w, h, g) {
    const mended = o.mend && G.flag(o.mend), v = o.v, stripe = ['#c8574a', '#4a7ac8', '#d8a83a', '#5a9a5a', '#a0566b', '#6a8ac8'][v];
    ctx.fillStyle = 'rgba(30,40,20,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.92, w * 0.5, h * 0.12, 0, 0, 7); ctx.fill();
    if (v === 1 && !mended) {   // collapsed
      ctx.fillStyle = C('#e8dcc0', g); ctx.beginPath(); ctx.moveTo(x + w * 0.05, y + h * 0.9); ctx.quadraticCurveTo(x + w * 0.3, y + h * 0.2, x + w * 0.55, y + h * 0.55); ctx.quadraticCurveTo(x + w * 0.8, y + h * 0.3, x + w * 0.95, y + h * 0.9); ctx.fill();
      ctx.strokeStyle = C(stripe, g); ctx.lineWidth = 6; for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(x + w * (0.2 + i * 0.25), y + h * 0.85); ctx.lineTo(x + w * (0.28 + i * 0.25), y + h * 0.45); ctx.stroke(); }
      ctx.strokeStyle = C('#6a4a32', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w * 0.6, y + h * 0.6); ctx.lineTo(x + w * 0.9, y + h * 0.15); ctx.stroke();
      return;
    }
    const top = v === 2 ? y - h * 1.1 : y - h * 0.6;
    ctx.fillStyle = C('#e8dcc0', g); ctx.beginPath(); ctx.moveTo(x + w / 2, top); ctx.lineTo(x + w * 0.98, y + h * 0.9); ctx.lineTo(x + w * 0.02, y + h * 0.9); ctx.fill();
    ctx.save(); ctx.clip(); ctx.fillStyle = C(stripe, g);
    for (let i = -3; i < 8; i++) { ctx.beginPath(); ctx.moveTo(x + w / 2, top); ctx.lineTo(x + w * (0.02 + i * 0.16), y + h * 0.9); ctx.lineTo(x + w * (0.1 + i * 0.16), y + h * 0.9); ctx.fill(); }
    if (v === 4 && !mended) { ctx.strokeStyle = '#2a2420'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(x + w * 0.42, top + h * 0.3); ctx.lineTo(x + w * 0.5, top + h * 0.55); ctx.lineTo(x + w * 0.44, top + h * 0.8); ctx.stroke(); }
    ctx.restore();
    ctx.fillStyle = '#3a2e28'; ctx.beginPath(); ctx.moveTo(x + w / 2, y + h * 0.15); ctx.lineTo(x + w * 0.62, y + h * 0.9); ctx.lineTo(x + w * 0.38, y + h * 0.9); ctx.fill();
    if (v === 0 && !mended) { ctx.fillStyle = C('#d9cba8', g); ctx.beginPath(); ctx.moveTo(x + w * 0.62, y + h * 0.2); ctx.lineTo(x + w * 0.9, y + h * 0.5); ctx.lineTo(x + w * 0.7, y + h * 0.6); ctx.fill(); }
    if (v === 3) { ctx.strokeStyle = C('#8a6a40', g); ctx.lineWidth = 1.5; for (let i = 0; i < 4; i++) { const yy = y + h * (0.35 + i * 0.13); ctx.beginPath(); ctx.moveTo(x + w * 0.46, yy); ctx.lineTo(x + w * 0.54, yy + h * 0.06); ctx.moveTo(x + w * 0.54, yy); ctx.lineTo(x + w * 0.46, yy + h * 0.06); ctx.stroke(); } }
    ctx.fillStyle = C('#6a4a32', g); ctx.fillRect(x + w / 2 - 2, top - h * 0.3, 4, h * 0.32);
    if (v === 2) { ctx.fillStyle = C('#8f8a96', g); ctx.beginPath(); ctx.moveTo(x + w / 2 + 2, top - h * 0.3); ctx.lineTo(x + w / 2 + w * 0.15, top - h * 0.24); ctx.lineTo(x + w / 2 + 2, top - h * 0.16); ctx.fill(); }
  },
  firering(o, x, y, w, h, g, t) {
    ctx.fillStyle = C('#3a3430', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w * 0.32, h * 0.22, 0, 0, 7); ctx.fill();
    for (let i = 0; i < 9; i++) { const a = i * 0.7; ctx.fillStyle = C(i % 2 ? '#8f8a86' : '#a8a29a', g); circ(x + w / 2 + Math.cos(a) * w * 0.38, y + h / 2 + Math.sin(a) * h * 0.28, w * 0.09); ctx.fill(); }
    if (G.flag('westFire')) {
      const gl = ctx.createRadialGradient(x + w / 2, y + h * 0.4, 0, x + w / 2, y + h * 0.4, TS * 1.6); gl.addColorStop(0, 'rgba(255,190,90,0.35)'); gl.addColorStop(1, 'rgba(255,190,90,0)'); ctx.fillStyle = gl; circ(x + w / 2, y + h * 0.4, TS * 1.6); ctx.fill();
      for (let i = 0; i < 3; i++) { const f = 0.8 + 0.25 * Math.sin(t * 9 + i * 2); ctx.fillStyle = ['#ff7a2a', '#ffa83c', '#ffd77a'][i]; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * (0.42 - i * 0.04), w * (0.2 - i * 0.05) * f, h * (0.42 - i * 0.1) * f, 0, 0, 7); ctx.fill(); }
      for (let i = 0; i < 3; i++) { const k = (t * 0.7 + i / 3) % 1; ctx.fillStyle = `rgba(255,200,120,${1 - k})`; circ(x + w / 2 + Math.sin(t * 2 + i) * 6, y - k * h * 1.2, 1.5); ctx.fill(); }
    }
  },
  banner(o, x, y, w, h, g, t) {
    ctx.fillStyle = C('#6a4a32', g); ctx.fillRect(x + w * 0.45, y - h * 1.6, w * 0.1, h * 2.5);
    const sw = Math.sin(t * 1.3) * 4;
    ctx.fillStyle = C('#6b5a8a', g); ctx.beginPath(); ctx.moveTo(x + w * 0.55, y - h * 1.5); ctx.lineTo(x + w * 1.2 + sw, y - h * 1.45); ctx.lineTo(x + w * 1.1 + sw, y - h * 1.1); ctx.lineTo(x + w * 1.2 + sw, y - h * 0.75); ctx.lineTo(x + w * 0.55, y - h * 0.8); ctx.fill();
    ctx.fillStyle = C('#d8c070', g); ctx.fillRect(x + w * 0.75 + sw / 2, y - h * 1.35, w * 0.12, h * 0.3);
  },
  fox(o, x, y, w, h, g, t) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.75, w * 0.4, h * 0.12, 0, 0, 7); ctx.fill();
    if (G.flag('foxFree')) {   // awake, sitting up by the fire
      const tw = Math.sin(t * 2) * 0.15;
      ctx.fillStyle = '#d07a3a'; ctx.save(); ctx.translate(x + w * 0.3, y + h * 0.62); ctx.rotate(-0.4 + tw); ctx.beginPath(); ctx.ellipse(-w * 0.15, 0, w * 0.22, h * 0.1, 0, 0, 7); ctx.fill(); ctx.fillStyle = '#f2ede4'; ctx.beginPath(); ctx.ellipse(-w * 0.34, 0, w * 0.06, h * 0.06, 0, 0, 7); ctx.fill(); ctx.restore();
      ctx.fillStyle = '#d07a3a'; ctx.beginPath(); ctx.ellipse(x + w * 0.52, y + h * 0.5, w * 0.17, h * 0.26, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#f2ede4'; ctx.beginPath(); ctx.ellipse(x + w * 0.54, y + h * 0.48, w * 0.08, h * 0.16, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#d07a3a'; ctx.beginPath(); ctx.ellipse(x + w * 0.54, y + h * 0.12, w * 0.15, h * 0.12, 0, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x + w * 0.42, y + h * 0.06); ctx.lineTo(x + w * 0.44, y - h * 0.14); ctx.lineTo(x + w * 0.52, y + h * 0.02); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x + w * 0.58, y + h * 0.02); ctx.lineTo(x + w * 0.66, y - h * 0.14); ctx.lineTo(x + w * 0.67, y + h * 0.08); ctx.fill();
      ctx.fillStyle = '#f2ede4'; ctx.beginPath(); ctx.ellipse(x + w * 0.6, y + h * 0.18, w * 0.08, h * 0.05, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#222'; circ(x + w * 0.5, y + h * 0.1, 2); ctx.fill(); circ(x + w * 0.6, y + h * 0.1, 2); ctx.fill(); circ(x + w * 0.68, y + h * 0.18, 2); ctx.fill();
      ctx.fillStyle = '#3a2a22'; ctx.fillRect(x + w * 0.44, y + h * 0.7, 4, h * 0.08); ctx.fillRect(x + w * 0.56, y + h * 0.7, 4, h * 0.08);
      return;
    }
    const br = 1 + Math.sin(t * 1.5) * 0.03;
    ctx.fillStyle = C('#d07a3a', 1); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.55, w * 0.32 * br, h * 0.22 * br, 0, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(x + w * 0.3, y + h * 0.62, w * 0.28, h * 0.12, 0.3, 0, 7); ctx.fill();
    ctx.fillStyle = C('#f2ede4', 1); ctx.beginPath(); ctx.ellipse(x + w * 0.12, y + h * 0.66, w * 0.08, h * 0.07, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#d07a3a', 1); ctx.beginPath(); ctx.ellipse(x + w * 0.66, y + h * 0.48, w * 0.13, h * 0.11, 0, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x + w * 0.62, y + h * 0.4); ctx.lineTo(x + w * 0.64, y + h * 0.26); ctx.lineTo(x + w * 0.7, y + h * 0.38); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x + w * 0.7, y + h * 0.4); ctx.lineTo(x + w * 0.75, y + h * 0.27); ctx.lineTo(x + w * 0.78, y + h * 0.42); ctx.fill();
    ctx.strokeStyle = '#333'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x + w * 0.69, y + h * 0.48, 2.5, 0.2, 2.9); ctx.stroke();
    for (let i = 0; i < 3; i++) { const k = (t * 0.3 + i / 3) % 1; ctx.fillStyle = `rgba(90,90,110,${0.7 * (1 - k)})`; ctx.font = `${Math.round(TS * (0.14 + k * 0.08))}px Georgia`; ctx.textAlign = 'center'; ctx.fillText('z', x + w * (0.8 + k * 0.2), y + h * (0.3 - k * 0.5)); }
  },
  quarrygate(o, x, y, w, h, g) {
    // posts stay put; the gate itself swings on its top hinge (toward the west) when carried
    const a = carrying && carrying.target === o ? carrying.a : G.flag('gateUnlocked') ? 0.04 : 0;
    drawGate(x + w / 2, y, a, g, !G.flag('gateUnlocked'));
    ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + w * 0.38, y - h * 0.12, w * 0.24, h * 0.16); ctx.fillRect(x + w * 0.38, y + h * 0.94, w * 0.24, h * 0.1);
    ctx.fillStyle = C('#e8dcc0', g); rr(x - w * 0.62, y - h * 0.02, w * 0.6, h * 0.12, 3); ctx.fill();
    ctx.fillStyle = '#5a3a2a'; ctx.font = `bold ${Math.round(TS * 0.15)}px Georgia`; ctx.textAlign = 'center'; ctx.fillText('QUARRY', x - w * 0.32, y + h * 0.065);
    if (carrying && carrying.target === o) {   // the rope, from your hands to the gate's free end
      const e = gateEnd(carrying.a), hx = x + (S.px - o.tx) * TS, hy = y + (S.py - 0.3 - o.ty) * TS;
      const ex = x + (e.x - o.tx) * TS, ey = y + (e.y - o.ty) * TS;
      ctx.strokeStyle = '#c9a46a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(hx, hy); ctx.quadraticCurveTo((hx + ex) / 2, (hy + ey) / 2 + 12, ex, ey); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,230,160,0.6)'; ctx.lineWidth = 1; ctx.stroke();
    }
  },
  quarrygateopen(o, x, y, w, h, g) {
    drawGate(x + w - TS / 2, y + TS * 0.05, 1, g, false);
    ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + w - TS * 0.62, y - TS * 0.5, TS * 0.24, TS * 0.6); ctx.fillRect(x + w - TS * 0.62, y + TS * 3.9, TS * 0.24, TS * 0.4);
  },
  claypit(o, x, y, w, h, g) {
    ctx.fillStyle = C('#5e4a36', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w * 0.48, h * 0.44, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#b06a4a', g * 0.6); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.55, w * 0.4, h * 0.34, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = C('#8a4f36', g * 0.6); ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.arc(x + w * (0.25 + hash(i, 2) * 0.5), y + h * (0.35 + hash(2, i) * 0.4), TS * 0.15, 0.3, 2.6); ctx.stroke(); }
    ctx.fillStyle = C('#6a4a32', g); ctx.save(); ctx.translate(x + w * 0.85, y + h * 0.2); ctx.rotate(0.5); ctx.fillRect(-2, -h * 0.4, 4, h * 0.5); ctx.fillStyle = C('#8f8a96', g); ctx.fillRect(-7, h * 0.1, 14, 10); ctx.restore();
  },
  swampstone(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.9, w * 0.3, h * 0.08, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#9a9690', g); rr(x + w * 0.3, y - h * 0.3, w * 0.4, h * 1.15, 6); ctx.fill();
    ctx.fillStyle = C('#6f9a4a', g); ctx.beginPath(); ctx.ellipse(x + w * 0.4, y - h * 0.2, w * 0.14, h * 0.1, 0.4, 0, 7); ctx.fill(); ctx.beginPath(); ctx.ellipse(x + w * 0.6, y + h * 0.5, w * 0.1, h * 0.14, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#4a4440'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.4, y + h * 0.1); ctx.lineTo(x + w * 0.6, y + h * 0.1); ctx.lineTo(x + w * 0.54, y + h * 0.03); ctx.moveTo(x + w * 0.6, y + h * 0.1); ctx.lineTo(x + w * 0.54, y + h * 0.17); ctx.stroke();
  },
  boat(o, x, y, w, h, g) {
    ctx.fillStyle = C('#6a4a32', g); ctx.beginPath(); ctx.moveTo(x + w * 0.02, y + h * 0.3); ctx.lineTo(x + w * 0.98, y + h * 0.25); ctx.lineTo(x + w * 0.85, y + h * 0.8); ctx.lineTo(x + w * 0.12, y + h * 0.82); ctx.fill();
    ctx.fillStyle = C('#8a6448', g); ctx.fillRect(x + w * 0.1, y + h * 0.32, w * 0.78, h * 0.4);
    ctx.fillStyle = C('#4f6b52', g); ctx.beginPath(); ctx.ellipse(x + w * 0.6, y + h * 0.52, w * 0.1, h * 0.14, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#6a4a32', g); ctx.fillRect(x + w * 0.3, y + h * 0.3, w * 0.06, h * 0.45);
  },
  mound(o, x, y, w, h, g) {
    ctx.fillStyle = C('#6a5038', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.6, w * 0.4, h * 0.22, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#4a3828', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.58, w * 0.18, h * 0.1, 0, 0, 7); ctx.fill();
    if (Math.sin(Date.now() / 300) > 0.4) star(x + w * 0.55, y + h * 0.55, TS * 0.07, 'rgba(255,255,230,0.9)');
  },
  signpost4(o, x, y, w, h, g) {
    const ok = G.flag('signpostSolved');
    ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + w * 0.44, y - h * 1.1, w * 0.12, h * 2);
    const arms = ok ? [[0, -1], [1, 0], [0, 1], [-1, 0]] : [[0.7, -0.7], [0.9, 0.4], [-0.6, 0.8], [-1, -0.2]];
    arms.forEach(([dx, dy], i) => { ctx.save(); ctx.translate(x + w / 2, y - h * (0.9 - i * 0.18)); ctx.rotate(Math.atan2(dy, dx) * (ok ? 1 : 1)); ctx.fillStyle = C(['#b5835d', '#a7794f', '#c99a6e', '#9a6c42'][i], g); ctx.beginPath(); ctx.moveTo(0, -4); ctx.lineTo(w * 0.55, -4); ctx.lineTo(w * 0.68, 0); ctx.lineTo(w * 0.55, 4); ctx.lineTo(0, 4); ctx.fill(); ctx.restore(); });
  },
  veil(o, x, y, w, h, g, t) {
    for (let i = 0; i < 6; i++) { const k = (t * 0.3 + i / 6) % 1; ctx.fillStyle = `hsla(${(t * 40 + i * 50) % 360},80%,80%,${0.25 * Math.sin(k * Math.PI)})`; ctx.beginPath(); ctx.ellipse(x + w * 0.5 + Math.sin(t + i) * w * 0.3, y + h * k, w * 0.6, h * 0.12, 0, 0, 7); ctx.fill(); }
    if (Math.sin(t * 3) > 0.6) star(x + w * 0.5, y + h * ((t * 0.2) % 1), TS * 0.08, 'rgba(255,255,240,0.9)');
  },
  rockslide(o, x, y, w, h, g) {
    [[0.15, 0.6, 0.22], [0.4, 0.35, 0.28], [0.7, 0.55, 0.25], [0.3, 0.8, 0.2], [0.85, 0.25, 0.18], [0.55, 0.85, 0.18]].forEach(([a, b, r]) => {
      const rg = ctx.createRadialGradient(x + w * a - w * r * 0.3, y + h * b - h * r * 0.4, 2, x + w * a, y + h * b, w * r);
      rg.addColorStop(0, C('#d6d1c8', g)); rg.addColorStop(1, C('#77716a', g)); ctx.fillStyle = rg; circ(x + w * a, y + h * b, w * r); ctx.fill(); });
  },
  fountain(o, x, y, w, h, g, t) {
    const ok = G.flag('fountainMended');
    ctx.fillStyle = C('#b8b2a8', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.6, w * 0.48, h * 0.36, 0, 0, 7); ctx.fill();
    ctx.fillStyle = ok ? C('#86c8ea', g) : C('#8a847b', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.58, w * 0.38, h * 0.26, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#cfcabd', g); ctx.fillRect(x + w * 0.45, y + h * 0.05, w * 0.1, h * 0.5); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.1, w * 0.16, h * 0.06, 0, 0, 7); ctx.fill();
    if (ok) { for (let i = 0; i < 6; i++) { const k = (t * 1.5 + i / 6) % 1; ctx.fillStyle = `rgba(200,235,255,${0.8 * (1 - k)})`; circ(x + w / 2 + Math.cos(i) * w * 0.2 * k, y + h * 0.08 + k * k * h * 0.4, 2.5); ctx.fill(); } }
    else { ctx.strokeStyle = '#2a2a2a'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(x + w * 0.3, y + h * 0.35); ctx.lineTo(x + w * 0.45, y + h * 0.6); ctx.lineTo(x + w * 0.38, y + h * 0.9); ctx.stroke(); }
    if (ok && !G.flag('coinTaken') && Math.sin(t * 3) > 0.3) star(x + w * 0.62, y + h * 0.6, TS * 0.07, 'rgba(255,255,230,0.9)');
  },
  lamppost(o, x, y, w, h, g) {
    const lit = G.flag('fountainMended');
    ctx.fillStyle = C('#3a3a42', g); ctx.fillRect(x + w * 0.46, y - h * 0.8, w * 0.08, h * 1.7);
    ctx.fillStyle = lit ? '#ffe39a' : C('#8a8a96', g); rr(x + w * 0.34, y - h * 1.0, w * 0.32, h * 0.3, 4); ctx.fill();
    if (lit) { const gl = ctx.createRadialGradient(x + w / 2, y - h * 0.85, 0, x + w / 2, y - h * 0.85, TS * 0.6); gl.addColorStop(0, 'rgba(255,215,120,0.5)'); gl.addColorStop(1, 'rgba(255,215,120,0)'); ctx.fillStyle = gl; circ(x + w / 2, y - h * 0.85, TS * 0.6); ctx.fill(); }
  },
  keepx(o, x, y, w, h, g, t) {
    // the long south wall, with the gatehouse and the great door on the EAST end
    const open = G.flag('keepOpen'), gg = open ? g : 1, mw = w * 0.84;
    ctx.fillStyle = 'rgba(30,40,30,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h - 2, w * 0.55, h * 0.06, 0, 0, 7); ctx.fill();
    const wall = (wx, wy, ww, wh) => { const sg = ctx.createLinearGradient(wx, 0, wx + ww, 0); sg.addColorStop(0, C('#b8b2be', gg)); sg.addColorStop(1, C('#7f7a88', gg)); ctx.fillStyle = sg; ctx.fillRect(wx, wy, ww, wh);
      ctx.strokeStyle = C('#6f6a78', gg, 0.6); ctx.lineWidth = 1; for (let r = wy + 10; r < wy + wh; r += 12) { ctx.beginPath(); ctx.moveTo(wx, r); ctx.lineTo(wx + ww, r); ctx.stroke(); }
      for (let cx = wx; cx < wx + ww - 4; cx += 14) { ctx.fillStyle = C('#9a95a4', gg); ctx.fillRect(cx, wy - 8, 9, 8); } };
    wall(x + mw * 0.12, y - h * 0.05, mw * 0.76, h * 1.05);
    wall(x, y - h * 0.3, mw * 0.2, h * 1.3); wall(x + mw * 0.8, y - h * 0.3, mw * 0.2, h * 1.3);
    wall(x + mw * 0.38, y - h * 0.45, mw * 0.24, h * 0.5);
    [[0.1, '#5b6aa8'], [0.9, '#a0566b']].forEach(([a, c]) => { ctx.fillStyle = C(c, gg); ctx.beginPath(); ctx.moveTo(x + mw * a, y - h * 0.62); ctx.lineTo(x + mw * (a + 0.06), y - h * 0.55); ctx.lineTo(x + mw * a, y - h * 0.48); ctx.fill(); ctx.fillStyle = C('#3a3a42', gg); ctx.fillRect(x + mw * a - 1, y - h * 0.62, 2, h * 0.3); });
    for (let i = 0; i < 5; i++) { const wx = x + mw * (0.18 + i * 0.14); ctx.fillStyle = open ? C('#ffe9a8', g) : '#2a2632'; rr(wx, y + h * 0.25, mw * 0.05, h * 0.16, 6); ctx.fill(); rr(wx, y + h * 0.6, mw * 0.05, h * 0.14, 6); ctx.fill(); }
    // gatehouse: juts out east; its door faces east, toward the courtyard
    const gx = x + w * 0.83, gw = w * 0.17;
    wall(gx, y + h * 0.18, gw, h * 0.82);
    const sg = ctx.createLinearGradient(gx + gw * 0.78, 0, gx + gw, 0); sg.addColorStop(0, C('#8f8a98', gg)); sg.addColorStop(1, C('#6f6a78', gg)); ctx.fillStyle = sg; ctx.fillRect(gx + gw * 0.8, y + h * 0.18, gw * 0.2, h * 0.82);
    // the door, seen at an angle on the east face
    const dx = gx + gw * 0.8, dy0 = y + h * 0.5, dy1 = y + h * 0.8;
    ctx.fillStyle = C('#4e3220', gg); ctx.beginPath(); ctx.moveTo(dx, dy1); ctx.lineTo(dx, dy0 + 8); ctx.quadraticCurveTo(dx + gw * 0.1, dy0 - 8, dx + gw * 0.2, dy0); ctx.lineTo(dx + gw * 0.2, dy1 + 4); ctx.closePath(); ctx.fill();
    ctx.fillStyle = open ? '#2a201c' : C('#7a543b', gg); ctx.beginPath(); ctx.moveTo(dx + 3, dy1); ctx.lineTo(dx + 3, dy0 + 10); ctx.quadraticCurveTo(dx + gw * 0.1, dy0 - 3, dx + gw * 0.2 - 3, dy0 + 4); ctx.lineTo(dx + gw * 0.2 - 3, dy1 + 3); ctx.closePath(); ctx.fill();
    if (open) { const gl = ctx.createRadialGradient(dx + gw * 0.1, dy1, 0, dx + gw * 0.1, dy1, TS * 1.2); gl.addColorStop(0, 'rgba(255,220,140,0.35)'); gl.addColorStop(1, 'rgba(255,220,140,0)'); ctx.fillStyle = gl; circ(dx + gw * 0.1, dy1, TS * 1.2); ctx.fill(); }
    ctx.fillStyle = open ? C('#ffe9a8', g) : '#2a2632'; rr(gx + gw * 0.3, y + h * 0.3, gw * 0.25, h * 0.12, 5); ctx.fill();
    if (!open) { const k = 0.5 + 0.5 * Math.sin(t * 2); ctx.strokeStyle = `rgba(200,200,215,${0.4 + 0.3 * k})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(dx + gw * 0.1, (dy0 + dy1) / 2, gw * 0.16, h * 0.18, 0, 0, 7); ctx.stroke();
      for (let i = 0; i < 5; i++) { const k2 = (t * 0.2 + i / 5) % 1; ctx.fillStyle = `rgba(150,110,210,${0.3 * Math.sin(k2 * Math.PI)})`; circ(x + w * (0.12 + i * 0.18), y + h * (1 - k2 * 1.2), TS * 0.3); ctx.fill(); } }
  },
  statue(o, x, y, w, h, g) {
    const clear = S.statues[o.id];
    ctx.fillStyle = 'rgba(30,40,20,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.9, w * 0.4, h * 0.1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#9d9aa8', clear ? 0 : 1); rr(x + w * 0.2, y + h * 0.55, w * 0.6, h * 0.38, 3); ctx.fill();
    ctx.fillStyle = C('#b9b6c4', clear ? 0 : 1); rr(x + w * 0.3, y - h * 0.4, w * 0.4, h * 1.0, 8); ctx.fill(); circ(x + w / 2, y - h * 0.5, w * 0.17); ctx.fill();
    if (clear) { ctx.fillStyle = '#e8e4da'; rr(x + w * 0.22, y - h * 0.15, w * 0.56, h * 0.5, 3); ctx.fill(); const im = symImg(o.sym); if (im.complete) ctx.drawImage(im, x + w * 0.27, y - h * 0.13, w * 0.46, h * 0.46);
      ctx.fillStyle = '#3b2f2a'; ctx.font = `bold ${Math.round(TS * 0.22)}px Georgia`; ctx.textAlign = 'center'; ctx.fillText(o.num, x + w / 2, y + h * 0.82); }
    else { ctx.strokeStyle = '#4a6a42'; ctx.lineWidth = 3; for (let i = 0; i < 7; i++) { ctx.beginPath(); const sx0 = x + w * (0.2 + i * 0.1); ctx.moveTo(sx0, y + h); ctx.bezierCurveTo(sx0 + 8, y + h * 0.4, sx0 - 10, y, sx0 + 4, y - h * 0.6); ctx.stroke(); }
      ctx.fillStyle = '#5c7f52'; for (let i = 0; i < 16; i++) { ctx.beginPath(); ctx.ellipse(x + w * (0.2 + hash(i, o.tx) * 0.6), y + h * (0.9 - hash(o.ty, i) * 1.5), 4, 2.5, i, 0, 7); ctx.fill(); } }
  },
  kstairs(o, x, y, w, h, g) {
    const across = w > h;   // the turned Keep: stairs climb toward the west
    const n = 6;
    for (let i = 0; i < n; i++) { const k = o.up ? i : n - 1 - i; ctx.fillStyle = C(o.up ? '#a8344a' : '#5a4a44', g * 0.5 + (o.up ? 0 : 0.3));
      if (across) { ctx.fillRect(x + i * w / n, y + 4, w / n - 2, h - 8); ctx.fillStyle = `rgba(255,255,255,${0.05 + (n - 1 - k) * 0.03})`; ctx.fillRect(x + i * w / n, y + 4, 3, h - 8); }
      else { ctx.fillRect(x + 4, y + i * h / n, w - 8, h / n - 2); ctx.fillStyle = `rgba(255,255,255,${0.05 + k * 0.03})`; ctx.fillRect(x + 4, y + i * h / n, w - 8, 3); } }
    ctx.fillStyle = C('#5f412d', g); if (across) { ctx.fillRect(x, y, w, 4); ctx.fillRect(x, y + h - 4, w, 4); } else { ctx.fillRect(x, y, 4, h); ctx.fillRect(x + w - 4, y, 4, h); }
    if (o.up && o.map === 'keep') { const k = 0.4 + 0.3 * Math.sin(Date.now() / 400); ctx.fillStyle = `rgba(200,200,220,${G.flag('keepAwake') ? k * 0.4 : k})`; if (across) ctx.fillRect(x + w * 0.75, y + 2, w * 0.12, h - 4); else ctx.fillRect(x + 2, y + h * 0.75, w - 4, h * 0.12); }
    if (!o.up && !G.flag('stairsMended')) {
      ctx.strokeStyle = '#2a2a2a'; ctx.lineWidth = 2;
      if (G.flag('stairsPlanked')) { ctx.fillStyle = '#b8895a'; ctx.fillRect(x + w * 0.2, y + h * 0.2, w * 0.6, h * 0.16); ctx.fillRect(x + w * 0.2, y + h * 0.6, w * 0.6, h * 0.16); }
      else { ctx.fillStyle = 'rgba(10,8,8,0.75)'; ctx.fillRect(x + w * 0.25, y + h * 0.15, w * 0.5, h * 0.7); for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(x + w * (0.25 + i * 0.15), y + h * 0.15); ctx.lineTo(x + w * (0.3 + i * 0.15), y + h * 0.4); ctx.stroke(); } }
    }
    ctx.font = `bold ${Math.round(TS * 0.3)}px sans-serif`; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillText(o.up ? '⬆' : '⬇', x + w / 2, y + h * 0.6);
  },
  khearth(o, x, y, w, h, g, t) {
    ctx.fillStyle = C('#8f8a96', g); rr(x, y - h * 0.4, w, h * 1.35, 6); ctx.fill();
    ctx.fillStyle = '#2a2420'; rr(x + w * 0.15, y - h * 0.1, w * 0.7, h * 0.95, 10); ctx.fill();
    if (G.flag('keepHearth')) { const f = 0.8 + 0.2 * Math.sin(t * 9); ctx.fillStyle = '#ff9a3c'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.6, w * 0.22 * f, h * 0.3 * f, 0, 0, 7); ctx.fill(); ctx.fillStyle = '#ffd27a'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.66, w * 0.1 * f, h * 0.16 * f, 0, 0, 7); ctx.fill(); }
    ctx.fillStyle = C('#b87a4a', g); circ(x + w * 0.3, y - h * 0.2, TS * 0.12); ctx.fill(); circ(x + w * 0.7, y - h * 0.2, TS * 0.1); ctx.fill();
  },
  ktable(o, x, y, w, h, g) {
    ctx.fillStyle = C('#6a4a32', g); rr(x, y + 4, w, h - 6, 6); ctx.fill();
    ctx.fillStyle = C('#e8e0cc', g); rr(x + 6, y + 8, w - 12, h - 16, 4); ctx.fill();
    const tall = h > w;
    for (let i = 0; i < 6; i++) { ctx.fillStyle = C('#c8c0b2', g); circ(tall ? x + w * 0.5 : x + w * (0.1 + i * 0.16), tall ? y + h * (0.1 + i * 0.16) : y + h * 0.5, TS * 0.12); ctx.fill(); }
    if (tall) for (let i = 0; i < 6; i++) { ctx.fillStyle = C('#7a543b', g); rr(x - TS * 0.32, y + h * (0.06 + i * 0.16), TS * 0.26, TS * 0.3, 3); ctx.fill(); rr(x + w + TS * 0.06, y + h * (0.06 + i * 0.16), TS * 0.26, TS * 0.3, 3); ctx.fill(); }
    if (G.flag('chandLit') && !G.flag('gobletTaken')) { ctx.fillStyle = '#d8dce4'; ctx.fillRect(x + w * 0.45, y + h * 0.45, 6, 12); star(x + w * 0.5, y + h * 0.43, TS * 0.07, 'rgba(255,255,230,0.9)'); }
  },
  chandelier(o, x, y, w, h, g, t) {
    const lit = G.flag('chandLit'), cx = x + w / 2, cy = y - h * 0.6;
    ctx.strokeStyle = '#3a3a42'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(cx, cy, w * 0.9, h * 0.3, 0, 0, 7); ctx.stroke();
    for (let i = 0; i < 6; i++) { const a = i * 1.047, px = cx + Math.cos(a) * w * 0.9, py = cy + Math.sin(a) * h * 0.3; ctx.fillStyle = '#e8e4da'; ctx.fillRect(px - 2, py - 8, 4, 8);
      if (lit) { ctx.fillStyle = '#ffd27a'; ctx.beginPath(); ctx.ellipse(px, py - 11, 2.5, 4 + Math.sin(t * 8 + i), 0, 0, 7); ctx.fill(); } }
    if (lit) { const gl = ctx.createRadialGradient(cx, cy, 0, cx, cy, TS * 2.2); gl.addColorStop(0, 'rgba(255,220,140,0.25)'); gl.addColorStop(1, 'rgba(255,220,140,0)'); ctx.fillStyle = gl; circ(cx, cy, TS * 2.2); ctx.fill(); }
  },
  musicbox(o, x, y, w, h, g, t) {
    const ok = G.flag('musicMended');
    ctx.fillStyle = C('#8f8a96', g); ctx.fillRect(x + w * 0.3, y + h * 0.3, w * 0.4, h * 0.65);
    ctx.fillStyle = C('#d8dce4', g); rr(x + w * 0.15, y + h * 0.05, w * 0.7, h * 0.3, 4); ctx.fill();
    ctx.fillStyle = C('#b0b6c4', g); rr(x + w * 0.15, ok ? y - h * 0.15 : y - h * 0.02, w * 0.7, h * 0.1, 3); ctx.fill();
    if (ok) for (let i = 0; i < 3; i++) { const k = (t * 0.5 + i / 3) % 1; ctx.fillStyle = `rgba(90,60,140,${1 - k})`; ctx.font = `${Math.round(TS * 0.3)}px serif`; ctx.textAlign = 'center'; ctx.fillText('♪', x + w * (0.3 + i * 0.25) + Math.sin(t + i) * 6, y - h * 0.2 - k * h * 0.8); }
    else { ctx.strokeStyle = '#2a2a2a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.3, y + h * 0.05); ctx.lineTo(x + w * 0.45, y + h * 0.2); ctx.lineTo(x + w * 0.4, y + h * 0.33); ctx.stroke(); }
  },
  none() {},
  planter(o, x, y, w, h, g, t) {
    const open = G.flag('fairyQuestStarted') && (o.flower !== 'four' || (S.fq && S.fq.want && S.fq.want.flower === 'f_four') || G.flag('gardenDone'));
    const gg = open ? g : 1;
    ctx.fillStyle = C('#7a543b', gg); rr(x + 2, y + h * 0.45, w - 4, h * 0.5, 4); ctx.fill();
    ctx.fillStyle = C('#5a3c2a', gg); ctx.fillRect(x + 4, y + h * 0.45, w - 8, 4);
    const col = { rose: '#d8344a', lily: '#f4e6f0', daisy: '#ffffff', bluebell: '#6a7ae0', four: '#ffd34a' }[o.flower];
    const n = o.flower === 'four' ? 1 : 5;
    for (let i = 0; i < n; i++) { const fx = x + w * (n === 1 ? 0.5 : 0.15 + i * 0.175), fy = y + h * (0.2 + (i % 2) * 0.12) + Math.sin(t * 1.5 + i) * 1.5;
      ctx.strokeStyle = C('#5a8a3a', gg); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(fx, y + h * 0.5); ctx.lineTo(fx, fy); ctx.stroke();
      if (open) { if (o.flower === 'four') { for (let k = 0; k < 4; k++) { ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(fx + Math.cos(k * 1.571) * 6, fy + Math.sin(k * 1.571) * 6, 6, 4, k * 1.571, 0, 7); ctx.fill(); } ctx.fillStyle = '#e07a2a'; circ(fx, fy, 3); ctx.fill(); if (Math.sin(t * 3) > 0.4) star(fx + 8, fy - 8, TS * 0.07, 'rgba(255,255,220,0.95)'); }
        else { ctx.fillStyle = col; for (let k = 0; k < 5; k++) { ctx.beginPath(); ctx.ellipse(fx + Math.cos(k * 1.26) * 4, fy + Math.sin(k * 1.26) * 4, 4, 2.6, k * 1.26, 0, 7); ctx.fill(); } ctx.fillStyle = o.flower === 'daisy' ? '#f2c230' : '#f8e0a0'; circ(fx, fy, 2.2); ctx.fill(); } }
      else { ctx.fillStyle = '#9a969e'; ctx.beginPath(); ctx.ellipse(fx, fy, 3, 5, 0, 0, 7); ctx.fill(); } }
  },
  potplant(o, x, y, w, h, g) {
    ctx.fillStyle = C('#b06a4a', g); ctx.beginPath(); ctx.moveTo(x + w * 0.3, y + h * 0.5); ctx.lineTo(x + w * 0.7, y + h * 0.5); ctx.lineTo(x + w * 0.62, y + h * 0.95); ctx.lineTo(x + w * 0.38, y + h * 0.95); ctx.fill();
    const up = G.flag('fairyHelp0') || G.flag('gardenDone');
    ctx.fillStyle = C(up ? '#4f8a4a' : '#7a8a6a', g); for (let i = 0; i < 6; i++) { ctx.save(); ctx.translate(x + w / 2, y + h * 0.5); ctx.rotate(-1.4 + i * 0.56); ctx.beginPath(); ctx.ellipse(0, -h * (up ? 0.45 : 0.3), w * 0.09, h * (up ? 0.4 : 0.3), up ? 0 : 0.5, 0, 7); ctx.fill(); ctx.restore(); }
  },
  gfairy(o, x, y, w, h, g, t) {
    const q = S.fq || {}, keep = o.map === 'keepup', active = keep || q.active === o.n, hiding = !keep && q.active !== null && q.active !== undefined && !active;
    let ox = 0, oy = Math.sin(t * 2 + o.n) * 3;
    if (keep) { ox = Math.sin(t * 0.7 + o.n * 1.3) * TS * 1.6; oy = Math.sin(t * 1.1 + o.n * 2) * TS * 0.9; }
    if (hiding) { const dx = (o.tx + 0.5) - S.px, dy = (o.ty + 0.5) - S.py, d = Math.hypot(dx, dy) || 1; if (d < 3) { ox = dx / d * (3 - d) * TS * 0.5; oy += dy / d * (3 - d) * TS * 0.5; } ox += Math.sin(t * 6 + o.n) * 4; }
    const cx = x + w / 2 + ox, cy = y + h * 0.4 + oy, col = ['#ffb3d9', '#b3e0ff', '#c9ffb3', '#ffe9a8', '#e0c8ff'][o.n];
    if (active) { const gl = ctx.createRadialGradient(cx, cy, 0, cx, cy, TS * 0.6); gl.addColorStop(0, 'rgba(255,250,200,0.6)'); gl.addColorStop(1, 'rgba(255,250,200,0)'); ctx.fillStyle = gl; circ(cx, cy, TS * 0.6); ctx.fill(); }
    const gray = !active; const flap = active ? Math.sin(t * 20) * 0.4 : 0.1;
    ctx.fillStyle = gray ? 'rgba(190,190,200,0.7)' : 'rgba(255,255,255,0.75)';
    [-1, 1].forEach(sd => { ctx.beginPath(); ctx.ellipse(cx + sd * TS * 0.12, cy - TS * 0.05, TS * 0.12, TS * 0.07 * (1 - flap), sd * 0.6, 0, 7); ctx.fill(); });
    ctx.fillStyle = gray ? '#9a969e' : col; circ(cx, cy, TS * 0.07); ctx.fill();
    ctx.fillStyle = gray ? '#b8b4be' : '#ffe0c8'; circ(cx, cy - TS * 0.1, TS * 0.05); ctx.fill();
    if (active && Math.sin(t * 5) > 0.5) star(cx + TS * 0.15, cy - TS * 0.2, TS * 0.05, 'rgba(255,255,220,0.95)');
  },
  vinemound(o, x, y, w, h, g, t) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.9, w * 0.5, h * 0.12, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#4f7a3a', g); ctx.beginPath(); ctx.moveTo(x, y + h * 0.9); ctx.quadraticCurveTo(x + w * 0.1, y + h * 0.1, x + w * 0.5, y + h * 0.05); ctx.quadraticCurveTo(x + w * 0.9, y + h * 0.1, x + w, y + h * 0.9); ctx.fill();
    ctx.strokeStyle = C('#3a5a2a', g); ctx.lineWidth = 3; for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.moveTo(x + w * (0.1 + i * 0.15), y + h * 0.9); ctx.bezierCurveTo(x + w * (0.2 + i * 0.1), y + h * 0.3, x + w * (0.6 - i * 0.05), y + h * 0.4, x + w * (0.5 + hash(i, 2) * 0.3), y + h * 0.15); ctx.stroke(); }
    for (let i = 0; i < 3; i++) { const k = (t * 0.4 + i / 3) % 1; ctx.fillStyle = `rgba(220,255,200,${0.9 * (1 - k)})`; circ(x + w * (0.3 + i * 0.2) + Math.sin(t + i) * 5, y + h * (0.3 - k * 0.9), 2); ctx.fill(); }
  },
  fbench(o, x, y, w, h, g, t) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.9, w * 0.5, h * 0.1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#6a4a32', g); ctx.fillRect(x + w * 0.1, y + h * 0.45, w * 0.12, h * 0.45); ctx.fillRect(x + w * 0.78, y + h * 0.45, w * 0.12, h * 0.45);
    ctx.fillStyle = C('#a87a4e', g); rr(x + 2, y + h * 0.25, w - 4, h * 0.25, 8); ctx.fill();
    ctx.strokeStyle = C('#4f8a3a', g); ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(x + w * 0.1, y + h * 0.9); ctx.bezierCurveTo(x, y + h * 0.5, x + w * 0.3, y + h * 0.1, x + w * 0.5, y + h * 0.25); ctx.stroke();
    ctx.fillStyle = C('#7ac060', g); [[0.15, 0.6], [0.25, 0.3], [0.85, 0.7]].forEach(([a, b]) => { ctx.beginPath(); ctx.ellipse(x + w * a, y + h * b, 4, 2.5, 0.6, 0, 7); ctx.fill(); });
    ctx.fillStyle = '#b8b2be'; ctx.beginPath(); ctx.ellipse(x + w * 0.3, y + h * 0.28, w * 0.1, h * 0.06, 0, 0, 7); ctx.fill();
    if (Math.sin(t * 2) > 0) star(x + w * 0.7, y + h * 0.2, TS * 0.07, 'rgba(230,255,210,0.95)');
  },
  mushring(o, x, y, w, h, g) {
    for (let i = 0; i < 10; i++) { const a = i * 0.628, mx = x + w / 2 + Math.cos(a) * w * 0.45, my = y + h / 2 + Math.sin(a) * h * 0.4;
      ctx.fillStyle = C('#f2ede4', g); ctx.fillRect(mx - 1.5, my - 2, 3, 5); ctx.fillStyle = C(i % 2 ? '#d84a4a' : '#e8a05a', g); ctx.beginPath(); ctx.ellipse(mx, my - 2, 5, 3.5, 0, Math.PI, 0); ctx.fill(); }
  },
  vein(o, x, y, w, h, g, t) {
    const mined = veinMined(o.id), soft = S.soft[o.id];
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.88, w * 0.48, h * 0.14, 0, 0, 7); ctx.fill();
    if (mined) { ['#a8968a', '#8f7e72', '#b8a698'].forEach((c, i) => { ctx.fillStyle = c; circ(x + w * (0.25 + i * 0.25), y + h * (0.7 - (i % 2) * 0.12), w * 0.14); ctx.fill(); }); return; }
    const rg = ctx.createRadialGradient(x + w * 0.35, y + h * 0.2, 2, x + w / 2, y + h * 0.5, w * 0.6);
    rg.addColorStop(0, soft ? '#f2c89a' : '#8a5a44'); rg.addColorStop(1, soft ? '#c98a5e' : '#4e2e22');
    ctx.fillStyle = rg; ctx.beginPath(); ctx.moveTo(x + w * 0.05, y + h * 0.85); ctx.lineTo(x + w * 0.15, y + h * 0.2); ctx.lineTo(x + w * 0.45, y - h * 0.05); ctx.lineTo(x + w * 0.85, y + h * 0.15); ctx.lineTo(x + w * 0.97, y + h * 0.85); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = soft ? '#ffd7a0' : '#c8743a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w * 0.2, y + h * 0.6); ctx.quadraticCurveTo(x + w * 0.45, y + h * 0.3, x + w * 0.8, y + h * 0.45); ctx.stroke();
    ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.35, y + h * 0.75); ctx.lineTo(x + w * 0.6, y + h * 0.6); ctx.stroke();
    if (soft) for (let i = 0; i < 4; i++) { const k = (t * 1.2 + i / 4) % 1; if (Math.sin(t * 5 + i * 2 + o.tx) > 0.3) star(x + w * (0.2 + hash(i, o.tx) * 0.6), y + h * (0.1 + hash(o.ty, i) * 0.6), TS * 0.06 * (1 - k * 0.5), 'rgba(255,250,220,0.95)'); }
  },
  crystal(o, x, y, w, h, g, t) {
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.85, w * 0.25, h * 0.08, 0, 0, 7); ctx.fill();
    [[-0.12, 0.5, 0.18], [0.1, 0.62, 0.14], [0, 0.75, 0.2]].forEach(([dx, hh, ww]) => {
      const cx = x + w * (0.5 + dx), by = y + h * 0.85;
      const gr = ctx.createLinearGradient(cx - w * ww, 0, cx + w * ww, 0); gr.addColorStop(0, '#eaf6ff'); gr.addColorStop(1, '#9cc8ea');
      ctx.fillStyle = gr; ctx.beginPath(); ctx.moveTo(cx - w * ww / 2, by); ctx.lineTo(cx - w * ww / 2, by - h * hh * 0.7); ctx.lineTo(cx, by - h * hh); ctx.lineTo(cx + w * ww / 2, by - h * hh * 0.7); ctx.lineTo(cx + w * ww / 2, by); ctx.fill(); });
    if (Math.sin(t * 2.5 + o.tx) > 0.5) star(x + w * 0.48, y + h * 0.2, TS * 0.07, 'rgba(255,255,255,0.95)');
  },
  sandpile(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.88, w * 0.48, h * 0.12, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ecd08e'; ctx.beginPath(); ctx.moveTo(x, y + h * 0.88); ctx.quadraticCurveTo(x + w * 0.5, y - h * 0.2, x + w, y + h * 0.88); ctx.fill();
    ctx.fillStyle = '#d4b06a'; for (let i = 0; i < 6; i++) { circ(x + w * (0.25 + hash(i, 3) * 0.5), y + h * (0.4 + hash(3, i) * 0.4), 1.5); ctx.fill(); }
    ctx.fillStyle = '#8f8a96'; ctx.save(); ctx.translate(x + w * 0.8, y + h * 0.3); ctx.rotate(0.6); ctx.fillRect(-2, -h * 0.35, 4, h * 0.5); ctx.fillRect(-6, h * 0.12, 12, 8); ctx.restore();
  },
  minershut(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(30,40,20,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.95, w * 0.55, h * 0.12, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#a8a29a'; ctx.fillRect(x + w * 0.08, y + h * 0.05, w * 0.84, h * 0.9);
    ctx.strokeStyle = '#8a847c'; ctx.lineWidth = 1; for (let r = 0; r < 5; r++) { ctx.beginPath(); ctx.moveTo(x + w * 0.08, y + h * (0.2 + r * 0.17)); ctx.lineTo(x + w * 0.92, y + h * (0.2 + r * 0.17)); ctx.stroke(); }
    ctx.fillStyle = '#8a4f36'; ctx.beginPath(); ctx.moveTo(x - w * 0.02, y + h * 0.1); ctx.lineTo(x + w / 2, y - h * 0.6); ctx.lineTo(x + w * 1.02, y + h * 0.1); ctx.fill();
    ctx.fillStyle = '#5f412d'; rr(x + w * 0.42, y + h * 0.4, w * 0.16, h * 0.55, 4); ctx.fill();
    ctx.fillStyle = '#5a6a78'; ctx.fillRect(x + w * 0.16, y + h * 0.35, w * 0.16, h * 0.22); ctx.fillRect(x + w * 0.68, y + h * 0.35, w * 0.16, h * 0.22);
  },
  kcupboard(o, x, y, w, h, g) {
    ctx.fillStyle = C('#7a543b', g); rr(x + 2, y - h * 0.9, w - 4, h * 1.85, 4); ctx.fill();
    for (let i = 0; i < 3; i++) { ctx.fillStyle = C('#8a6448', g); rr(x + 6 + i * (w - 8) / 3, y - h * 0.8, (w - 8) / 3 - 4, h * 0.75, 3); ctx.fill(); rr(x + 6 + i * (w - 8) / 3, y + h * 0.05, (w - 8) / 3 - 4, h * 0.7, 3); ctx.fill();
      ctx.fillStyle = C('#e7c36a', g); circ(x + (i + 0.8) * (w - 8) / 3, y - h * 0.4, 2.5); ctx.fill(); circ(x + (i + 0.8) * (w - 8) / 3, y + h * 0.4, 2.5); ctx.fill(); }
    ctx.fillStyle = C('#b87a4a', g); circ(x + w * 0.3, y - h * 1.0, TS * 0.12); ctx.fill(); ctx.fillStyle = C('#d8d2c6', g); circ(x + w * 0.65, y - h * 1.0, TS * 0.1); ctx.fill();
  },
  kcounter(o, x, y, w, h, g) {
    ctx.fillStyle = C('#6a4a32', g); rr(x + 2, y, w - 4, h, 4); ctx.fill();
    ctx.fillStyle = C('#cfc8b8', g); rr(x + 4, y + 2, w - 8, h - 6, 3); ctx.fill();
    ['#7aa860', '#c4704a', '#5b6aa8', '#c99a3e'].forEach((c, i) => { ctx.fillStyle = C(c, g); rr(x + w * 0.3, y + h * (0.1 + i * 0.22), w * 0.4, h * 0.12, 3); ctx.fill(); });
  },
  kisland(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.95, w * 0.5, h * 0.1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#7a543b', g); rr(x + 4, y + 4, w - 8, h - 6, 5); ctx.fill();
    ctx.fillStyle = C('#d8cbb0', g); rr(x + 6, y + 6, w - 12, h * 0.6, 4); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.beginPath(); ctx.ellipse(x + w * 0.35, y + h * 0.3, w * 0.12, h * 0.12, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#8a6448', g); ctx.save(); ctx.translate(x + w * 0.62, y + h * 0.32); ctx.rotate(0.4); ctx.fillRect(-w * 0.12, -3, w * 0.24, 6); ctx.restore();
  },
  kbar(o, x, y, w, h, g) {
    ctx.fillStyle = C('#5f412d', g); rr(x + 2, y, w - 2, h, 5); ctx.fill();
    ctx.fillStyle = C('#8a6448', g); rr(x + 4, y + 2, w - 8, h - 4, 4); ctx.fill();
    for (let i = 0; i < 5; i++) { ctx.fillStyle = 'rgba(220,230,240,0.7)'; ctx.fillRect(x + w * 0.35, y + h * (0.1 + i * 0.18), 7, 9); }
    for (let i = 0; i < 3; i++) { ctx.fillStyle = C('#3a2a22', g); circ(x + w + TS * 0.25, y + h * (0.2 + i * 0.3), TS * 0.13); ctx.fill(); ctx.fillStyle = C('#a8344a', g); circ(x + w + TS * 0.25, y + h * (0.2 + i * 0.3) - 2, TS * 0.1); ctx.fill(); }
  },
  chair(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.85, w * 0.3, h * 0.08, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#6a4a32', g); rr(x + w * 0.2, y - h * 0.25, w * 0.6, h * 0.55, 6); ctx.fill();
    ctx.fillStyle = C('#a8344a', g); rr(x + w * 0.26, y - h * 0.18, w * 0.48, h * 0.4, 5); ctx.fill(); rr(x + w * 0.2, y + h * 0.3, w * 0.6, h * 0.3, 5); ctx.fill();
    ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + w * 0.24, y + h * 0.6, 3, h * 0.25); ctx.fillRect(x + w * 0.72, y + h * 0.6, 3, h * 0.25);
  },
  endtable(o, x, y, w, h, g) {
    ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + w * 0.46, y + h * 0.3, w * 0.08, h * 0.55);
    ctx.fillStyle = C('#8a6448', g); ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.3, w * 0.3, h * 0.14, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#e8e4da', g); ctx.fillRect(x + w * 0.44, y + h * 0.05, w * 0.12, h * 0.2);
  },
  gardenstuff(o, x, y, w, h, g) {
    for (let i = 0; i < 5; i++) { ctx.fillStyle = C('#b06a4a', g); ctx.beginPath(); ctx.moveTo(x + w * (0.05 + i * 0.08), y + h * (0.5 - i * 0.06)); ctx.lineTo(x + w * (0.13 + i * 0.08), y + h * (0.5 - i * 0.06)); ctx.lineTo(x + w * (0.11 + i * 0.08), y + h * (0.8 - i * 0.06)); ctx.lineTo(x + w * (0.07 + i * 0.08), y + h * (0.8 - i * 0.06)); ctx.fill(); }
    ctx.strokeStyle = C('#7a543b', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w * 0.55, y + h * 0.9); ctx.lineTo(x + w * 0.6, y - h * 0.8); ctx.moveTo(x + w * 0.7, y + h * 0.9); ctx.lineTo(x + w * 0.72, y - h * 0.7); ctx.stroke();
    ctx.strokeStyle = C('#8f8a96', g); ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i < 5; i++) { ctx.moveTo(x + w * (0.54 + i * 0.03), y - h * 0.8); ctx.lineTo(x + w * (0.54 + i * 0.03), y - h * 0.62); } ctx.stroke();
    ctx.fillStyle = C('#8f8a96', g); ctx.fillRect(x + w * 0.66, y - h * 0.8, w * 0.1, h * 0.14);
    ctx.fillStyle = C('#7a8a6a', g); rr(x + w * 0.8, y + h * 0.2, w * 0.18, h * 0.5, 5); ctx.fill(); ctx.fillRect(x + w * 0.78, y + h * 0.15, w * 0.06, h * 0.08);
    ctx.fillStyle = C('#c8b890', g); rr(x + w * 0.35, y + h * 0.35, w * 0.16, h * 0.5, 6); ctx.fill();
  },
  pickx(o, x, y, w, h, g) {
    const ok = G.flag('pickMended');
    if (ok && G.flag('pickTaken')) return;
    ctx.save(); ctx.translate(x + w / 2, y + h * 0.6); ctx.rotate(-0.6);
    ctx.fillStyle = C('#8a6448', g); if (ok) ctx.fillRect(-2.5, -h * 0.45, 5, h * 0.9); else { ctx.fillRect(-2.5, -h * 0.45, 5, h * 0.4); ctx.save(); ctx.rotate(0.4); ctx.fillRect(1, h * 0.02, 5, h * 0.4); ctx.restore(); }
    ctx.fillStyle = C('#6f6a78', g); ctx.beginPath(); ctx.moveTo(-w * 0.35, -h * 0.4 + (ok ? 0 : 5)); ctx.quadraticCurveTo(0, -h * 0.6, w * 0.35, -h * 0.4 + (ok ? 0 : 5)); ctx.lineTo(0, -h * 0.42); ctx.fill();
    ctx.restore();
    if (ok) star(x + w * 0.7, y + h * 0.2, TS * 0.07, 'rgba(255,255,230,0.9)');
  },
  sdoor(o, x, y, w, h, g) {
    ctx.fillStyle = C('#5f412d', g); ctx.fillRect(x + 2, y - h * 0.2, w - 4, h * 1.2);
    ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + 5, y - h * 0.15, w - 10, h * 1.1);
    ctx.strokeStyle = C('#4e3220', g); ctx.lineWidth = 1.5; for (let i = 1; i < 3; i++) { ctx.beginPath(); ctx.moveTo(x + 5 + i * (w - 10) / 3, y - h * 0.15); ctx.lineTo(x + 5 + i * (w - 10) / 3, y + h * 0.95); ctx.stroke(); }
    ctx.fillStyle = o.id === 'sdoor2' ? '#2a2420' : C('#8f8a96', g); circ(x + w * 0.5, y + h * 0.45, 3); ctx.fill();
    if (o.id !== 'sdoor2') { ctx.fillStyle = C('#3a3a42', g); ctx.fillRect(x + w * 0.4, y + h * 0.3, w * 0.2, h * 0.12); }
  },
  wagon(o, x, y, w, h, g) {
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.9, w * 0.45, h * 0.1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#7a543b', g); ctx.beginPath(); ctx.moveTo(x + w * 0.1, y + h * 0.2); ctx.lineTo(x + w * 0.75, y + h * 0.2); ctx.lineTo(x + w * 0.7, y + h * 0.7); ctx.lineTo(x + w * 0.15, y + h * 0.7); ctx.fill();
    ctx.strokeStyle = C('#4e3220', g); ctx.lineWidth = 2; for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(x + w * 0.12, y + h * (0.2 + i * 0.12)); ctx.lineTo(x + w * 0.73, y + h * (0.2 + i * 0.12)); ctx.stroke(); }
    ctx.strokeStyle = '#2a2420'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.3, y + h * 0.2); ctx.lineTo(x + w * 0.38, y + h * 0.45); ctx.stroke();
    ctx.strokeStyle = C('#5f412d', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w * 0.75, y + h * 0.45); ctx.lineTo(x + w * 0.95, y + h * 0.4); ctx.stroke();
    const wheel = (cx, cy, r, broken) => { ctx.strokeStyle = C('#3a2a22', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(cx, cy, r, broken ? 0.6 : 0, broken ? 5.6 : 7); ctx.stroke(); ctx.lineWidth = 1.5; for (let i = 0; i < 4; i++) { if (broken && i === 0) continue; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(i * 1.57) * r, cy + Math.sin(i * 1.57) * r); ctx.stroke(); } };
    wheel(x + w * 0.85, y + h * 0.75, TS * 0.2, false);
    wheel(x + w * 0.22, y + h * 0.78, TS * 0.28, !o.fixed && !G.flag('wagonMended'));
    if (o.fixed) { wheel(x + w * 0.5, y + h * 0.8, TS * 0.28, false);
      if (o.ore) for (let i = 0; i < Math.min(9, Math.ceil(o.ore / 2)); i++) { ctx.fillStyle = i % 2 ? '#b8683e' : '#d98a4a'; circ(x + w * (0.22 + (i % 5) * 0.11), y + h * (0.22 - Math.floor(i / 5) * 0.1), TS * 0.09); ctx.fill(); } }
    ctx.fillStyle = C('#3a3a42', g); ctx.fillRect(x + w * 0.55, y + h * 0.7, 6, 6);
  },
  debris(o, x, y, w, h, g, t) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.85, w * 0.5, h * 0.14, 0, 0, 7); ctx.fill();
    ctx.fillStyle = C('#b8ab8a', g); ctx.beginPath(); ctx.moveTo(x, y + h * 0.85); ctx.quadraticCurveTo(x + w * 0.3, y + h * 0.1, x + w * 0.55, y + h * 0.35); ctx.quadraticCurveTo(x + w * 0.8, y + h * 0.1, x + w, y + h * 0.85); ctx.fill();
    ctx.strokeStyle = C('#6a4a32', g); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w * 0.15, y + h * 0.6); ctx.lineTo(x + w * 0.7, y + h * 0.05); ctx.moveTo(x + w * 0.5, y + h * 0.7); ctx.lineTo(x + w * 0.95, y + h * 0.25); ctx.stroke();
    ctx.fillStyle = C('#8f8a96', g); ctx.fillRect(x + w * 0.3, y + h * 0.6, 3, 8); ctx.fillRect(x + w * 0.62, y + h * 0.55, 3, 8);
    if (S.revealed[o.id] && Math.sin(t * 3 + o.tx) > 0.2) star(x + w * 0.5, y + h * 0.45, TS * 0.08, 'rgba(200,235,255,0.95)');
  },
  spellshelf(o, x, y, w, h, g, t) {
    ctx.fillStyle = C('#6a4a32', g); rr(x + 2, y - h * 0.7, w - 4, h * 1.6, 4); ctx.fill();
    ctx.fillStyle = C('#4e3220', g); ctx.fillRect(x + 5, y - h * 0.6, w - 10, h * 0.6); ctx.fillRect(x + 5, y + h * 0.1, w - 10, h * 0.6);
    const items = (S.shelf || []).slice(0, 6);
    items.forEach((p, i) => { const d = SPELL_ITEMS[p.type]; const cx = x + w * (0.25 + (i % 3) * 0.25), cy = y + (i < 3 ? -h * 0.25 : h * 0.45);
      ctx.fillStyle = d.shape === 'orb' ? '#cfe3ff' : d.shape === 'cube' ? '#ffb04a' : d.shape === 'rope' ? '#c9a46a' : '#f2e6ff';
      if (d.shape === 'cube') ctx.fillRect(cx - 4, cy - 4, 8, 8); else { circ(cx, cy, 4.5); ctx.fill(); } });
    if (!items.length) { ctx.fillStyle = 'rgba(255,240,200,0.25)'; ctx.fillRect(x + 8, y - h * 0.3, w - 16, 2); }
  },
  web(o, x, y, w, h, g) {
    const cx = x + w / 2, cy = y + h * 0.35, r = w * 0.4;
    ctx.strokeStyle = `rgba(240,240,250,${0.75 - g * 0.3})`; ctx.lineWidth = 1;
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); ctx.stroke(); }
    for (let k = 1; k <= 3; k++) { ctx.beginPath(); for (let i = 0; i <= 8; i++) { const a = i * Math.PI / 4, rr2 = r * k / 3.3; ctx.lineTo(cx + Math.cos(a) * rr2, cy + Math.sin(a) * rr2); } ctx.stroke(); }
    if (Math.sin(Date.now() / 400 + o.tx) > 0.7) star(cx + r * 0.4, cy - r * 0.3, TS * 0.05, 'rgba(255,255,255,0.9)');
  },
  ironrock(o, x, y, w, h, g) {
    const rg2 = ctx.createRadialGradient(x + w * 0.38, y + h * 0.38, 2, x + w * 0.5, y + h * 0.6, w * 0.5);
    rg2.addColorStop(0, C('#c98a6a', g)); rg2.addColorStop(0.6, C('#9a5a42', g)); rg2.addColorStop(1, C('#6a3a2a', g));
    ctx.fillStyle = 'rgba(30,40,20,0.25)'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.88, w * 0.42, h * 0.1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = rg2; rr(x + w * 0.1, y + h * 0.2, w * 0.8, h * 0.7, w * 0.28); ctx.fill();
    ctx.strokeStyle = C('#d8a080', g, 0.8); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w * 0.25, y + h * 0.45); ctx.lineTo(x + w * 0.5, y + h * 0.55); ctx.lineTo(x + w * 0.7, y + h * 0.4); ctx.stroke();
  },
  signpost(o, x, y, w, h, g) {
    ctx.fillStyle = C('#7a543b', g); ctx.fillRect(x + w * 0.46, y - h * 0.3, w * 0.08, h * 1.2);
    ctx.fillStyle = C('#b5835d', g); ctx.beginPath(); ctx.moveTo(x - w * 0.05, y - h * 0.15); ctx.lineTo(x + w * 0.8, y - h * 0.15); ctx.lineTo(x + w * 0.8, y + h * 0.15); ctx.lineTo(x - w * 0.05, y + h * 0.15); ctx.lineTo(x - w * 0.2, y); ctx.closePath(); ctx.fill();
  },
  fallen(o, x, y, w, h, g) {
    for (let i = 0; i < 3; i++) { const yy = y + h * (0.2 + i * 0.28), a = (i - 1) * 0.15;
      ctx.save(); ctx.translate(x + w / 2, yy); ctx.rotate(a);
      const lg = ctx.createLinearGradient(0, -h * 0.12, 0, h * 0.12); lg.addColorStop(0, C('#9a6c42', g)); lg.addColorStop(1, C('#4e3220', g));
      ctx.fillStyle = lg; rr(-w * 0.55, -h * 0.12, w * 1.1, h * 0.24, h * 0.1); ctx.fill();
      ctx.fillStyle = C('#d8b88a', g); ctx.beginPath(); ctx.ellipse(w * 0.55, 0, h * 0.06, h * 0.12, 0, 0, 7); ctx.fill(); ctx.restore(); }
  },
  brokenbridge(o, x, y, w, h, g) {
    if (G.flag('bridgeBuilt')) {
      const wob = Math.sin(Date.now() / 250) * 1.5;
      ctx.fillStyle = C('#b8895f', g); ctx.fillRect(x, y + h * 0.1 + wob, w, h * 0.8);
      ctx.strokeStyle = C('#7a5432', g); ctx.lineWidth = 2;
      for (let i = 1; i < 8; i++) { ctx.beginPath(); ctx.moveTo(x + i * w / 8, y + h * 0.1 + wob); ctx.lineTo(x + i * w / 8, y + h * 0.9 + wob); ctx.stroke(); }
      ctx.fillStyle = '#555'; for (let i = 0; i < 8; i++) { circ(x + (i + 0.5) * w / 8, y + h * 0.2 + wob, 1.5); ctx.fill(); circ(x + (i + 0.5) * w / 8, y + h * 0.8 + wob, 1.5); ctx.fill(); }
      return;
    }
    ctx.fillStyle = C('#a7794f', g); ctx.fillRect(x, y + h * 0.15, w * 0.32, h * 0.7); ctx.fillRect(x + w * 0.7, y + h * 0.15, w * 0.3, h * 0.7);
    ctx.strokeStyle = C('#7a5432', g); ctx.lineWidth = 2;
    for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(x + i * w * 0.08, y + h * 0.15); ctx.lineTo(x + i * w * 0.08, y + h * 0.85); ctx.stroke(); }
    ctx.save(); ctx.translate(x + w * 0.45, y + h * 0.6); ctx.rotate(0.5); ctx.fillStyle = C('#8a6a4a', g); ctx.fillRect(-w * 0.12, -4, w * 0.24, 8); ctx.restore();
  },
  chest(o, x, y, w, h, g) {
    const open = G.flag('chestOpen');
    ctx.fillStyle = C('#7a543b', g); rr(x + w * 0.12, y + h * 0.35, w * 0.76, h * 0.5, 4); ctx.fill();
    ctx.fillStyle = C('#9a6c42', g); rr(x + w * 0.12, open ? y + h * 0.05 : y + h * 0.22, w * 0.76, h * 0.22, 6); ctx.fill();
    ctx.fillStyle = C('#e7c36a', g); ctx.fillRect(x + w * 0.45, y + h * 0.4, w * 0.1, h * 0.14);
    if (!open && Math.sin(Date.now() / 300) > 0.5) star(x + w * 0.8, y + h * 0.25, TS * 0.08, 'rgba(255,255,230,0.9)');
  },
  well(o, x, y, w, h, g) {
    ctx.fillStyle = C('#a9a39b', g); circ(x + w / 2, y + h * 0.55, w * 0.42); ctx.fill();
    ctx.fillStyle = C('#3c5a78', g); circ(x + w / 2, y + h * 0.55, w * 0.27); ctx.fill();
    ctx.fillStyle = C('#8a5a3c', g); ctx.fillRect(x + w * 0.1, y - h * 0.2, 4, h * 0.6); ctx.fillRect(x + w * 0.86, y - h * 0.2, 4, h * 0.6);
    ctx.fillStyle = C('#a0566b', g); ctx.fillRect(x + w * 0.02, y - h * 0.3, w * 0.96, h * 0.15);
  },
};

// ---------------------------------------------------------------- creatures & hero
function drawCreature(c, t) {
  const x = c.x * TS - camX, y = c.y * TS - camY;
  const s = TS;
  if (c.mode === 'hexed') {
    const wob = Math.sin(t * 2 + c.x) * 0.05;
    ctx.fillStyle = 'rgba(40,20,60,0.25)'; ctx.beginPath(); ctx.ellipse(x, y + s * 0.25, s * 0.28, s * 0.08, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#6e5a86'; ctx.beginPath(); ctx.ellipse(x, y, s * (0.27 + wob), s * (0.25 - wob), 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#8b74a6';
    for (let i = 0; i < 6; i++) { const a = i * 1.047 + t * 0.5; circ(x + Math.cos(a) * s * 0.24, y + Math.sin(a) * s * 0.21, s * 0.07); ctx.fill(); }
    ctx.strokeStyle = 'rgba(210,170,255,0.6)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, s * 0.12, t * 2, t * 2 + 4); ctx.stroke();
    ctx.fillStyle = '#e8d8ff'; circ(x - s * 0.1, y - s * 0.08, s * 0.045); ctx.fill(); circ(x + s * 0.1, y - s * 0.08, s * 0.045); ctx.fill();
    ctx.fillStyle = '#3a2a4a'; circ(x - s * 0.1, y - s * 0.07, s * 0.022); ctx.fill(); circ(x + s * 0.1, y - s * 0.07, s * 0.022); ctx.fill();
    ctx.strokeStyle = '#3a2a4a'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y + s * 0.08, s * 0.06, 3.6, 5.8); ctx.stroke();
    return;
  }
  const sp = c.def.species, f = c.face;
  ctx.save(); ctx.translate(x, y); ctx.scale(f, 1);
  if (sp === 'butterfly') {
    const flap = Math.abs(Math.sin(t * 10 + c.x));
    ctx.fillStyle = '#ffb3d9'; ctx.beginPath(); ctx.ellipse(-s * 0.1, -s * 0.05, s * 0.12 * (0.3 + flap * 0.7), s * 0.1, -0.4, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(s * 0.1, -s * 0.05, s * 0.12 * (0.3 + flap * 0.7), s * 0.1, 0.4, 0, 7); ctx.fill();
    ctx.fillStyle = '#ff8fc4'; ctx.beginPath(); ctx.ellipse(-s * 0.08, s * 0.06, s * 0.07 * (0.3 + flap * 0.7), s * 0.06, 0.3, 0, 7); ctx.fill(); ctx.beginPath(); ctx.ellipse(s * 0.08, s * 0.06, s * 0.07 * (0.3 + flap * 0.7), s * 0.06, -0.3, 0, 7); ctx.fill();
    ctx.fillStyle = '#5a4060'; rr(-s * 0.02, -s * 0.12, s * 0.04, s * 0.22, 2); ctx.fill();
  } else if (sp === 'firefly') {
    const gl = ctx.createRadialGradient(0, 0, 0, 0, 0, s * 0.35); gl.addColorStop(0, 'rgba(255,250,150,0.8)'); gl.addColorStop(1, 'rgba(255,250,150,0)');
    ctx.fillStyle = gl; circ(0, 0, s * 0.35); ctx.fill();
    ctx.fillStyle = '#5a5040'; circ(0, -s * 0.03, s * 0.05); ctx.fill(); ctx.fillStyle = '#fffaa0'; circ(0, s * 0.05, s * 0.06); ctx.fill();
  } else if (sp === 'frog') {
    const hop = Math.abs(Math.sin(c.t * 3)) * s * 0.05;
    ctx.fillStyle = '#7fd36b'; ctx.beginPath(); ctx.ellipse(0, s * 0.05 - hop, s * 0.22, s * 0.16, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffffff'; circ(-s * 0.09, -s * 0.09 - hop, s * 0.06); ctx.fill(); circ(s * 0.09, -s * 0.09 - hop, s * 0.06); ctx.fill();
    ctx.fillStyle = '#222'; circ(-s * 0.09, -s * 0.09 - hop, s * 0.03); ctx.fill(); circ(s * 0.09, -s * 0.09 - hop, s * 0.03); ctx.fill();
  } else if (sp === 'bunny') {
    const hop = Math.abs(Math.sin(c.t * 5)) * s * 0.06;
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.beginPath(); ctx.ellipse(0, s * 0.22, s * 0.2, s * 0.06, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#f4f0ea'; ctx.beginPath(); ctx.ellipse(0, s * 0.06 - hop, s * 0.2, s * 0.15, 0, 0, 7); ctx.fill();
    circ(s * 0.13, -s * 0.06 - hop, s * 0.1); ctx.fill();
    ctx.beginPath(); ctx.ellipse(s * 0.1, -s * 0.24 - hop, s * 0.035, s * 0.11, -0.2, 0, 7); ctx.fill(); ctx.beginPath(); ctx.ellipse(s * 0.17, -s * 0.23 - hop, s * 0.035, s * 0.11, 0.2, 0, 7); ctx.fill();
    ctx.fillStyle = '#f7b3c4'; circ(s * 0.22, -s * 0.05 - hop, s * 0.02); ctx.fill();
    ctx.fillStyle = '#333'; circ(s * 0.16, -s * 0.08 - hop, s * 0.018); ctx.fill();
    ctx.fillStyle = '#ffffff'; circ(-s * 0.19, s * 0.04 - hop, s * 0.05); ctx.fill();
  } else if (sp === 'bird') {
    const flap = Math.abs(Math.sin(c.t * 9 + c.x)), col = c.def.color || '#5b8fe0';
    ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(0, 0, s * 0.13, s * 0.1, 0, 0, 7); ctx.fill();
    circ(s * 0.11, -s * 0.06, s * 0.07); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.beginPath(); ctx.ellipse(-s * 0.02, -s * 0.03 - flap * s * 0.08, s * 0.1, s * 0.04 + flap * s * 0.03, -0.4, 0, 7); ctx.fill();
    ctx.fillStyle = '#f0b040'; ctx.beginPath(); ctx.moveTo(s * 0.17, -s * 0.07); ctx.lineTo(s * 0.24, -s * 0.05); ctx.lineTo(s * 0.17, -s * 0.03); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.13, -s * 0.08, s * 0.015); ctx.fill();
    ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(-s * 0.12, 0); ctx.lineTo(-s * 0.22, -s * 0.04); ctx.lineTo(-s * 0.2, s * 0.04); ctx.fill();
  } else if (sp === 'mouse') {
    const hop = Math.abs(Math.sin(c.t * 8)) * s * 0.02;
    ctx.strokeStyle = '#c99a9a'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(-s * 0.1, s * 0.05); ctx.quadraticCurveTo(-s * 0.25, s * 0.0, -s * 0.22, -s * 0.12); ctx.stroke();
    ctx.fillStyle = '#b8b0a8'; ctx.beginPath(); ctx.ellipse(0, s * 0.05 - hop, s * 0.11, s * 0.08, 0, 0, 7); ctx.fill();
    circ(s * 0.09, 0 - hop, s * 0.06); ctx.fill();
    ctx.fillStyle = '#f0c8c8'; circ(s * 0.06, -s * 0.06 - hop, s * 0.04); ctx.fill(); circ(s * 0.12, -s * 0.07 - hop, s * 0.035); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.12, -s * 0.01 - hop, s * 0.012); ctx.fill();
  } else if (sp === 'squirrel') {
    const hop = Math.abs(Math.sin(c.t * 6)) * s * 0.04;
    ctx.fillStyle = '#b8653a'; ctx.beginPath(); ctx.ellipse(-s * 0.14, -s * 0.1 - hop, s * 0.1, s * 0.2, -0.3, 0, 7); ctx.fill();
    ctx.fillStyle = '#c9773f'; ctx.beginPath(); ctx.ellipse(0, s * 0.05 - hop, s * 0.13, s * 0.11, 0, 0, 7); ctx.fill();
    circ(s * 0.1, -s * 0.06 - hop, s * 0.08); ctx.fill();
    ctx.beginPath(); ctx.moveTo(s * 0.07, -s * 0.12 - hop); ctx.lineTo(s * 0.09, -s * 0.2 - hop); ctx.lineTo(s * 0.12, -s * 0.13 - hop); ctx.fill();
    ctx.fillStyle = '#f3e2c8'; ctx.beginPath(); ctx.ellipse(s * 0.04, s * 0.08 - hop, s * 0.06, s * 0.05, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.13, -s * 0.07 - hop, s * 0.016); ctx.fill();
  } else if (sp === 'hedgehog') {
    const hop = Math.abs(Math.sin(c.t * 6)) * s * 0.02;
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(0, s * 0.18, s * 0.18, s * 0.05, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#6a5040'; ctx.beginPath(); ctx.ellipse(-s * 0.02, s * 0.04 - hop, s * 0.18, s * 0.13, 0, Math.PI, 0); ctx.lineTo(s * 0.16, s * 0.08 - hop); ctx.lineTo(-s * 0.2, s * 0.08 - hop); ctx.fill();
    ctx.strokeStyle = '#4a382c'; ctx.lineWidth = 1.5; for (let i = 0; i < 9; i++) { const a = Math.PI + i * 0.35; ctx.beginPath(); ctx.moveTo(-s * 0.02 + Math.cos(a) * s * 0.12, s * 0.04 - hop + Math.sin(a) * s * 0.09); ctx.lineTo(-s * 0.02 + Math.cos(a) * s * 0.21, s * 0.04 - hop + Math.sin(a) * s * 0.16); ctx.stroke(); }
    ctx.fillStyle = '#d8b890'; ctx.beginPath(); ctx.ellipse(s * 0.17, s * 0.04 - hop, s * 0.07, s * 0.05, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.23, s * 0.03 - hop, s * 0.018); ctx.fill(); circ(s * 0.16, s * 0.01 - hop, s * 0.012); ctx.fill();
  } else if (sp === 'goose') {
    const bob = Math.sin(c.t * 3) * s * 0.02;
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(0, s * 0.24, s * 0.22, s * 0.06, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#f6f4ee'; ctx.beginPath(); ctx.ellipse(-s * 0.02, s * 0.08, s * 0.22, s * 0.14, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#f6f4ee'; ctx.lineWidth = s * 0.08; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(s * 0.12, s * 0.02); ctx.quadraticCurveTo(s * 0.2, -s * 0.12, s * 0.14, -s * 0.24 + bob); ctx.stroke(); ctx.lineCap = 'butt';
    ctx.fillStyle = '#f6f4ee'; circ(s * 0.15, -s * 0.26 + bob, s * 0.07); ctx.fill();
    ctx.fillStyle = '#f0a030'; ctx.beginPath(); ctx.moveTo(s * 0.2, -s * 0.28 + bob); ctx.lineTo(s * 0.3, -s * 0.25 + bob); ctx.lineTo(s * 0.2, -s * 0.22 + bob); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.17, -s * 0.28 + bob, s * 0.015); ctx.fill();
    ctx.fillStyle = '#e0dcd2'; ctx.beginPath(); ctx.ellipse(-s * 0.06, s * 0.05, s * 0.12, s * 0.07, -0.2, 0, 7); ctx.fill();
  } else if (sp === 'beaver') {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(0, s * 0.22, s * 0.24, s * 0.06, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#5a4030'; ctx.beginPath(); ctx.ellipse(-s * 0.22, s * 0.14, s * 0.12, s * 0.06, -0.2, 0, 7); ctx.fill();
    ctx.fillStyle = '#8a5a36'; ctx.beginPath(); ctx.ellipse(0, s * 0.05, s * 0.2, s * 0.15, 0, 0, 7); ctx.fill();
    circ(s * 0.16, -s * 0.07, s * 0.1); ctx.fill();
    ctx.fillStyle = '#7a6a5a'; ctx.beginPath(); ctx.ellipse(s * 0.14, -s * 0.16, s * 0.1, s * 0.04, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff6e0'; ctx.fillRect(s * 0.2, -s * 0.02, s * 0.05, s * 0.05);
    ctx.fillStyle = '#222'; circ(s * 0.2, -s * 0.09, s * 0.018); ctx.fill();
  } else if (sp === 'raccoon') {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(0, s * 0.22, s * 0.22, s * 0.06, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#8a8a8a'; ctx.lineWidth = s * 0.08; ctx.beginPath(); ctx.moveTo(-s * 0.15, s * 0.08); ctx.quadraticCurveTo(-s * 0.32, 0, -s * 0.28, -s * 0.16); ctx.stroke();
    ctx.strokeStyle = '#3a3a3a'; ctx.lineWidth = s * 0.03; for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(-s * 0.26, -s * 0.02 - k * s * 0.06, s * 0.04, 0, 3); ctx.stroke(); }
    ctx.fillStyle = '#9a9a9a'; ctx.beginPath(); ctx.ellipse(0, s * 0.06, s * 0.16, s * 0.13, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#5a7a9a'; rr(-s * 0.1, -s * 0.02, s * 0.18, s * 0.14, 3); ctx.fill();
    ctx.fillStyle = '#b0b0b0'; circ(s * 0.13, -s * 0.07, s * 0.1); ctx.fill();
    ctx.fillStyle = '#2a2a2a'; ctx.beginPath(); ctx.ellipse(s * 0.15, -s * 0.08, s * 0.08, s * 0.03, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; circ(s * 0.17, -s * 0.08, s * 0.012); ctx.fill();
    ctx.fillStyle = '#b0b0b0'; ctx.beginPath(); ctx.moveTo(s * 0.06, -s * 0.13); ctx.lineTo(s * 0.08, -s * 0.21); ctx.lineTo(s * 0.12, -s * 0.15); ctx.fill();
  } else if (sp === 'badger') {
    ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.ellipse(0, s * 0.22, s * 0.25, s * 0.06, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#7a7a80'; ctx.beginPath(); ctx.ellipse(0, s * 0.06, s * 0.24, s * 0.15, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#8a5a3a'; rr(-s * 0.12, -s * 0.02, s * 0.2, s * 0.2, 4); ctx.fill();
    ctx.fillStyle = '#f2f0ea'; ctx.beginPath(); ctx.ellipse(s * 0.2, -s * 0.04, s * 0.11, s * 0.09, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#2a2a2e'; ctx.beginPath(); ctx.ellipse(s * 0.2, -s * 0.07, s * 0.035, s * 0.08, 0.1, 0, 7); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.3, -s * 0.03, s * 0.02); ctx.fill();
  } else { // chipmunk
    const hop = Math.abs(Math.sin(c.t * 7)) * s * 0.04;
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.beginPath(); ctx.ellipse(0, s * 0.2, s * 0.17, s * 0.05, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#b8743f'; ctx.beginPath(); ctx.ellipse(-s * 0.17, -s * 0.06 - hop, s * 0.06, s * 0.16, -0.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#c98a55'; ctx.beginPath(); ctx.ellipse(0, s * 0.06 - hop, s * 0.15, s * 0.12, 0, 0, 7); ctx.fill();
    circ(s * 0.11, -s * 0.04 - hop, s * 0.085); ctx.fill();
    ctx.fillStyle = '#5a3a22'; ctx.fillRect(-s * 0.08, -s * 0.02 - hop, s * 0.14, s * 0.025);
    ctx.fillStyle = '#f3e2c8'; ctx.beginPath(); ctx.ellipse(s * 0.02, s * 0.1 - hop, s * 0.08, s * 0.05, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#222'; circ(s * 0.14, -s * 0.06 - hop, s * 0.018); ctx.fill();
  }
  ctx.restore();
}
function drawHero(t) {
  const x = S.px * TS - camX, y = S.py * TS - camY, s = TS;
  const moving = joy || keys['arrowleft'] || keys['arrowright'] || keys['arrowup'] || keys['arrowdown'] || keys['a'] || keys['d'] || keys['w'] || keys['s'];
  const bob = moving && !paused ? Math.abs(Math.sin((S.walk || 0))) * s * 0.04 : 0;
  if (lightT > 0) {
    const gl = ctx.createRadialGradient(x, y, 0, x, y, s * 1.2);
    gl.addColorStop(0, 'rgba(255,240,170,0.35)'); gl.addColorStop(1, 'rgba(255,240,170,0)');
    ctx.fillStyle = gl; circ(x, y, s * 1.2); ctx.fill();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.beginPath(); ctx.ellipse(x, y + s * 0.3, s * 0.24, s * 0.07, 0, 0, 7); ctx.fill();
  ctx.save(); ctx.translate(x, y - bob); ctx.scale(S.dir, 1);
  // robe
  ctx.fillStyle = '#7b6fd6'; ctx.beginPath(); ctx.moveTo(-s * 0.22, s * 0.28); ctx.quadraticCurveTo(-s * 0.18, -s * 0.05, 0, -s * 0.08); ctx.quadraticCurveTo(s * 0.18, -s * 0.05, s * 0.22, s * 0.28); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#9a90e8'; ctx.fillRect(-s * 0.2, s * 0.2, s * 0.4, s * 0.05);
  // face
  ctx.fillStyle = '#f6d7b0'; circ(0, -s * 0.15, s * 0.14); ctx.fill();
  ctx.fillStyle = '#3a2a2a'; circ(s * 0.05, -s * 0.15, s * 0.02); ctx.fill();
  ctx.fillStyle = '#f2a0a0'; circ(s * 0.08, -s * 0.1, s * 0.025); ctx.fill();
  // hat
  ctx.fillStyle = '#5b4fb6'; ctx.beginPath(); ctx.ellipse(0, -s * 0.24, s * 0.22, s * 0.06, 0, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.moveTo(-s * 0.13, -s * 0.25); ctx.lineTo(-s * 0.05, -s * 0.62); ctx.lineTo(s * 0.13, -s * 0.25); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffd34d'; star(-s * 0.02, -s * 0.38, s * 0.05, '#ffd34d');
  // book on hip once found
  if (G.flag('bookFound')) { ctx.fillStyle = '#8a4a3c'; rr(-s * 0.26, s * 0.02, s * 0.12, s * 0.15, 2); ctx.fill(); ctx.fillStyle = '#ffd34d'; ctx.fillRect(-s * 0.21, s * 0.05, s * 0.02, s * 0.09); }
  ctx.restore();
  if (seeker) {
    ctx.fillStyle = 'rgba(190,230,255,0.9)'; circ(x + Math.cos(seeker.t * 3.2) * s * 0.3, y - s * 0.1 + Math.sin(seeker.t * 3.2) * s * 0.15, s * 0.1); ctx.fill();
  }
}

// ================================================================ title / start
function startGame(fresh) {
  if (fresh) {
    S = newState();
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { }
  } else {
    S = Object.assign(newState(), loadSave());
  }
  // repair chain state from a save made mid-sequence
  if (S.flags.chainChip) { S.flags.chipsInHollow = true; if (!S.clues.find(c => c.id === 'chipmunks')) S.clues.push({ id: 'chipmunks', text: CLUES.chipmunks, done: false }); }
  S.given = S.given || {}; S.cut = S.cut || {}; S.visited = S.visited || {}; S.shelf = S.shelf || []; S.crys = S.crys || {}; S.veins = S.veins || {}; S.soft = S.soft || {}; S.mineSkill = S.mineSkill || 0; S.oreBin = S.oreBin || 0;
  S.boulders = S.boulders || { b0: { map: 'crossroads', x: 14, y: 18 }, b1: { map: 'crossroads', x: 16, y: 18 }, b2: { map: 'crossroads', x: 15, y: 20 } };
  if (!S.booksRead) S.booksRead = Object.assign({}, S.booksSeen);
  if (S.map === 'keep' && !S.keepTurned) { S.px = 16.2; S.py = 15; }
  if (S.map === 'keepyard' && !S.keepTurned) { S.px = 20.5; S.py = 3; } S.keepTurned = true;
  for (const z of allZones()) if (typeof S.zones[z.id] !== 'number') S.zones[z.id] = z.id === 'library' ? 0 : 1;
  S.booksSeen = S.booksSeen || {}; S.puz = S.puz || {}; S.statues = S.statues || {};
  if (S.gifts) { if (S.gifts.r1) S.given.honeycake = true; if (S.gifts.r2) S.given.dew = true; if (S.gifts.r3) S.given.button = true; }
  for (const k in S.zones) zoneDisp[k] = S.zones[k];
  rebuildSolids(); spawnCreatures();
  $('title').classList.add('hide');
  started = true; hudCache = '';
  audioInit();
  if (fresh) {
    say(['You wake up in your little hut.',
      'Everything is... gray. The quilt, the walls, even the light through the window.',
      'Something glows faintly, up on the high shelf.',
      '(Slide your finger anywhere on the screen to walk. When you are close to something, a button appears. Tap it to look or use.)']);
  } else toast('Welcome back to Hexwood');
  save();
}
$('btnNew').addEventListener('click', () => {
  if (loadSave() && !confirm('Start a new game? Your saved game will be replaced.')) return;
  startGame(true);
});
$('btnCont').addEventListener('click', () => startGame(false));
if (!loadSave()) $('btnCont').style.display = 'none';
$('ver').textContent = VERSION;

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
requestAnimationFrame(frame);
