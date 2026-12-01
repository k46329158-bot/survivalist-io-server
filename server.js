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
const roomBuildings = new Map();
const roomMobs = new Map();
const processedHitIds = new Set();
let nextId = 1;
let nextMobId = 1;

function getRoomBuildings(r) {
  if (!roomBuildings.has(r)) roomBuildings.set(r, { cabins: new Array(), structures: new Array() });
  return roomBuildings.get(r);
}

function initRoomMobs(roomId) {
  if (roomMobs.has(roomId)) return roomMobs.get(roomId);
  const list = new Array();
  for (let i = 0; i < 95; i++) {
    const nearCenter = i < 18;
    const r = Math.random();
    let type = 'rabbit', hp = 30, speed = 4.2, radius = 18, meat = 1, dmg = 0;
    if (r < 0.18) { type = 'wolf'; hp = 75; speed = 4.6, radius = 24; meat = 2; dmg = 16; }
    else if (r < 0.48) { type = 'boar'; hp = 85; speed = 3.5; radius = 26; meat = 3; dmg = 12; }
    const ax = nearCenter ? (MAP_SIZE / 2) + (Math.random() - 0.5) * 1400 : Math.random() * (MAP_SIZE - 400) + 200;
    const ay = nearCenter ? (MAP_SIZE / 2) + (Math.random() - 0.5) * 1400 : Math.random() * (MAP_SIZE - 400) + 200;
    list.push({
      id: nextMobId++, x: ax, y: ay, type, hp, maxHp: hp, speed, radius, meat, dmg,
      angle: Math.random() * Math.PI * 2, wanderTimer: 80, aggro: (type === 'wolf'),
      cooldown: 0, isMoving: false, dead: false
    });
  }
  for (let i = 0; i < 30; i++) {
    const dx = 6550 + Math.random() * (MAP_SIZE - 6800);
    const dy = 300 + Math.random() * (MAP_SIZE - 600);
    const r = Math.random();
    let type = 'vulture', hp = 35, speed = 5.4, radius = 18, meat = 1, dmg = 0;
    if (r < 0.35) { type = 'scorpion'; hp = 140; speed = 3.8; radius = 26; meat = 3; dmg = 18; }
    else if (r < 0.68) { type = 'leopard'; hp = 115; speed = 5.2; radius = 24; meat = 3; dmg = 22; }
    list.push({
      id: nextMobId++, x: dx, y: dy, type, hp, maxHp: hp, speed, radius, meat, dmg,
      angle: Math.random() * Math.PI * 2, wanderTimer: 80, aggro: (type !== 'vulture'),
      cooldown: 0, isMoving: false, dead: false
    });
  }
  roomMobs.set(roomId, list);
  return list;
}

function getRoomCount(roomId) {
  let count = 0;
  for (const p of clients.values()) if (p.room === roomId) count++;
  return count;
}

function getPartyKey(p) { return p.clan ? ('clan:' + p.clan) : ('player:' + p.id); }

function getWarBetween(p1, p2) {
  if (!p1 || !p2 || p1.room !== p2.room || (p1.clan && p1.clan === p2.clan)) return null;
  const k1 = getPartyKey(p1), k2 = getPartyKey(p2);
  if (k1 === k2) return null;
  for (let i = 0; i < wars.length; i++) {
    const w = wars[i];
    if (w.room === p1.room && ((w.partyA === k1 && w.partyB === k2) || (w.partyA === k2 && w.partyB === k1))) return w;
  }
  return null;
}

function broadcastToRoom(roomId, payload, excludeWs = null) {
  const raw = JSON.stringify(payload);
  for (const [ws, p] of clients.entries()) {
    if (ws !== excludeWs && ws.readyState === 1 && p.room === roomId) ws.send(raw);
  }
}

