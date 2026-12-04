#!/usr/bin/env node
/**
 * NeoVie Multi — serveur WebSocket (port 8766)
 *
 * Lancer :  node multi-server.js
 * Client :  ouvrir index-futur-multi.html via live-server (:8765) ou fichier
 *           WS par défaut : ws://127.0.0.1:8766
 *
 * Protocole (JSON) :
 *   C→S  join          { type, name, color, room? }
 *   C→S  state         { type, x, y, facing, angle, mountedVehicleId }
 *   C→S  vehicle       { type, id, action: mount|dismount|drive, x, y, angle, parked? }
 *   C→S  ping          { type }
 *   S→C  welcome       { type, id, room, players[], vehicles[] }
 *   S→C  peer_join     { type, player }
 *   S→C  peer_leave    { type, id }
 *   S→C  peer_state    { type, id, x, y, facing, angle, mountedVehicleId }
 *   S→C  vehicle_sync  { type, vehicles[] }   // lambos montables uniquement
 *   S→C  roster        { type, players[] }
 *   S→C  error         { type, message }
 *   S→C  pong          { type, t }
 */

"use strict";

const http = require("http");
const { WebSocketServer } = require("ws");
const crypto = require("crypto");

const PORT = Number(process.env.NEOVIE_MULTI_PORT || 8766);
const HOST = process.env.NEOVIE_MULTI_HOST || "0.0.0.0";
const DEFAULT_ROOM = "neovie";
const COLORS = [
  "#00f0ff", "#ff2bd6", "#b8ff3c", "#ffc14a",
  "#7a6cff", "#ff7a3c", "#3dd6c6", "#ff4d6d",
];

/** Positions initiales alignées sur le spawn desktop (fleet indices 10–11). */
const DEFAULT_LAMBOS = [
  {
    id: "veh-10",
    kind: "lambo",
    model: "huracan",
    label: "Lambo Neon",
    color: "#b8ff3c",
    accent: "#ffffff",
    x: 0,
    y: 0,
    angle: Math.PI,
    parked: false,
    drivenBy: null,
  },
  {
    id: "veh-11",
    kind: "lambo",
    model: "aventador",
    label: "Lambo Pulse",
    color: "#ff2bd6",
    accent: "#ffe08a",
    x: 0,
    y: 0,
    angle: Math.PI / 2,
    parked: false,
    drivenBy: null,
  },
];

/** @type {Map<string, { id: string, players: Map<string, object>, vehicles: Map<string, object> }>} */
const rooms = new Map();

function uid() {
  return crypto.randomBytes(4).toString("hex");
}

function clampName(name) {
  const n = String(name || "").trim().slice(0, 16);
  return n || "Joueur";
}

function pickColor(preferred, used) {
  if (preferred && /^#[0-9a-fA-F]{6}$/.test(preferred) && !used.has(preferred.toLowerCase())) {
    return preferred;
  }
  for (const c of COLORS) {
    if (!used.has(c.toLowerCase())) return c;
  }
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function getRoom(name) {
  const key = String(name || DEFAULT_ROOM).slice(0, 32) || DEFAULT_ROOM;
  let room = rooms.get(key);
  if (!room) {
    const vehicles = new Map();
    for (const v of DEFAULT_LAMBOS) {
      vehicles.set(v.id, { ...v, seeded: false });
    }
    room = { id: key, players: new Map(), vehicles };
    rooms.set(key, room);
  }
  return room;
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    color: p.color,
    x: p.x,
    y: p.y,
    facing: p.facing,
    angle: p.angle,
    mountedVehicleId: p.mountedVehicleId,
  };
}

