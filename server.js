const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS_PER_ROOM = 30;
const MAP_SIZE = 10000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify({ status: 'ok' }));
});

const wss = new WebSocketServer({ server });
const clients = new Map();
const wars = [];
const roomBuildings = new Map();
const roomMobs = new Map();
let nextId = 1;
let nextMobId = 1;

function getRoomBuildings(r) {
  if (!roomBuildings.has(r)) roomBuildings.set(r, { cabins: [], structures: [] });
  return roomBuildings.get(r);
}

function getRoomMobs(roomId) {
  if (roomMobs.has(roomId)) return roomMobs.get(roomId);
  const mobs = [];
  for (let i = 0; i < 80; i++) {
    const near = i < 15;
    const r = Math.random();
    let type = 'rabbit', hp = 30, speed = 4, radius = 18, meat = 1, dmg = 0;
    if (r < 0.2) { type = 'wolf'; hp = 75; speed = 4.5; radius = 24; meat = 2; dmg = 16; }
    else if (r < 0.5) { type = 'boar'; hp = 85; speed = 3.5; radius = 26; meat = 3; dmg = 12; }
    mobs.push({
      id: nextMobId++,
      x: near ? 5000 + (Math.random() - 0.5) * 1200 : Math.random() * 9000 + 500,
      y: near ? 5000 + (Math.random() - 0.5) * 1200 : Math.random() * 9000 + 500,
      type, hp, maxHp: hp, speed, radius, meat, dmg,
      angle: Math.random() * Math.PI * 2, timer: 60, aggro: (type === 'wolf'), cd: 0, moving: false
    });
  }
  roomMobs.set(roomId, mobs);
  return mobs;
}

function broadcast(roomId, payload, exclude = null) {
  const raw = JSON.stringify(payload);
  for (const [ws, p] of clients.entries()) {
    if (ws !== exclude && ws.readyState === 1 && p.room === roomId) ws.send(raw);
  }
}

wss.on('connection', (ws) => {
  const id = nextId++;
  clients.set(ws, { id, room: 'sa', name: 'Superviviente', clan: '', x: 5000, y: 5000, angle: 0, hp: 100, maxHp: 100, skin: '#f5cba7', helmet: 'none', eq: 'fists', attacking: false, blocking: false });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      const p = clients.get(ws);
      if (!p) return;

      if (msg.type === 'join') {
        p.room = String(msg.room || 'sa').slice(0, 32);
        p.name = String(msg.name || 'Superviviente').slice(0, 16);
        p.skin = msg.skin || '#f5cba7';
        p.helmet = msg.helmet || 'none';
        getRoomMobs(p.room);
        ws.send(JSON.stringify({ type: 'welcome', id: p.id }));
      } else if (msg.type === 'update') {
        Object.assign(p, { x: msg.x, y: msg.y, angle: msg.angle, hp: msg.hp, maxHp: msg.maxHp, skin: msg.skin, helmet: msg.helmet, eq: msg.eq, attacking: Boolean(msg.attacking), blocking: Boolean(msg.blocking) });
      } else if (msg.type === 'hit_mob') {
        const mobs = getRoomMobs(p.room);
        for (let i = mobs.length - 1; i >= 0; i--) {
          const m = mobs[i];
          if (m.id === msg.id) {
            m.hp -= (msg.dmg || 15);
            m.x += Math.cos(p.angle) * 20;
            m.y += Math.sin(p.angle) * 20;
            if (m.type === 'boar') m.aggro = true;
            if (m.hp <= 0) {
              mobs.splice(i, 1);
              ws.send(JSON.stringify({ type: 'reward', meat: m.meat }));
              mobs.push({ id: nextMobId++, x: Math.random() * 9000 + 500, y: Math.random() * 9000 + 500, type: m.type, hp: m.maxHp, maxHp: m.maxHp, speed: m.speed, radius: m.radius, meat: m.meat, dmg: m.dmg, angle: 0, timer: 60, aggro: (m.type === 'wolf'), cd: 0, moving: false });
            }
            break;
          }
        }
      } else if (msg.type === 'place_building') {
        const b = getRoomBuildings(p.room);
        if (msg.kind === 'cabin') b.cabins.push(msg.data); else b.structures.push(msg.data);
      } else if (msg.type === 'update_building') {
        const b = getRoomBuildings(p.room);
        if (msg.kind === 'cabin' && b.cabins[msg.idx]) Object.assign(b.cabins[msg.idx], msg.data);
        else if (msg.kind === 'structure' && b.structures[msg.idx]) Object.assign(b.structures[msg.idx], msg.data);
      } else if (msg.type === 'create_clan') {
        p.clan = String(msg.clan || '').trim().slice(0, 16);
      } else if (msg.type === 'invite_clan' && p.clan) {
        for (const [ows, op] of clients.entries()) if (op.id === msg.targetId && op.room === p.room) ows.send(JSON.stringify({ type: 'clan_invite', fromId: p.id, fromName: p.name, clan: p.clan }));
      } else if (msg.type === 'accept_clan') {
        p.clan = String(msg.clan || '').trim().slice(0, 16);
      } else if (msg.type === 'declare_war') {
        for (const [ows, tp] of clients.entries()) {
          if (tp.id === msg.targetId && tp.room === p.room) {
            const kA = p.clan ? 'clan:' + p.clan : 'player:' + p.id;
            const kB = tp.clan ? 'clan:' + tp.clan : 'player:' + tp.id;
            const activeTime = Date.now() + 20000;
            wars.push({ room: p.room, partyA: kA, partyB: kB, activeTime });
            broadcast(p.room, { type: 'war_declared', labelA: p.clan || p.name, labelB: tp.clan || tp.name, activeTime });
            break;
          }
        }
      } else if (msg.type === 'pvp_hit') {
        for (const [ows, tp] of clients.entries()) if (tp.id === msg.targetId && tp.room === p.room) ows.send(JSON.stringify({ type: 'take_pvp_dmg', dmg: msg.dmg || 15, fromName: p.name }));
      } else if (msg.type === 'chat') {
        broadcast(p.room, { type: 'chat', name: p.name, text: String(msg.text || '').slice(0, 80) }, ws);
      }
    } catch (e) {}
  });

  ws.on('close', () => clients.delete(ws));
});

