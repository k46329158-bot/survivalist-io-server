const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS_PER_ROOM = 30;
const MAP_SIZE = 10000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  const counts = {};
  for (const p of clients.values()) counts[p.room] = (counts[p.room] || 0) + 1;
  res.end(JSON.stringify({ status: 'ok', maxPerRoom: MAX_PLAYERS_PER_ROOM, rooms: counts }));
});

const wss = new WebSocketServer({ server });
const clients = new Map();
const wars = new Array();
const roomAnimals = new Map();
const roomBuildings = new Map(); // roomId -> { cabins: [], structures: [] }
function getRoomBuildings(r) { if (!roomBuildings.has(r)) roomBuildings.set(r, { cabins: [], structures: [] }); return roomBuildings.get(r); } // roomId -> array de animales sincronizados
let nextId = 1;
let nextMobId = 1;

function createSeededRandom(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function() {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

function getRoomAnimals(roomId) {
  if (roomAnimals.has(roomId)) return roomAnimals.get(roomId);
  const rng = createSeededRandom('survivalist-animals-' + roomId);
  const list = new Array();

  for (let i = 0; i < 85; i++) {
    const nearCenter = i < 14;
    const r = rng();
    let type = 'rabbit', hp = 30, speed = 4.4, radius = 18, meat = 1, dmg = 0;
    if (r < 0.15) { type = 'wolf'; hp = 75; speed = 4.7; radius = 24; meat = 2; dmg = 16; }
    else if (r < 0.45) { type = 'boar'; hp = 85; speed = 3.5; radius = 26; meat = 3; dmg = 12; }
    const ax = nearCenter ? (MAP_SIZE / 2) + (rng() - 0.5) * 1600 : rng() * (MAP_SIZE - 400) + 200;
    const ay = nearCenter ? (MAP_SIZE / 2) + (rng() - 0.5) * 1600 : rng() * (MAP_SIZE - 400) + 200;
    list.push({
      id: nextMobId++,
      x: Math.max(150, Math.min(MAP_SIZE - 150, ax)),
      y: Math.max(150, Math.min(MAP_SIZE - 150, ay)),
      type, hp, maxHp: hp, speed, radius, meat, dmg,
      angle: rng() * Math.PI * 2,
      wanderTimer: rng() * 120,
      aggro: (type === 'wolf'),
      attackCooldown: 0,
      stunTimer: 0,
      isMoving: false,
      isFlying: false,
      flyTimer: 0
    });
  }

  // Fauna del desierto (X > 6500)
  for (let i = 0; i < 32; i++) {
    const dx = 6550 + rng() * (MAP_SIZE - 6800);
    const dy = 300 + rng() * (MAP_SIZE - 600);
    const r = rng();
    let type = 'vulture', hp = 35, speed = 5.6, radius = 18, meat = 1, dmg = 0;
    if (r < 0.35) { type = 'scorpion'; hp = 140; speed = 3.8; radius = 26; meat = 3; dmg = 18; }
    else if (r < 0.68) { type = 'leopard'; hp = 115; speed = 5.4; radius = 24; meat = 3; dmg = 22; }
    list.push({
      id: nextMobId++, x: dx, y: dy, type, hp, maxHp: hp, speed, radius, meat, dmg,
      angle: rng() * Math.PI * 2, wanderTimer: 70, aggro: (type !== 'vulture'),
      attackCooldown: 0, stunTimer: 0, isMoving: false, isFlying: false, flyTimer: 0
    });
  }

  roomAnimals.set(roomId, list);
  return list;
}

function getRoomCount(roomId) {
  let count = 0;
  for (const p of clients.values()) if (p.room === roomId) count++;
  return count;
}

function getPartyKey(p) {
  return p.clan ? ('clan:' + p.clan) : ('player:' + p.id);
}

function getWarBetween(p1, p2) {
  if (!p1 || !p2 || p1.room !== p2.room) return null;
  if (p1.clan && p1.clan === p2.clan) return null;
  const k1 = getPartyKey(p1), k2 = getPartyKey(p2);
  if (k1 === k2) return null;
  for (let i = 0; i < wars.length; i++) {
    const w = wars[i];
    if (w.room === p1.room && ((w.partyA === k1 && w.partyB === k2) || (w.partyA === k2 && w.partyB === k1))) return w;
  }
  return null;
}

function broadcastToRoom(roomId, payload) {
  const raw = JSON.stringify(payload);
  for (const [ws, p] of clients.entries()) {
    if (ws.readyState === 1 && p.room === roomId) ws.send(raw);
  }
}

wss.on('connection', (ws) => {
  const id = nextId++;
  clients.set(ws, {
    id, room: 'sa', roomName: 'Sudamérica',
    name: 'Superviviente', clan: '',
    x: 5000, y: 5000, angle: 0,
    hp: 100, maxHp: 100, skin: '#f5cba7', helmet: 'none', eq: 'fists'
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      const p = clients.get(ws);
      if (!p) return;

      if (msg.type === 'join') {
        const targetRoom = String(msg.room || 'sa').slice(0, 32);
        if (getRoomCount(targetRoom) >= MAX_PLAYERS_PER_ROOM) {
          ws.send(JSON.stringify({ type: 'full', max: MAX_PLAYERS_PER_ROOM }));
          ws.close();
          return;
        }
        p.room = targetRoom;
        p.roomName = String(msg.roomName || targetRoom).slice(0, 24);
        p.name = String(msg.name || 'Superviviente').slice(0, 16);
        p.skin = msg.skin || '#f5cba7';
        p.helmet = msg.helmet || 'none';
        getRoomAnimals(p.room);
        ws.send(JSON.stringify({ type: 'welcome', id: p.id }));
      } else if (msg.type === 'update') {
        Object.assign(p, {
          x: msg.x, y: msg.y, angle: msg.angle,
          hp: msg.hp, maxHp: msg.maxHp,
          skin: msg.skin, helmet: msg.helmet, eq: msg.eq, attacking: msg.attacking, blocking: msg.blocking
        });
      } else if (msg.type === 'place_building') {
        const b = getRoomBuildings(p.room);
        if (msg.kind === 'cabin') b.cabins.push(msg.data);
        else b.structures.push(msg.data);
      } else if (msg.type === 'update_building') {
        const b = getRoomBuildings(p.room);
        if (msg.kind === 'cabin' && b.cabins[msg.idx]) Object.assign(b.cabins[msg.idx], msg.data);
        else if (msg.kind === 'structure' && b.structures[msg.idx]) Object.assign(b.structures[msg.idx], msg.data);
      } else if (msg.type === 'mob_hit') {
        const list = getRoomAnimals(p.room);
        for (let i = list.length - 1; i >= 0; i--) {
          const m = list[i];
          if (m.id === msg.mobId) {
            m.hp -= (msg.dmg || 10);
            m.x += Math.cos(p.angle) * 16;
            m.y += Math.sin(p.angle) * 16;
            if (m.type === 'boar') m.aggro = true;
            if (msg.stun) m.stunTimer = msg.stun;
            if (m.hp <= 0) {
              list.splice(i, 1);
              ws.send(JSON.stringify({ type: 'mob_killed', meat: m.meat, mobType: m.type, x: m.x, y: m.y }));
              // Reaparecer un animal nuevo lejos
              const rx = Math.random() * (MAP_SIZE - 400) + 200;
              const ry = Math.random() * (MAP_SIZE - 400) + 200;
              list.push({
                id: nextMobId++, x: rx, y: ry, type: m.type, hp: m.maxHp, maxHp: m.maxHp,
                speed: m.speed, radius: m.radius, meat: m.meat, dmg: m.dmg,
                angle: Math.random() * Math.PI * 2, wanderTimer: 90, aggro: (m.type === 'wolf' || m.type === 'scorpion' || m.type === 'leopard'),
                attackCooldown: 0, stunTimer: 0, isMoving: false, isFlying: false, flyTimer: 0
              });
            }
            break;
          }
        }
      } else if (msg.type === 'create_clan') {
        const clanName = String(msg.clan || '').trim().slice(0, 16);
        if (clanName) {
          p.clan = clanName;
          broadcastToRoom(p.room, { type: 'chat', name: '🛡️ Sistema', text: p.name + ' fundó el clan [' + clanName + ']' });
        }
      } else if (msg.type === 'invite_clan') {
        if (!p.clan) return;
        for (const [otherWs, otherP] of clients.entries()) {
          if (otherP.id === msg.targetId && otherP.room === p.room && otherWs.readyState === 1) {
            otherWs.send(JSON.stringify({ type: 'clan_invite', fromId: p.id, fromName: p.name, clan: p.clan }));
          }
        }
      } else if (msg.type === 'accept_clan') {
        const clanName = String(msg.clan || '').trim().slice(0, 16);
        if (clanName) {
          p.clan = clanName;
          broadcastToRoom(p.room, { type: 'chat', name: '🛡️ Sistema', text: p.name + ' se unió al clan [' + clanName + ']' });
        }
      } else if (msg.type === 'declare_war') {
        for (const [otherWs, targetP] of clients.entries()) {
          if (otherP.id === msg.targetId && targetP.room === p.room) {
            if (getWarBetween(p, targetP)) return;
            const kA = getPartyKey(p), kB = getPartyKey(targetP);
            const labelA = p.clan ? ('[' + p.clan + ']') : p.name;
            const labelB = targetP.clan ? ('[' + targetP.clan + ']') : targetP.name;
            const activeTime = Date.now() + 20000;
            wars.push({ room: p.room, partyA: kA, partyB: kB, labelA, labelB, activeTime });
            broadcastToRoom(p.room, { type: 'war_declared', partyA: kA, partyB: kB, labelA, labelB, activeTime });
            break;
          }
        }
      } else if (msg.type === 'pvp_hit') {
        for (const [otherWs, targetP] of clients.entries()) {
          if (targetP.id === msg.targetId && targetP.room === p.room && otherWs.readyState === 1) {
            const w = getWarBetween(p, targetP);
            if (w && Date.now() >= w.activeTime) {
              otherWs.send(JSON.stringify({ type: 'take_pvp_dmg', dmg: msg.dmg || 15, fromName: p.name }));
            }
          }
        }
      } else if (msg.type === 'chat') {
        const out = JSON.stringify({ type: 'chat', name: p.name, text: String(msg.text || '').slice(0, 80) });
        for (const [otherWs, otherP] of clients.entries()) {
          if (otherWs !== ws && otherWs.readyState === 1 && otherP.room === p.room) otherWs.send(out);
        }
      }
    } catch (e) {}
  });

  ws.on('close', () => clients.delete(ws));
});

// Simular movimiento de los animales en el servidor y enviar estado sincronizado a cada sala
setInterval(() => {
  const now = Date.now();
  const activeRooms = new Set();
  for (const p of clients.values()) activeRooms.add(p.room);

  for (const roomId of activeRooms) {
    const mobs = getRoomAnimals(roomId);
    const playersInRoom = new Array();
    for (const [ws, p] of clients.entries()) if (p.room === roomId && p.hp > 0) playersInRoom.push({ ws, p });

    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      if (m.attackCooldown > 0) m.attackCooldown--;
      if (m.stunTimer > 0) { m.stunTimer--; continue; }

      // Buscar jugador más cercano en la sala
      let nearest = null, minD = 99999;
      for (let j = 0; j < playersInRoom.length; j++) {
        const cand = playersInRoom[j];
        const d = Math.hypot(cand.p.x - m.x, cand.p.y - m.y);
        if (d < minD) { minD = d; nearest = cand; }
      }

      m.isMoving = false;
      if (m.type === 'vulture' || m.type === 'duck') {
        if (m.flyTimer > 0) {
          m.flyTimer--; m.isFlying = true;
          m.x += Math.cos(m.angle) * (m.speed * 1.35);
          m.y += Math.sin(m.angle) * (m.speed * 1.35);
          m.isMoving = true;
        } else {
          m.isFlying = false;
          if (nearest && minD < 210) {
            m.angle = Math.atan2(m.y - nearest.p.y, m.x - nearest.p.x);
            m.flyTimer = 110; m.isFlying = true;
          }
        }
      } else if (nearest && m.type === 'rabbit' && minD < 220) {
        m.angle = Math.atan2(m.y - nearest.p.y, m.x - nearest.p.x);
        m.x += Math.cos(m.angle) * m.speed;
        m.y += Math.sin(m.angle) * m.speed;
        m.isMoving = true;
      } else if (nearest && m.aggro && minD < 370) {
        m.angle = Math.atan2(nearest.p.y - m.y, nearest.p.x - m.x);
        if (minD > 26 + m.radius + 8) {
          m.x += Math.cos(m.angle) * m.speed;
          m.y += Math.sin(m.angle) * m.speed;
          m.isMoving = true;
        } else if (m.attackCooldown <= 0 && nearest.ws.readyState === 1) {
          m.attackCooldown = 65;
          nearest.ws.send(JSON.stringify({ type: 'mob_attack_you', mobId: m.id, mobType: m.type, dmg: m.dmg }));
        }
      } else {
        m.wanderTimer--;
        if (m.wanderTimer <= 0) {
          m.wanderTimer = 90 + Math.random() * 140;
          m.angle += (Math.random() - 0.5) * 2.5;
        }
        if (m.wanderTimer > 45) {
          m.x += Math.cos(m.angle) * (m.speed * 0.4);
          m.y += Math.sin(m.angle) * (m.speed * 0.4);
          m.isMoving = true;
        }
      }
      m.x = Math.max(100, Math.min(MAP_SIZE - 100, m.x));
      m.y = Math.max(100, Math.min(MAP_SIZE - 100, m.y));
    }
  }

  for (const [ws, me] of clients.entries()) {
    if (ws.readyState !== 1) continue;
    const peers = new Array();
    for (const [otherWs, other] of clients.entries()) {
      if (otherWs !== ws && other.room === me.room) {
        const w = getWarBetween(me, other);
        let relation = 'neutral';
        if (me.clan && me.clan === other.clan) relation = 'ally';
        else if (w) relation = now >= w.activeTime ? 'war_active' : 'war_pending';
        peers.push({
          id: other.id, name: other.name, clan: other.clan,
          x: other.x, y: other.y, angle: other.angle,
          hp: other.hp, maxHp: other.maxHp,
          skin: other.skin, helmet: other.helmet, eq: other.eq, attacking: other.attacking, blocking: other.blocking,
          relation
        });
      }
    }

    // Enviar solo animales cercanos al jugador (radio 1600px) para máximo rendimiento
    const allMobs = getRoomAnimals(me.room);
    const nearbyMobs = new Array();
    for (let i = 0; i < allMobs.length; i++) {
      const m = allMobs[i];
      if (Math.abs(m.x - me.x) < 1600 && Math.abs(m.y - me.y) < 1600) {
        nearbyMobs.push({
          id: m.id, x: Math.round(m.x), y: Math.round(m.y),
          angle: Number(m.angle.toFixed(2)), type: m.type,
          hp: m.hp, maxHp: m.maxHp, radius: m.radius, meat: m.meat, dmg: m.dmg,
          stunTimer: m.stunTimer, isMoving: m.isMoving, isFlying: m.isFlying
        });
      }
    }

    ws.send(JSON.stringify({
      type: 'state',
      myId: me.id,
      myClan: me.clan,
      roomCount: peers.length + 1,
      maxPlayers: MAX_PLAYERS_PER_ROOM,
      players: peers,
      mobs: nearbyMobs,
      buildings: getRoomBuildings(me.room)
    }));
  }
}, 50);

server.listen(PORT, () => console.log('Servidor Survivalist.io (Mobs Sincronizados + 30 cupos + Clanes) en puerto ' + PORT));

function gracefulShutdown() {
  const alertMsg = JSON.stringify({
    type: 'server_shutdown',
    reason: 'El servidor se detuvo por una actualización o mantenimiento. Tu nombre y nivel han sido guardados.'
  });
  for (const [ws] of clients.entries()) {
    if (ws.readyState === 1) ws.send(alertMsg);
  }
  setTimeout(() => process.exit(0), 150);
}
process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