function publicVehicle(v) {
  return {
    id: v.id,
    kind: v.kind,
    model: v.model,
    label: v.label,
    color: v.color,
    accent: v.accent,
    x: v.x,
    y: v.y,
    angle: v.angle,
    parked: !!v.parked,
    drivenBy: v.drivenBy,
    seeded: !!v.seeded,
  };
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcast(room, obj, exceptId) {
  const raw = JSON.stringify(obj);
  for (const p of room.players.values()) {
    if (exceptId && p.id === exceptId) continue;
    if (p.ws.readyState === 1) p.ws.send(raw);
  }
}

function roster(room) {
  return [...room.players.values()].map(publicPlayer);
}

function vehiclesList(room) {
  return [...room.vehicles.values()].map(publicVehicle);
}

function seedVehiclesFromClient(room, list) {
  if (!Array.isArray(list)) return;
  for (const incoming of list) {
    if (!incoming || !incoming.id) continue;
    const cur = room.vehicles.get(incoming.id);
    if (!cur) continue;
    if (cur.seeded || cur.drivenBy || cur.parked) continue;
    if (Number.isFinite(incoming.x)) cur.x = incoming.x;
    if (Number.isFinite(incoming.y)) cur.y = incoming.y;
    if (Number.isFinite(incoming.angle)) cur.angle = incoming.angle;
    cur.seeded = true;
  }
}

function releaseVehiclesOf(room, playerId) {
  let changed = false;
  for (const v of room.vehicles.values()) {
    if (v.drivenBy === playerId) {
      v.drivenBy = null;
      v.parked = true;
      changed = true;
    }
  }
  return changed;
}

function handleJoin(ws, msg) {
  if (ws._playerId) {
    send(ws, { type: "error", message: "Déjà connecté." });
    return;
  }
  const room = getRoom(msg.room || DEFAULT_ROOM);
  const usedColors = new Set(
    [...room.players.values()].map((p) => String(p.color).toLowerCase())
  );
  const id = uid();
  const player = {
    id,
    ws,
    roomId: room.id,
    name: clampName(msg.name),
    color: pickColor(msg.color, usedColors),
    x: Number.isFinite(msg.x) ? msg.x : 8 * 40,
    y: Number.isFinite(msg.y) ? msg.y : 10 * 40,
    facing: Number.isFinite(msg.facing) ? msg.facing : 2,
    angle: Number.isFinite(msg.angle) ? msg.angle : Math.PI / 2,
    mountedVehicleId: null,
  };
  // Premier client peut seed les positions Lambo issues du spawn local
  if (msg.vehicles) seedVehiclesFromClient(room, msg.vehicles);
  room.players.set(id, player);
  ws._playerId = id;
  ws._roomId = room.id;

  send(ws, {
    type: "welcome",
    id,
    room: room.id,
    players: roster(room),
    vehicles: vehiclesList(room),
  });
  broadcast(room, { type: "peer_join", player: publicPlayer(player) }, id);
  broadcast(room, { type: "roster", players: roster(room) });
  console.log(`[join] ${player.name} (${id}) → room ${room.id} · ${room.players.size} joueur(s)`);
}

function handleState(ws, msg) {
  const room = rooms.get(ws._roomId);
  const player = room && room.players.get(ws._playerId);
  if (!player) return;
  if (Number.isFinite(msg.x)) player.x = msg.x;
  if (Number.isFinite(msg.y)) player.y = msg.y;
  if (Number.isFinite(msg.facing)) player.facing = msg.facing;
  if (Number.isFinite(msg.angle)) player.angle = msg.angle;

  const mid = msg.mountedVehicleId || null;
  if (mid !== player.mountedVehicleId) {
    // ne pas autoriser un montage silencieux via state — seulement via vehicle
    if (!mid) {
      // descente implicite déjà gérée côté vehicle ; sync miroir
      player.mountedVehicleId = null;
    }
  }

  if (player.mountedVehicleId) {
    const v = room.vehicles.get(player.mountedVehicleId);
    if (v && v.drivenBy === player.id) {
      v.x = player.x;
      v.y = player.y;
      if (Number.isFinite(player.angle)) v.angle = player.angle;
      v.parked = false;
    }
  }

  broadcast(
    room,
    {
      type: "peer_state",
      id: player.id,
      x: player.x,
      y: player.y,
      facing: player.facing,
      angle: player.angle,
      mountedVehicleId: player.mountedVehicleId,
    },
    player.id
  );
}

function handleVehicle(ws, msg) {
  const room = rooms.get(ws._roomId);
  const player = room && room.players.get(ws._playerId);
  if (!player || !msg.id) return;
  const v = room.vehicles.get(msg.id);
  if (!v) {
    send(ws, { type: "error", message: "Véhicule inconnu." });
    return;
  }
  const action = String(msg.action || "");

  if (action === "mount") {
    if (v.drivenBy && v.drivenBy !== player.id) {
      send(ws, { type: "error", message: "Cette Lambo est déjà prise." });
      send(ws, { type: "vehicle_sync", vehicles: vehiclesList(room) });
      return;
    }
    // libérer une éventuelle autre voiture
    if (player.mountedVehicleId && player.mountedVehicleId !== v.id) {
      const prev = room.vehicles.get(player.mountedVehicleId);
      if (prev && prev.drivenBy === player.id) {
        prev.drivenBy = null;
        prev.parked = true;
      }
    }
    v.drivenBy = player.id;
    v.parked = false;
    if (Number.isFinite(msg.x)) v.x = msg.x;
    if (Number.isFinite(msg.y)) v.y = msg.y;
    if (Number.isFinite(msg.angle)) v.angle = msg.angle;
    player.mountedVehicleId = v.id;
    player.x = v.x;
    player.y = v.y;
  } else if (action === "dismount") {
    if (v.drivenBy !== player.id) {
      send(ws, { type: "vehicle_sync", vehicles: vehiclesList(room) });
      return;
    }
    if (Number.isFinite(msg.x)) v.x = msg.x;
    if (Number.isFinite(msg.y)) v.y = msg.y;
    if (Number.isFinite(msg.angle)) v.angle = msg.angle;
    v.drivenBy = null;
    v.parked = true;
    player.mountedVehicleId = null;
  } else if (action === "drive") {
    if (v.drivenBy !== player.id) return;
    if (Number.isFinite(msg.x)) v.x = msg.x;
    if (Number.isFinite(msg.y)) v.y = msg.y;
    if (Number.isFinite(msg.angle)) v.angle = msg.angle;
    v.parked = false;
  } else if (action === "seed") {
    seedVehiclesFromClient(room, [msg]);
  } else {
    return;
  }

  broadcast(room, { type: "vehicle_sync", vehicles: vehiclesList(room) });
}

function handleDisconnect(ws) {
  const room = rooms.get(ws._roomId);
  const id = ws._playerId;
  if (!room || !id) return;
  const player = room.players.get(id);
  room.players.delete(id);
  const freed = releaseVehiclesOf(room, id);
  broadcast(room, { type: "peer_leave", id });
  broadcast(room, { type: "roster", players: roster(room) });
  if (freed) broadcast(room, { type: "vehicle_sync", vehicles: vehiclesList(room) });
  console.log(`[leave] ${player ? player.name : id} · room ${room.id} · ${room.players.size} restant(s)`);
  if (room.players.size === 0) {
    // reset véhicules pour la prochaine session
    rooms.delete(room.id);
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, port: PORT }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(
    "NeoVie Multi WS — connecte-toi en WebSocket.\n" +
      "Client : index-futur-multi.html (HTTP :8765) → ws://host:" + PORT + "\n"
  );
});

const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  ws._playerId = null;
  ws._roomId = null;
  ws.on("message", (buf) => {
    let msg;
    try {
      msg = JSON.parse(String(buf));
    } catch {
      send(ws, { type: "error", message: "JSON invalide." });
      return;
    }
    if (!msg || typeof msg.type !== "string") return;
    try {
      if (msg.type === "join") handleJoin(ws, msg);
      else if (msg.type === "state") handleState(ws, msg);
      else if (msg.type === "vehicle") handleVehicle(ws, msg);
      else if (msg.type === "ping") send(ws, { type: "pong", t: Date.now() });
    } catch (err) {
      console.error("[err]", err);
      send(ws, { type: "error", message: "Erreur serveur." });
    }
  });
  ws.on("close", () => handleDisconnect(ws));
  ws.on("error", () => handleDisconnect(ws));
});

server.listen(PORT, HOST, () => {
  console.log(`NeoVie Multi WS sur ws://${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${PORT}`);
  console.log(`Health : http://127.0.0.1:${PORT}/health`);
});
