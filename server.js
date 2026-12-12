require("dotenv").config();
const crypto = require("node:crypto");
const express = require("express");
const fs = require("node:fs");
const http = require("http");
const os = require("node:os");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
app.set("trust proxy", 1);
const io = new Server(server, {
  pingInterval: 15000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6
});

const MAX_PEOPLE = 2;
const MAX_MESSAGE_LEN = 5000;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB
const ROOM_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours idle expiry
const UPLOAD_ROOT = path.join(os.tmpdir(), "ldr-birthday-audio");

const DEFAULT_BIRTHDAY_MESSAGE = [
  "Happy Birthday, my Guriiiii ❤️",
  "",
  "Even though we are miles apart, I wanted to create a little world where we could celebrate together.",
  "",
  "I wish I could be right there beside you, holding your hand, watching you smile and celebrating every little moment.",
  "",
  "Until I can do that in person, I hope this little surprise makes you feel as special as you truly are.",
  "",
  "You deserve all the happiness in this universe.",
  "",
  "With lots of love,",
  "Your Guriiiiii ❤️"
].join("\n");

const ALLOWED_AUDIO_MIME_TO_EXT = new Map([
  ["audio/mpeg", "mp3"],
  ["audio/mp3", "mp3"],
  ["audio/wav", "wav"],
  ["audio/x-wav", "wav"],
  ["audio/wave", "wav"],
  ["audio/ogg", "ogg"],
  ["audio/mp4", "m4a"],
  ["audio/x-m4a", "m4a"],
  ["audio/aac", "aac"],
  ["audio/webm", "webm"]
]);
const ALLOWED_AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "aac", "webm"]);

fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) => res.json({ ok: true, service: "LDR Birthday Experience" }));

app.get("/config", (_req, res) => {
  const stunUrls = String(process.env.STUN_URL || "")
    .split(",")
    .map(x => x.trim())
    .filter(Boolean);
  const iceServers = [
    {
      urls: stunUrls.length
        ? stunUrls
        : ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"]
    }
  ];
  const turnUrls = String(process.env.TURN_URL || process.env.TURN_URLS || "")
    .split(",")
    .map(x => x.trim())
    .filter(Boolean);
  const turnUsername = process.env.TURN_USERNAME || "";
  const turnCredential = process.env.TURN_CREDENTIAL || process.env.TURN_PASSWORD || "";
  const hasTurn = Boolean(turnUrls.length && turnUsername && turnCredential);
  if (hasTurn) {
    iceServers.push({
      urls: turnUrls,
      username: turnUsername,
      credential: turnCredential
    });
  }
  res.set("Cache-Control", "no-store");
  res.json({ iceServers, hasTurn });
});

const rooms = new Map(); // room -> Map<socketId, { socketId, participantId, name, isHost }>
const roomStates = new Map(); // room -> persistent state object

function cleanRoom(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 32);
}

function cleanName(value, fallback = "") {
  const cleaned = String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  return cleaned || fallback;
}

function cleanParticipantId(value) {
  const cleaned = String(value || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned.length >= 8 ? cleaned : "";
}

function sanitizeMessage(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, MAX_MESSAGE_LEN);
}

function sanitizeFilename(value) {
  const base = path.basename(String(value || "birthday-song.mp3"));
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").trim().slice(0, 90);
  return cleaned || "birthday-song.mp3";
}

function tokensEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getOrCreateRoomState(room) {
  let state = roomStates.get(room);
  if (!state) {
    state = {
      room,
      hostToken: crypto.randomBytes(24).toString("hex"),
      hostClaimed: false,
      hostName: "",
      herName: "Guriiiii",
      message: DEFAULT_BIRTHDAY_MESSAGE,
      messageUpdatedAt: Date.now(),
      cake: { hasBlown: false, hasCut: false },
      music: null,
      lastActiveAt: Date.now()
    };
    roomStates.set(room, state);
  }
  state.lastActiveAt = Date.now();
  return state;
}