setInterval(() => {
  const now = Date.now();
  const rooms = new Set();
  for (const p of clients.values()) rooms.add(p.room);

  for (const r of rooms) {
    const mobs = getRoomMobs(r);
    const players = [];
    for (const [ws, p] of clients.entries()) if (p.room === r && p.hp > 0) players.push({ ws, p });

    for (const m of mobs) {
      if (m.cd > 0) m.cd--;
      let near = null, minD = 99999;
      for (const pl of players) {
        const d = Math.hypot(pl.p.x - m.x, pl.p.y - m.y);
        if (d < minD) { minD = d; near = pl; }
      }
      m.moving = false;
      if (near && m.type === 'rabbit' && minD < 200) {
        m.angle = Math.atan2(m.y - near.p.y, m.x - near.p.x);
        m.x += Math.cos(m.angle) * (m.speed * 2.3); m.y += Math.sin(m.angle) * (m.speed * 2.3); m.moving = true;
      } else if (near && m.aggro && minD < 350) {
        m.angle = Math.atan2(near.p.y - m.y, near.p.x - m.x);
        if (minD > 35 + m.radius) {
          m.x += Math.cos(m.angle) * (m.speed * 2.3); m.y += Math.sin(m.angle) * (m.speed * 2.3); m.moving = true;
        } else if (m.cd <= 0 && near.ws.readyState === 1) {
          m.cd = 60;
          near.ws.send(JSON.stringify({ type: 'mob_dmg', dmg: m.dmg }));
        }
      } else {
        m.timer--;
        if (m.timer <= 0) { m.timer = 80 + Math.random() * 100; m.angle += (Math.random() - 0.5) * 2; }
        if (m.timer > 40) { m.x += Math.cos(m.angle) * (m.speed * 0.95); m.y += Math.sin(m.angle) * (m.speed * 0.95); m.moving = true; }
      }
      m.x = Math.max(100, Math.min(9900, m.x)); m.y = Math.max(100, Math.min(9900, m.y));
    }
  }

  for (const [ws, me] of clients.entries()) {
    if (ws.readyState !== 1) continue;
    const peers = [];
    for (const [ows, o] of clients.entries()) {
      if (ows !== ws && o.room === me.room) {
        let rel = 'neutral';
        if (me.clan && me.clan === o.clan) rel = 'ally';
        else {
          const k1 = me.clan ? 'clan:' + me.clan : 'player:' + me.id;
          const k2 = o.clan ? 'clan:' + o.clan : 'player:' + o.id;
          const w = wars.find(x => x.room === me.room && ((x.partyA === k1 && x.partyB === k2) || (x.partyA === k2 && x.partyB === k1)));
          if (w) rel = now >= w.activeTime ? 'war_active' : 'war_pending';
        }
        peers.push({ id: o.id, name: o.name, clan: o.clan, x: o.x, y: o.y, angle: o.angle, hp: o.hp, maxHp: o.maxHp, skin: o.skin, helmet: o.helmet, eq: o.eq, attacking: o.attacking, blocking: o.blocking, relation: rel });
      }
    }
    const nearbyMobs = getRoomMobs(me.room).filter(m => Math.abs(m.x - me.x) < 1500 && Math.abs(m.y - me.y) < 1500).map(m => ({ id: m.id, x: Math.round(m.x), y: Math.round(m.y), angle: Number(m.angle.toFixed(2)), type: m.type, hp: m.hp, maxHp: m.maxHp, radius: m.radius, moving: m.moving }));
    ws.send(JSON.stringify({ type: 'state', myId: me.id, roomCount: peers.length + 1, maxPlayers: MAX_PLAYERS_PER_ROOM, players: peers, buildings: getRoomBuildings(me.room), mobs: nearbyMobs }));
  }
}, 50);

server.listen(PORT, () => console.log('Servidor listo en puerto ' + PORT));
