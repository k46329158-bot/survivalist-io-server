const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS_PER_ROOM = 30;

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
let nextId = 1;

function getRoomBuildings(r) {
  if (!roomBuildings.has(r)) roomBuildings.set(r, { cabins: new Array(), structures: new Array() });
  return roomBuildings.get(r);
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
    hp: 100, maxHp: 100, skin: '#f5cba7', helmet: 'none', eq: 'fists',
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
        ws.send(JSON.stringify({ type: 'welcome', id: p.id }));
      } else if (msg.type === 'update') {
        Object.assign(p, {
          x: msg.x, y: msg.y, angle: msg.angle,
          hp: msg.hp, maxHp: msg.maxHp,
          skin: msg.skin, helmet: msg.helmet, eq: msg.eq,
          attacking: Boolean(msg.attacking), blocking: Boolean(msg.blocking)
        });
      } else if (msg.type === 'mob_hit_relay') {
        broadcastToRoom(p.room, { type: 'mob_hit_relay', uid: msg.uid, dmg: msg.dmg });
      } else if (msg.type === 'mobs_sync') {
        if (Array.isArray(msg.mobs)) roomMobs.set(p.room, msg.mobs);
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

setInterval(() => {
  const now = Date.now();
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
          skin: other.skin, helmet: other.helmet, eq: other.eq,
          attacking: other.attacking, blocking: other.blocking,
          relation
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
      buildings: getRoomBuildings(me.room),
      mobs: roomMobs.get(me.room) || null
    }));
  }
}, 50);

server.listen(PORT, () => console.log('Servidor Survivalist.io (Construcciones + Clanes + Diplomacia) en puerto ' + PORT));