function deleteRoomAudioFiles(room) {
  const dir = path.join(UPLOAD_ROOT, room);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function deleteRoomState(room) {
  roomStates.delete(room);
  deleteRoomAudioFiles(room);
}

function buildPublicMusicSnapshot(room, state) {
  if (!state?.music) return null;
  return {
    id: state.music.id,
    filename: state.music.filename,
    audioUrl: `/api/rooms/${encodeURIComponent(room)}/music?token=${encodeURIComponent(state.music.accessToken)}&v=${encodeURIComponent(state.music.id)}`,
    playing: state.music.playing,
    position: state.music.position,
    duration: state.music.duration || 0,
    updatedAt: state.music.updatedAt,
    serverTime: Date.now(),
    hostName: state.hostName
  };
}

function buildPublicRoomState(room, state) {
  return {
    room,
    hasHost: state.hostClaimed,
    hostName: state.hostName,
    herName: state.herName,
    message: state.message,
    messageUpdatedAt: state.messageUpdatedAt,
    cake: { ...state.cake },
    music: buildPublicMusicSnapshot(room, state)
  };
}

// Check room state (without leaking hostToken)
app.get("/api/rooms/:room/state", (req, res) => {
  const room = cleanRoom(req.params.room);
  if (!room || room.length < 4) return res.status(400).json({ error: "Invalid room code." });
  const existing = roomStates.get(room);
  res.set("Cache-Control", "no-store");
  if (!existing) {
    return res.json({
      room,
      exists: false,
      hasHost: false,
      hostName: "",
      herName: "Guriiiii",
      message: DEFAULT_BIRTHDAY_MESSAGE,
      cake: { hasBlown: false, hasCut: false },
      music: null
    });
  }
  existing.lastActiveAt = Date.now();
  return res.json({ exists: true, ...buildPublicRoomState(room, existing) });
});

// Host saves or updates the personal birthday message before or during a session
app.post("/api/rooms/:room/message", (req, res) => {
  const room = cleanRoom(req.params.room);
  if (!room || room.length < 4) return res.status(400).json({ error: "Please enter a valid room code (at least 4 characters)." });

  const existing = roomStates.get(room);
  const providedToken = req.get("x-host-token") || req.body?.hostToken || "";

  if (existing && existing.hostClaimed && !tokensEqual(providedToken, existing.hostToken)) {
    return res.status(403).json({ error: "Only the room host can edit the birthday message." });
  }

  const state = getOrCreateRoomState(room);
  const message = sanitizeMessage(req.body?.message);
  if (!message) return res.status(400).json({ error: "Please write a birthday message before saving." });

  state.hostClaimed = true;
  const submittedHostName = cleanName(req.body?.hostName);
  if (submittedHostName) state.hostName = submittedHostName;
  state.herName = cleanName(req.body?.herName, state.herName);
  state.message = message;
  state.messageUpdatedAt = Date.now();

  io.to(room).emit("room-message", {
    message: state.message,
    hostName: state.hostName,
    herName: state.herName,
    updatedAt: state.messageUpdatedAt
  });

  res.json({
    ok: true,
    hostToken: state.hostToken,
    ...buildPublicRoomState(room, state)
  });
});

// Host uploads a room-scoped audio file
app.post(
  "/api/rooms/:room/music",
  express.raw({ type: ["audio/*", "application/octet-stream"], limit: MAX_AUDIO_BYTES }),
  (req, res) => {
    const room = cleanRoom(req.params.room);
    if (!room || room.length < 4) return res.status(400).json({ error: "Invalid room code." });

    const state = roomStates.get(room);
    const providedToken = req.get("x-host-token") || "";
    if (!state || !tokensEqual(providedToken, state.hostToken)) {
      return res.status(403).json({ error: "Only the room host can upload shared music." });
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: "Please select a valid audio file." });
    }
    if (req.body.length > MAX_AUDIO_BYTES) {
      return res.status(413).json({ error: "Audio file is too large (maximum 15 MB)." });
    }

    let rawName = "birthday-song.mp3";
    try {
      rawName = decodeURIComponent(req.get("x-file-name") || rawName);
    } catch {}
    const filename = sanitizeFilename(rawName);
    const rawMime = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const extFromName = path.extname(filename).replace(".", "").toLowerCase();
    const extFromMime = ALLOWED_AUDIO_MIME_TO_EXT.get(rawMime);

    if (!extFromMime && !ALLOWED_AUDIO_EXTS.has(extFromName)) {
      return res.status(415).json({ error: "Unsupported audio format. Please choose an MP3, WAV, OGG, M4A, AAC, or WebM audio file." });
    }

    const ext = extFromMime || extFromName || "mp3";
    const mimeType = extFromMime ? rawMime : `audio/${ext === "mp3" ? "mpeg" : ext === "m4a" ? "mp4" : ext}`;

    const roomDir = path.join(UPLOAD_ROOT, room);
    fs.mkdirSync(roomDir, { recursive: true });
    if (state.music?.filePath) {
      try { fs.unlinkSync(state.music.filePath); } catch {}
    }

    const songId = crypto.randomBytes(8).toString("hex");
    const accessToken = crypto.randomBytes(24).toString("hex");
    const filePath = path.join(roomDir, `${songId}.${ext}`);
    fs.writeFileSync(filePath, req.body);

    state.music = {
      id: songId,
      filename,
      mimeType,
      filePath,
      size: req.body.length,
      accessToken,
      playing: false,
      position: 0,
      duration: 0,
      updatedAt: Date.now()
    };
    state.lastActiveAt = Date.now();

    const snapshot = buildPublicMusicSnapshot(room, state);
    io.to(room).emit("music-state", { ...snapshot, action: "loaded", senderName: state.hostName });
    res.json({ ok: true, music: snapshot });
  }
);