wss.on('connection', (ws) => {
  const id = nextId++;
  clients.set(ws, {
    id, room: 'sa', roomName: 'Sudamérica', name: 'Superviviente', clan: '',
    x: 5000, y: 5000, angle: 0, hp: 100, maxHp: 100, skin: '#f5cba7', helmet: 'none', eq: 'fists',
    attacking: false, blocking: false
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
        initRoomMobs(p.room);
        ws.send(JSON.stringify({ type: 'welcome', id: p.id }));
      } else if (msg.type === 'update') {
        Object.assign(p, {
          x: msg.x, y: msg.y, angle: msg.angle, hp: msg.hp, maxHp: msg.maxHp,
          skin: msg.skin, helmet: msg.helmet, eq: msg.eq,
          attacking: Boolean(msg.attacking), blocking: Boolean(msg.blocking)
        });
      } else if (msg.type === 'hit_mob') {
        if (!msg.hitId || processedHitIds.has(msg.hitId)) return;
        processedHitIds.add(msg.hitId);
        if (processedHitIds.size > 500) processedHitIds.delete(processedHitIds.values().next().value);

        const mobs = initRoomMobs(p.room);
        for (let i = mobs.length - 1; i >= 0; i--) {
          const m = mobs[i];
          if (m.id === msg.id && !m.dead) {
            m.hp -= (msg.dmg || 15);
            m.x += Math.cos(p.angle) * 18;
            m.y += Math.sin(p.angle) * 18;
            if (m.type === 'boar') m.aggro = true;
            if (m.hp <= 0) {
              m.dead = true;
              mobs.splice(i, 1);
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'mob_reward', meat: m.meat, rewardId: msg.hitId }));
              }
              mobs.push({
                id: nextMobId++, x: Math.random() * (MAP_SIZE - 400) + 200, y: Math.random() * (MAP_SIZE - 400) + 200,
                type: m.type, hp: m.maxHp, maxHp: m.maxHp, speed: m.speed, radius: m.radius, meat: m.meat, dmg: m.dmg,
                angle: Math.random() * Math.PI * 2, wanderTimer: 80, aggro: (m.type === 'wolf' || m.type === 'scorpion' || m.type === 'leopard'),
                cooldown: 0, isMoving: false, dead: false
              });
            }
            break;
          }
        }
      } else if (msg.type === 'place_building') {
        const b = getRoomBuildings(p.room);
        if (msg.kind === 'cabin') b.cabins.push(msg.data);
        else b.structures.push(msg.data);
      } else if (msg.type === 'update_building') {
        const b = getRoomBuildings(p.room);
        if (msg.kind === 'cabin' && b.cabins[msg.idx]) Object.assign(b.cabins[msg.idx], msg.data);
        else if (msg.kind === 'structure' && b.structures[msg.idx]) Object.assign(b.structures[msg.idx], msg.data);
      } else if (msg.type === 'create_clan') {
        const clanName = String(msg.clan || '').trim().slice(0, 16);
        if (clanName) { p.clan = clanName; broadcastToRoom(p.room, { type: 'chat', name: '🛡️ Sistema', text: p.name + ' fundó el clan [' + clanName + ']' }); }
      } else if (msg.type === 'invite_clan') {
        if (!p.clan) return;
        for (const [otherWs, otherP] of clients.entries()) {
          if (otherP.id === msg.targetId && otherP.room === p.room && otherWs.readyState === 1) {
            otherWs.send(JSON.stringify({ type: 'clan_invite', fromId: p.id, fromName: p.name, clan: p.clan }));
          }
        }
      } else if (msg.type === 'accept_clan') {
        const clanName = String(msg.clan || '').trim().slice(0, 16);
        if (clanName) { p.clan = clanName; broadcastToRoom(p.room, { type: 'chat', name: '🛡️ Sistema', text: p.name + ' se unió al clan [' + clanName + ']' }); }
      } else if (msg.type === 'declare_war') {
        for (const [otherWs, targetP] of clients.entries()) {
          if (otherP.id === msg.targetId && targetP.room === p.room && !getWarBetween(p, targetP)) {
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
            if (w && Date.now() >= w.activeTime) otherWs.send(JSON.stringify({ type: 'take_pvp_dmg', dmg: msg.dmg || 15, fromName: p.name }));
          }
        }
      } else if (msg.type === 'chat') {
        broadcastToRoom(p.room, { type: 'chat', name: p.name, text: String(msg.text || '').slice(0, 80) }, ws);
      }
    } catch (e) {}
  });

  ws.on('close', () => clients.delete(ws));
});