// Serve room-scoped audio securely with Range support (required for seeking)
app.get("/api/rooms/:room/music", (req, res) => {
  const room = cleanRoom(req.params.room);
  const state = roomStates.get(room);
  const token = String(req.query.token || "");
  if (!state || !state.music || !tokensEqual(token, state.music.accessToken)) {
    return res.status(403).json({ error: "Audio is not available for this room." });
  }
  if (!fs.existsSync(state.music.filePath)) {
    return res.status(404).json({ error: "Audio file not found." });
  }
  state.lastActiveAt = Date.now();
  res.setHeader("Content-Type", state.music.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(state.music.filePath);
});

// Express payload-too-large handler for audio uploads
app.use((err, _req, res, next) => {
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ error: "Audio file is too large (maximum 15 MB)." });
  }
  return next(err);
});

function leaveCurrentRoom(socket) {
  const room = socket.data.room;
  if (!room || !rooms.has(room)) {
    socket.data.room = null;
    return;
  }
  const members = rooms.get(room);
  members.delete(socket.id);
  socket.leave(room);
  socket.data.room = null;
  socket.to(room).emit("peer-left", { peerId: socket.id });
  if (!members.size) {
    rooms.delete(room);
    const state = roomStates.get(room);
    if (state) state.lastActiveAt = Date.now();
  } else {
    io.to(room).emit("room-count", members.size);
  }
}

io.on("connection", socket => {
  socket.on("join-room", ({ room: rawRoom, name, participantId: rawPid, role, hostToken, herName } = {}) => {
    const room = cleanRoom(rawRoom);
    if (!room || room.length < 4) return socket.emit("room-error", "Please enter a valid room code (at least 4 characters).");

    const participantName = cleanName(name);
    if (!participantName) {
      return socket.emit("room-error", "Please enter your name before joining.");
    }

    if (socket.data.room && socket.data.room !== room) leaveCurrentRoom(socket);

    const members = rooms.get(room) || new Map();
    const participantId = cleanParticipantId(rawPid);

    // If the same browser session refreshed/reconnected before pingTimeout, replace its stale socket cleanly.
    if (participantId) {
      for (const [existingId, member] of members.entries()) {
        if (member.participantId === participantId && existingId !== socket.id) {
          const oldSocket = io.sockets.sockets.get(existingId);
          if (oldSocket) {
            leaveCurrentRoom(oldSocket);
            oldSocket.disconnect(true);
          } else {
            members.delete(existingId);
          }
        }
      }
    }

    if (!members.has(socket.id) && members.size >= MAX_PEOPLE) {
      return socket.emit("room-error", "This private room already has two people.");
    }

    const state = getOrCreateRoomState(room);
    let isHost = false;
    if (tokensEqual(hostToken, state.hostToken)) {
      isHost = true;
      state.hostClaimed = true;
    } else if (!state.hostClaimed && role !== "recipient") {
      isHost = true;
      state.hostClaimed = true;
    }

    if (isHost) {
      state.hostName = participantName;
      if (herName) state.herName = cleanName(herName, state.herName);
    }

    const alreadyMember = members.has(socket.id);
    members.set(socket.id, {
      socketId: socket.id,
      participantId,
      name: participantName,
      isHost
    });
    rooms.set(room, members);
    socket.join(room);
    socket.data.room = room;
    socket.data.name = participantName;
    socket.data.participantId = participantId;
    socket.data.isHost = isHost;

    const otherPeers = [...members.values()].filter(p => p.socketId !== socket.id);
    const otherPeer = otherPeers[0] || null;
    socket.emit("room-joined", {
      room,
      peers: otherPeers.length,
      peerId: otherPeer ? otherPeer.socketId : null,
      peerName: otherPeer ? otherPeer.name : "",
      peerIsHost: otherPeer ? otherPeer.isHost : false,
      selfId: socket.id,
      selfName: participantName,
      isHost,
      hostToken: isHost ? state.hostToken : null,
      roomState: buildPublicRoomState(room, state)
    });

    if (!alreadyMember) {
      socket.to(room).emit("peer-joined", { peerId: socket.id, name: participantName, isHost });
      io.to(room).emit("room-count", members.size);
    }
  });

  socket.on("update-message", ({ message: rawMsg } = {}) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || !rooms.get(room).has(socket.id)) return;
    if (!socket.data.isHost) return socket.emit("room-error", "Only the room host can edit the birthday message.");
    const state = roomStates.get(room);
    if (!state) return;
    const message = sanitizeMessage(rawMsg);
    if (!message) return;
    state.message = message;
    state.messageUpdatedAt = Date.now();
    state.lastActiveAt = Date.now();
    io.to(room).emit("room-message", {
      message: state.message,
      hostName: state.hostName,
      herName: state.herName,
      updatedAt: state.messageUpdatedAt
    });
  });

  socket.on("music-control", ({ action, position, duration } = {}) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || !rooms.get(room).has(socket.id)) return;
    if (!socket.data.isHost) return;
    const state = roomStates.get(room);
    if (!state || !state.music) return;

    const pos = Number.isFinite(Number(position)) ? Math.max(0, Number(position)) : state.music.position;
    if (Number.isFinite(Number(duration)) && Number(duration) > 0) {
      state.music.duration = Number(duration);
    }

    if (action === "play" || action === "resume") {
      state.music.playing = true;
      state.music.position = pos;
      state.music.updatedAt = Date.now();
    } else if (action === "pause") {
      state.music.playing = false;
      state.music.position = pos;
      state.music.updatedAt = Date.now();
    } else if (action === "seek") {
      state.music.position = pos;
      state.music.updatedAt = Date.now();
    } else {
      return;
    }

    state.lastActiveAt = Date.now();
    io.to(room).emit("music-state", {
      ...buildPublicMusicSnapshot(room, state),
      action,
      senderName: socket.data.name
    });
  });

  socket.on("candle-blown", () => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || !rooms.get(room).has(socket.id)) return;
    const state = roomStates.get(room);
    if (!state) return;
    if (state.cake.hasBlown) return;
    state.cake.hasBlown = true;
    state.lastActiveAt = Date.now();
    socket.to(room).emit("candle-blown", {
      from: socket.id,
      senderName: socket.data.name
    });
  });

  socket.on("celebration", payload => {
    const room = socket.data.room;
    if (!room || !rooms.has(room) || !rooms.get(room).has(socket.id)) return;
    const data = payload && typeof payload === "object" ? payload : {};
    const state = roomStates.get(room);
    if (state) {
      state.lastActiveAt = Date.now();
      if (data.type === "blow") state.cake.hasBlown = true;
      if (data.type === "cut") {
        state.cake.hasBlown = true;
        state.cake.hasCut = true;
      }
    }
    socket.to(room).emit("celebration", {
      ...data,
      from: socket.id,
      senderName: socket.data.name
    });
  });

  ["webrtc-offer", "webrtc-answer", "webrtc-ice", "media-state", "call-leave", "call-join"].forEach(event => {
    socket.on(event, payload => {
      const room = socket.data.room;
      if (!room || !rooms.has(room) || !rooms.get(room).has(socket.id)) return;
      const data = payload && typeof payload === "object" ? payload : {};
      socket.to(room).emit(event, { ...data, from: socket.id, senderName: socket.data.name });
    });
  });

  socket.on("leave-room", () => leaveCurrentRoom(socket));
  socket.on("disconnect", () => leaveCurrentRoom(socket));
});

// Clean up expired empty rooms & temporary audio files
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [room, state] of roomStates.entries()) {
    const members = rooms.get(room);
    if ((!members || members.size === 0) && now - state.lastActiveAt > ROOM_TTL_MS) {
      deleteRoomState(room);
    }
  }
}, 5 * 60 * 1000);
cleanupTimer.unref();

function cleanupAllUploads() {
  try { fs.rmSync(UPLOAD_ROOT, { recursive: true, force: true }); } catch {}
}
process.on("exit", cleanupAllUploads);
process.on("SIGINT", () => { cleanupAllUploads(); process.exit(0); });
process.on("SIGTERM", () => { cleanupAllUploads(); process.exit(0); });

const port = Number(process.env.PORT || 3000);
server.listen(port, "0.0.0.0", () => console.log(`Birthday experience running on http://localhost:${port}`));