setInterval(() => {
  const now = Date.now();
  const activeRooms = new Set();
  for (const p of clients.values()) activeRooms.add(p.room);

  for (const roomId of activeRooms) {
    const mobs = initRoomMobs(roomId);
    const playersInRoom = new Array();
    for (const [ws, p] of clients.entries()) if (p.room === roomId && p.hp > 0) playersInRoom.push({ ws, p });

    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      if (m.cooldown > 0) m.cooldown--;

      let nearest = null, minD = 99999;
      for (let j = 0; j < playersInRoom.length; j++) {
        const cand = playersInRoom[j];
        const d = Math.hypot(cand.p.x - m.x, cand.p.y - m.y);
        if (d < minD) { minD = d; nearest = cand; }
      }

      m.isMoving = false;
      if (nearest && (m.type === 'rabbit' || m.type === 'vulture') && minD < 220) {
        m.angle = Math.atan2(m.y - nearest.p.y, m.x - nearest.p.x);
        m.x += Math.cos(m.angle) * m.speed;
        m.y += Math.sin(m.angle) * m.speed;
        m.isMoving = true;
      } else if (nearest && m.aggro && minD < 360) {
        m.angle = Math.atan2(nearest.p.y - m.y, nearest.p.x - m.x);
        if (minD > 26 + m.radius + 10) {
          m.x += Math.cos(m.angle) * m.speed;
          m.y += Math.sin(m.angle) * m.speed;
          m.isMoving = true;
        } else if (m.cooldown <= 0 && nearest.ws.readyState === 1) {
          m.cooldown = 60;
          nearest.ws.send(JSON.stringify({ type: 'mob_dmg', dmg: m.dmg || 12 }));
        }
      } else {
        m.wanderTimer--;
        if (m.wanderTimer <= 0) { m.wanderTimer = 80 + Math.random() * 120; m.angle += (Math.random() - 0.5) * 2.5; }
        if (m.wanderTimer > 40) { m.x += Math.cos(m.angle) * (m.speed * 0.4); m.y += Math.sin(m.angle) * (m.speed * 0.4); m.isMoving = true; }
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
          id: other.id, name: other.name, clan: other.clan, x: other.x, y: other.y, angle: other.angle,
          hp: other.hp, maxHp: other.maxHp, skin: other.skin, helmet: other.helmet, eq: other.eq,
          attacking: other.attacking, blocking: other.blocking, relation
        });
      }
    }

    const allMobs = initRoomMobs(me.room);
    const nearby = new Array();
    for (let i = 0; i < allMobs.length; i++) {
      const m = allMobs[i];
      if (Math.abs(m.x - me.x) < 1500 && Math.abs(m.y - me.y) < 1500) {
        nearby.push({ id: m.id, x: Math.round(m.x), y: Math.round(m.y), angle: Number(m.angle.toFixed(2)), type: m.type, hp: m.hp, maxHp: m.maxHp, radius: m.radius, isMoving: m.isMoving });
      }
    }

    ws.send(JSON.stringify({
      type: 'state', myId: me.id, myClan: me.clan,
      roomCount: peers.length + 1, maxPlayers: MAX_PLAYERS_PER_ROOM,
      players: peers, buildings: getRoomBuildings(me.room), mobs: nearby
    }));
  }
}, 50);

server.listen(PORT, () => console.log('Servidor Survivalist.io (Estado Único Sin Errores) en puerto ' + PORT));
