const $ = id => document.getElementById(id);
const socket = io();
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

let room = "", myName = "", peerName = "", herName = "Guriiiii", hostDisplayName = "", peerId = null;
let selectedRole = "host", isHost = true, hostToken = "";
let roomMessage = DEFAULT_BIRTHDAY_MESSAGE, welcomeMessageDirty = false;
let localStream = null, remoteStream = null, peerConnection = null;
let cameraOn = false, micOn = false;
let joined = false, callActive = true, peerInCall = false;
let isRequestingMedia = false, remoteCameraOn = null;
let makingOffer = false, ignoreOffer = false, negotiationQueued = false, isHandlingRemoteOffer = false, isSyncingTracks = false;
let pendingIceCandidates = [];
let hasTurnConfigured = false, iceRestartAttempted = false, iceRestartTimer = 0;
let hasCut = false, hasBlown = false, toastTimer, bannerTimer, hugTimer;
let currentMusicSync = null, loadedAudioUrl = "", isSeekingMusic = false;
const remoteVideo = $("remoteVideo"), localVideo = $("localVideo");
const birthdayAudio = $("birthdayAudio");
const rtcConfigFallback = {
  iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }],
  iceCandidatePoolSize: 4,
  bundlePolicy: "max-bundle"
};
let rtcConfig = rtcConfigFallback;

function toast(message) {
  $("toast").textContent = message; $("toast").classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3200);
}
function makeRoom() { return "LOVE-" + Math.random().toString(36).slice(2, 7).toUpperCase(); }
function normalizeRoom(val) { return String(val || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 32); }
function sanitizeName(val) {
  return String(val || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}
function getOrCreateParticipantId() {
  try {
    let pid = sessionStorage.getItem("ldrParticipantId");
    if (!pid || pid.length < 8) {
      pid = typeof crypto?.randomUUID === "function"
        ? crypto.randomUUID()
        : `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
      sessionStorage.setItem("ldrParticipantId", pid);
    }
    return pid;
  } catch {
    return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
}
function getSavedSelfName(code) {
  try {
    return sanitizeName((code && sessionStorage.getItem(`ldrSelfName:${code}`)) || sessionStorage.getItem("ldrSelfName") || "");
  } catch {
    return "";
  }
}
function saveSelfName(code, name) {
  const cleaned = sanitizeName(name);
  if (!cleaned) return;
  try {
    sessionStorage.setItem("ldrSelfName", cleaned);
    if (code) sessionStorage.setItem(`ldrSelfName:${code}`, cleaned);
  } catch {}
}
function getSavedRole(code) {
  if (!code) return "";
  try { return sessionStorage.getItem(`ldrSelfRole:${code}`) || ""; } catch { return ""; }
}
function saveRole(code, role) {
  if (!code || !role) return;
  try { sessionStorage.setItem(`ldrSelfRole:${code}`, role); } catch {}
}
function getSavedHostToken(code) {
  if (!code) return "";
  try { return sessionStorage.getItem(`ldrHostToken:${code}`) || ""; } catch { return ""; }
}
function saveHostToken(code, token) {
  if (!code || !token) return;
  hostToken = token;
  try { sessionStorage.setItem(`ldrHostToken:${code}`, token); } catch {}
}

function setWelcomeRole(role) {
  selectedRole = role === "recipient" ? "recipient" : "host";
  $("roleHostBtn").classList.toggle("active", selectedRole === "host");
  $("roleRecipientBtn").classList.toggle("active", selectedRole === "recipient");
  $("hostMessageBuilder").classList.toggle("hidden", selectedRole !== "host");
  $("herNameField").classList.toggle("hidden", selectedRole === "recipient");
}

$("roleHostBtn").onclick = () => setWelcomeRole("host");
$("roleRecipientBtn").onclick = () => setWelcomeRole("recipient");

$("welcomeEditTab").onclick = () => {
  $("welcomeEditTab").classList.add("active");
  $("welcomePreviewTab").classList.remove("active");
  $("hostWelcomeMessage").classList.remove("hidden");
  $("hostWelcomePreview").classList.add("hidden");
};
$("welcomePreviewTab").onclick = () => {
  $("welcomePreviewTab").classList.add("active");
  $("welcomeEditTab").classList.remove("active");
  $("hostWelcomePreview").textContent = $("hostWelcomeMessage").value.trim() || DEFAULT_BIRTHDAY_MESSAGE;
  $("hostWelcomeMessage").classList.add("hidden");
  $("hostWelcomePreview").classList.remove("hidden");
};

$("hostWelcomeMessage").value = DEFAULT_BIRTHDAY_MESSAGE;
$("hostWelcomeMessage").addEventListener("input", () => {
  welcomeMessageDirty = true;
  $("welcomeSaveStatus").textContent = "Unsaved changes — click Save Message";
  if (!$("hostWelcomePreview").classList.contains("hidden")) {
    $("hostWelcomePreview").textContent = $("hostWelcomeMessage").value;
  }
});

async function saveWelcomeMessageToServer(targetRoom) {
  const cleanCode = normalizeRoom(targetRoom || $("roomCode").value);
  if (!cleanCode || cleanCode.length < 4) {
    toast("Please enter a room code (at least 4 characters) before saving.");
    return false;
  }
  $("roomCode").value = cleanCode;
  const msg = $("hostWelcomeMessage").value.trim();
  if (!msg) {
    toast("Please write a birthday message before saving.");
    return false;
  }
  const existingToken = hostToken || getSavedHostToken(cleanCode);
  const enteredHostName = sanitizeName($("yourName").value);
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}/message`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(existingToken ? { "X-Host-Token": existingToken } : {})
      },
      body: JSON.stringify({
        message: msg,
        hostName: enteredHostName,
        herName: sanitizeName($("herName").value) || "Guriiiii",
        hostToken: existingToken
      })
    });
    const data = await res.json();
    if (!res.ok) {
      toast(data.error || "Could not save message.");
      return false;
    }
    saveHostToken(cleanCode, data.hostToken);
    roomMessage = data.message;
    welcomeMessageDirty = false;
    $("welcomeSaveStatus").textContent = `Saved to room ${cleanCode} ✓`;
    history.replaceState({}, "", `?room=${encodeURIComponent(cleanCode)}`);
    return true;
  } catch {
    toast("Could not reach the server to save your message.");
    return false;
  }
}

$("saveWelcomeMessageBtn").onclick = async () => {
  if (!$("roomCode").value.trim()) $("roomCode").value = makeRoom();
  const ok = await saveWelcomeMessageToServer($("roomCode").value);
  if (ok) toast("Your birthday message is saved to this room! ♡");
};

$("generateRoom").onclick = () => {
  $("roomCode").value = makeRoom();
  hostToken = "";
  welcomeMessageDirty = true;
  $("welcomeSaveStatus").textContent = "New room code ready — click Save Message";
};

const params = new URLSearchParams(location.search);
const initialRoomParam = params.get("room") ? normalizeRoom(params.get("room")) : "";
if (initialRoomParam) $("roomCode").value = initialRoomParam;
const restoredSelfName = getSavedSelfName(initialRoomParam);
if (restoredSelfName && !$("yourName").value) {
  $("yourName").value = restoredSelfName;
}

if (initialRoomParam.length >= 4) {
  const savedTok = getSavedHostToken(initialRoomParam);
  const savedRole = getSavedRole(initialRoomParam);
  if (savedTok) hostToken = savedTok;
  fetch(`/api/rooms/${encodeURIComponent(initialRoomParam)}/state`, { cache: "no-store" })
    .then(r => (r.ok ? r.json() : null))
    .then(state => {
      if (!state) return;
      if (state.message) {
        roomMessage = state.message;
        $("hostWelcomeMessage").value = state.message;
      }
      if (state.herName) $("herName").value = state.herName;
      if (savedRole === "recipient") {
        setWelcomeRole("recipient");
      } else if (savedTok) {
        setWelcomeRole("host");
        $("welcomeSaveStatus").textContent = `Saved to room ${initialRoomParam} ✓`;
      } else if (state.exists && state.hasHost) {
        setWelcomeRole("recipient");
      }
    })
    .catch(() => {});
}

function setCameraStatus(text, stateClass = "") {
  const pill = $("cameraStatus");
  pill.textContent = text;
  pill.className = "camera-pill" + (stateClass ? ` ${stateClass}` : "");
}

function setConnectionStatus(text, state = "waiting") {
  $("connectionText").textContent = text;
  $("connectionDot").className = "live-dot" + (state ? ` ${state}` : "");
}

function setLocalPlaceholder(title, note) {
  $("localPlaceholderTitle").textContent = title;
  $("localPlaceholderNote").textContent = note;
}

function setRemotePlaceholder(title, note) {
  $("remotePlaceholderTitle").textContent = title;
  $("remotePlaceholderNote").textContent = note;
}

function getLiveTracks(kind) {
  if (!localStream) return [];
  return localStream.getTracks().filter(t => t.kind === kind && t.readyState === "live");
}

function updateMediaUI() {
  const hasLiveVideo = getLiveTracks("video").length > 0;
  const hasLiveAudio = getLiveTracks("audio").length > 0;
  cameraOn = hasLiveVideo && cameraOn;
  micOn = hasLiveAudio && micOn;

  $("cameraBtn").classList.toggle("active", cameraOn);
  $("cameraBtn").setAttribute("aria-pressed", String(cameraOn));
  $("cameraBtn").title = cameraOn ? "Turn camera off" : "Turn camera on";

  $("micBtn").classList.toggle("active", micOn);
  $("micBtn").setAttribute("aria-pressed", String(hasLiveAudio && !micOn));
  $("micBtn").querySelector("span").textContent = !hasLiveAudio || micOn ? "Mute" : "Unmute";
  $("micBtn").title = !hasLiveAudio ? "Turn microphone on" : (micOn ? "Mute microphone" : "Unmute microphone");

  $("localPlaceholder").classList.toggle("hidden", cameraOn);
  if (cameraOn) {
    setCameraStatus("Camera ready", "ready");
  } else if (!isRequestingMedia) {
    setCameraStatus("Camera off", "");
    setLocalPlaceholder("Camera off", hasLiveVideo ? "Tap Camera to turn your video back on." : "Click Camera to preview your video.");
  }
}

function updateHangupButton() {
  const btn = $("hangupBtn");
  if (callActive) {
    btn.classList.add("end-call");
    btn.classList.remove("rejoin-call");
    btn.title = "Leave call";
    btn.innerHTML = '✕ <span>Leave</span>';
  } else {
    btn.classList.remove("end-call");
    btn.classList.add("rejoin-call");
    btn.title = "Rejoin call";
    btn.innerHTML = '↺ <span>Rejoin</span>';
  }
}

function refreshRemoteVideoVisibility() {
  const videoTrack = remoteStream?.getVideoTracks().find(t => t.readyState === "live");
  const hasFrames = Boolean(videoTrack && (!videoTrack.muted || remoteVideo.readyState >= 2) && remoteCameraOn !== false);
  $("remotePlaceholder").classList.toggle("hidden", hasFrames);
  if (hasFrames) return;

  const remoteLabel = peerName || "Your person";
  if (!callActive) {
    setRemotePlaceholder("Call ended", "Click Rejoin whenever you're ready.");
  } else if (!peerId || !peerInCall) {
    setRemotePlaceholder("Waiting for your person", "They'll appear here when they join.");
  } else if (peerConnection?.connectionState === "failed" || peerConnection?.iceConnectionState === "failed") {
    setRemotePlaceholder(
      "Connection failed",
      hasTurnConfigured
        ? "Could not reach your partner's device. Tap Rejoin to retry."
        : "Mobile networks often need a TURN relay configured on the server."
    );
  } else if (remoteCameraOn === false) {
    setRemotePlaceholder(`${remoteLabel}'s camera is off`, "You're connected — their camera is paused.");
  } else {
    setRemotePlaceholder("Connecting video…", "Waiting for their camera stream.");
  }
}

function refreshCallStatus() {
  if (!callActive) {
    setConnectionStatus("Call ended", "waiting");
    $("callFootnote").textContent = "You left the video call. Click Rejoin anytime — your celebration room is still open.";
    return;
  }
  if (!peerId || !peerInCall) {
    setConnectionStatus("Waiting for your person", "waiting");
    $("callFootnote").textContent = `Room ${room} · Share this page link so they can join the same celebration.`;
    return;
  }
  const state = peerConnection?.connectionState;
  const iceState = peerConnection?.iceConnectionState;
  if (state === "connected" || iceState === "connected" || iceState === "completed") {
    if (state !== "failed" && iceState !== "failed") {
      setConnectionStatus("Connected", "connected");
      $("callFootnote").textContent = `Room ${room} · Connected face to face with ${peerName || "your person"}.`;
      return;
    }
  }
  if (state === "failed" || iceState === "failed") {
    setConnectionStatus("Connection failed", "failed");
    $("callFootnote").textContent = hasTurnConfigured
      ? "Could not establish the peer connection. Check your network or click Rejoin."
      : "Connection failed between devices. Mobile networks often require a TURN relay configured on the server.";
  } else {
    setConnectionStatus("Connecting call", "connecting");
    $("callFootnote").textContent = `Room ${room} · Connecting your video call…`;
  }
}

function describeMediaError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera or microphone permission was denied. Allow access in your browser address bar and try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera was found on this device. Connect a webcam and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "Your camera is already in use by another app or browser tab. Close it and try again.";
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return "Your camera does not support the requested video settings.";
  }
  if (name === "SecurityError") {
    return "Camera access requires a secure HTTPS connection (or localhost).";
  }
  return "Could not access your camera or microphone.";
}

async function requestStreamWithFallback(wantVideo, wantAudio) {
  const videoConstraint = wantVideo ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false;
  const audioConstraint = wantAudio ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true } : false;
  try {
    return await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: audioConstraint });
  } catch (err) {
    const name = err?.name || "";
    if (wantVideo && (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError")) {
      return await navigator.mediaDevices.getUserMedia({ video: true, audio: Boolean(wantAudio) });
    }
    if (wantVideo && wantAudio && (name === "NotFoundError" || name === "DevicesNotFoundError")) {
      // Allow local camera preview even when no microphone is attached.
      const videoOnly = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      toast("Camera ready (no microphone detected).");
      return videoOnly;
    }
    throw err;
  }
}

async function acquireLocalMedia({ wantVideo, wantAudio }) {
  if (isRequestingMedia) return null;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const msg = window.isSecureContext
      ? "This browser does not support camera or microphone access."
      : "Camera access requires HTTPS (or localhost).";
    setCameraStatus("Camera off", "");
    setLocalPlaceholder("Camera unavailable", msg);
    $("callFootnote").textContent = msg;
    toast(msg);
    return null;
  }

  isRequestingMedia = true;
  if (wantVideo) {
    $("cameraBtn").disabled = true;
    setCameraStatus("Requesting camera permission", "requesting");
    setLocalPlaceholder("Requesting camera permission", "Allow camera access in your browser prompt.");
  }

  try {
    const stream = await requestStreamWithFallback(wantVideo, wantAudio);
    if (!localStream) localStream = new MediaStream();

    for (const track of stream.getTracks()) {
      localStream.getTracks()
        .filter(existing => existing.kind === track.kind && existing.readyState !== "live")
        .forEach(dead => localStream.removeTrack(dead));

      localStream.addTrack(track);

      if (track.kind === "video") {
        cameraOn = true;
        track.enabled = true;
        track.onended = () => {
          cameraOn = false;
          updateMediaUI();
          if (joined) socket.emit("media-state", { cameraOn, micOn });
        };
      }
      if (track.kind === "audio") {
        micOn = true;
        track.enabled = true;
        track.onended = () => {
          micOn = false;
          updateMediaUI();
          if (joined) socket.emit("media-state", { cameraOn, micOn });
        };
      }
    }

    localVideo.srcObject = localStream;
    localVideo.muted = true;
    localVideo.playsInline = true;
    localVideo.play().catch(() => {});

    isRequestingMedia = false;
    updateMediaUI();
    if (joined) socket.emit("media-state", { cameraOn, micOn });
    if (peerConnection && callActive && peerInCall && (peerConnection.currentRemoteDescription !== null || !isPolite())) {
      await syncTracksToPeerConnection(peerConnection);
    }
    return localStream;
  } catch (err) {
    console.error("Media error:", err);
    const msg = describeMediaError(err);
    isRequestingMedia = false;
    updateMediaUI();
    if (wantVideo && !cameraOn) {
      setLocalPlaceholder("Camera unavailable", msg);
    }
    toast(msg);
    return null;
  } finally {
    isRequestingMedia = false;
    $("cameraBtn").disabled = false;
  }
}

function isPolite() {
  return Boolean(socket.id && peerId && socket.id < peerId);
}

async function attemptIceRestart(pc) {
  if (peerConnection !== pc || iceRestartAttempted || isPolite() || !peerId || !callActive || !peerInCall) return;
  iceRestartAttempted = true;
  try {
    if (typeof pc.restartIce === "function") pc.restartIce();
    if (pc.signalingState === "stable") {
      makingOffer = true;
      const offer = await pc.createOffer({ iceRestart: true });
      if (peerConnection !== pc) return;
      await pc.setLocalDescription(offer);
      socket.emit("webrtc-offer", { description: pc.localDescription });
    }
  } catch (err) {
    console.warn("ICE restart failed:", err);
  } finally {
    makingOffer = false;
  }
}

function createPeerConnection() {
  if (peerConnection) return peerConnection;
  const pc = new RTCPeerConnection(rtcConfig);
  peerConnection = pc;
  pendingIceCandidates = [];
  makingOffer = false;
  ignoreOffer = false;
  negotiationQueued = false;
  isHandlingRemoteOffer = false;
  isSyncingTracks = false;
  iceRestartAttempted = false;
  clearTimeout(iceRestartTimer);
  remoteStream = new MediaStream();
  remoteVideo.srcObject = remoteStream;

  pc.onicecandidate = ({ candidate }) => {
    if (peerConnection === pc && candidate) {
      socket.emit("webrtc-ice", { candidate });
    }
  };

  pc.ontrack = ({ track }) => {
    if (peerConnection !== pc) return;
    const keptTracks = remoteStream
      ? remoteStream.getTracks().filter(existing => existing.kind !== track.kind && existing.readyState === "live")
      : [];
    remoteStream = new MediaStream([...keptTracks, track]);
    remoteVideo.srcObject = remoteStream;
    remoteVideo.play().catch(() => {});
    if (track.kind === "video") {
      track.onunmute = () => { if (peerConnection === pc) refreshRemoteVideoVisibility(); };
      track.onmute = () => { if (peerConnection === pc) refreshRemoteVideoVisibility(); };
      track.onended = () => { if (peerConnection === pc) refreshRemoteVideoVisibility(); };
      refreshRemoteVideoVisibility();
    }
  };

  pc.onconnectionstatechange = () => {
    if (peerConnection !== pc) return;
    const state = pc.connectionState;
    if (state === "connected") {
      clearTimeout(iceRestartTimer);
      iceRestartAttempted = false;
      setConnectionStatus("Connected", "connected");
      socket.emit("media-state", { cameraOn, micOn });
    } else if (state === "failed") {
      if (!iceRestartAttempted && !isPolite()) {
        attemptIceRestart(pc);
      } else {
        setConnectionStatus("Connection failed", "failed");
        refreshRemoteVideoVisibility();
        toast("Call connection failed. Try clicking Rejoin.");
      }
    } else if (state === "connecting" || state === "disconnected") {
      setConnectionStatus("Connecting call", "connecting");
    }
    refreshCallStatus();
  };

  pc.oniceconnectionstatechange = () => {
    if (peerConnection !== pc) return;
    const ice = pc.iceConnectionState;
    if (ice === "connected" || ice === "completed") {
      clearTimeout(iceRestartTimer);
      iceRestartAttempted = false;
      if (pc.connectionState !== "failed") setConnectionStatus("Connected", "connected");
      refreshCallStatus();
    } else if (ice === "disconnected") {
      setConnectionStatus("Connecting call", "connecting");
      clearTimeout(iceRestartTimer);
      iceRestartTimer = setTimeout(() => {
        if (peerConnection === pc && (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")) {
          attemptIceRestart(pc);
        }
      }, 3500);
    } else if (ice === "failed") {
      if (!iceRestartAttempted && !isPolite()) {
        attemptIceRestart(pc);
      } else {
        setConnectionStatus("Connection failed", "failed");
        refreshRemoteVideoVisibility();
        refreshCallStatus();
      }
    }
  };

  pc.onnegotiationneeded = () => {
    if (peerConnection === pc && !isSyncingTracks && !isHandlingRemoteOffer) {
      triggerOffer(pc);
    }
  };

  return pc;
}

async function triggerOffer(pc) {
  if (peerConnection !== pc || !peerId || !callActive || !peerInCall || isSyncingTracks || isHandlingRemoteOffer) return;
  if (isPolite() && pc.currentRemoteDescription === null) return;
  if (makingOffer || pc.signalingState !== "stable") {
    negotiationQueued = true;
    return;
  }

  try {
    makingOffer = true;
    const offer = await pc.createOffer();
    if (peerConnection !== pc || isHandlingRemoteOffer || pc.signalingState !== "stable") return;
    await pc.setLocalDescription(offer);
    socket.emit("webrtc-offer", { description: pc.localDescription });
  } catch (err) {
    console.error("WebRTC offer error:", err);
  } finally {
    makingOffer = false;
    if (negotiationQueued && peerConnection === pc && !isHandlingRemoteOffer && pc.signalingState === "stable") {
      negotiationQueued = false;
      triggerOffer(pc);
    }
  }
}

function findActiveTransceiver(pc, kind) {
  const candidates = pc.getTransceivers().filter(
    t => !t.stopped && t.currentDirection !== "stopped" && t.receiver?.track?.kind === kind
  );
  return candidates.find(t => t.mid !== null) || candidates[0] || null;
}

async function syncTracksToPeerConnection(pc, { addMissingRecvTransceivers = false, triggerNegotiation = true } = {}) {
  if (!pc || peerConnection !== pc) return;
  isSyncingTracks = true;
  let changed = false;
  try {
    for (const kind of ["audio", "video"]) {
      const track = getLiveTracks(kind)[0] || null;
      const transceiver = findActiveTransceiver(pc, kind);
      if (track) {
        if (transceiver) {
          if (transceiver.sender.track !== track) {
            await transceiver.sender.replaceTrack(track);
            changed = true;
          }
          if (transceiver.direction !== "sendrecv" && transceiver.direction !== "sendonly") {
            transceiver.direction = "sendrecv";
            changed = true;
          }
        } else {
          pc.addTrack(track, localStream);
          changed = true;
        }
      } else if (addMissingRecvTransceivers && !transceiver) {
        pc.addTransceiver(kind, { direction: "recvonly" });
        changed = true;
      }
    }
  } finally {
    isSyncingTracks = false;
  }
  if (changed && triggerNegotiation && !isHandlingRemoteOffer && peerConnection === pc) {
    await triggerOffer(pc);
  }
}

async function flushIceCandidates(pc) {
  if (!pc || !pc.remoteDescription || !pendingIceCandidates.length) return;
  const queued = pendingIceCandidates.splice(0);
  for (const candidate of queued) {
    try {
      if (peerConnection === pc) await pc.addIceCandidate(candidate);
    } catch (err) {
      if (!ignoreOffer) console.warn("Queued ICE candidate error:", err);
    }
  }
}

async function startPeerCall() {
  if (!joined || !callActive || !peerId || !peerInCall) return;
  const pc = createPeerConnection();
  setConnectionStatus("Connecting call", "connecting");
  // Only the initiator creates initial transceivers/offer to avoid initial offer glare on mobile networks.
  if (!isPolite() || pc.currentRemoteDescription !== null) {
    await syncTracksToPeerConnection(pc, { addMissingRecvTransceivers: !isPolite() });
  }
  refreshRemoteVideoVisibility();
  refreshCallStatus();
}

function closePeer() {
  clearTimeout(iceRestartTimer);
  iceRestartAttempted = false;
  if (peerConnection) {
    peerConnection.onicecandidate = null;
    peerConnection.ontrack = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.oniceconnectionstatechange = null;
    peerConnection.onnegotiationneeded = null;
    peerConnection.close();
    peerConnection = null;
  }
  pendingIceCandidates = [];
  makingOffer = false;
  ignoreOffer = false;
  negotiationQueued = false;
  isHandlingRemoteOffer = false;
  isSyncingTracks = false;
  remoteCameraOn = null;
  if (remoteStream) {
    remoteStream.getTracks().forEach(t => remoteStream.removeTrack(t));
    remoteStream = null;
  }
  remoteVideo.srcObject = null;
  refreshRemoteVideoVisibility();
}

remoteVideo.addEventListener("loadeddata", refreshRemoteVideoVisibility);

function applyMessageUI(message, senderName) {
  roomMessage = message || DEFAULT_BIRTHDAY_MESSAGE;
  const cleanHost = sanitizeName(senderName);
  if (cleanHost) hostDisplayName = cleanHost;
  const hostLabel = hostDisplayName || "your person";
  const signoffLabel = hostDisplayName || "Your Host";
  $("letterText").textContent = roomMessage;
  $("envelopeMessageBody").textContent = roomMessage;
  $("envelopeTitle").textContent = `A little surprise for you, ${herName}`;
  $("envelopeSubtitle").textContent = `From ${signoffLabel} — tap the seal to open your letter.`;
  $("hostSubtitleName").textContent = hostLabel;
  const signoff = $("envelopeOverlay").querySelector(".letter-signoff");
  if (signoff) signoff.textContent = `— ${signoffLabel} ❤️`;
}

function openEnvelopeModal(openedImmediately = false) {
  $("envelopeOverlay").classList.remove("hidden");
  $("envelopeBox").classList.toggle("open", openedImmediately);
  $("openEnvelopeBtn").classList.toggle("hidden", openedImmediately);
  $("closeEnvelopeBtn").classList.toggle("hidden", !openedImmediately);
}

$("openEnvelopeBtn").onclick = () => {
  $("envelopeBox").classList.add("open");
  $("openEnvelopeBtn").classList.add("hidden");
  $("closeEnvelopeBtn").classList.remove("hidden");
};
$("envelopeBox").onclick = () => {
  if (!$("envelopeBox").classList.contains("open")) $("openEnvelopeBtn").click();
};
$("closeEnvelopeBtn").onclick = () => $("envelopeOverlay").classList.add("hidden");
$("closeEnvelopeX").onclick = () => $("envelopeOverlay").classList.add("hidden");
$("reopenEnvelopeBtn").onclick = () => openEnvelopeModal(false);

async function fetchIceConfig() {
  try {
    const r = await fetch("/config", { cache: "no-store" });
    if (r.ok) {
      const c = await r.json();
      if (c.iceServers?.length) {
        rtcConfig = {
          iceServers: c.iceServers,
          iceCandidatePoolSize: 4,
          bundlePolicy: "max-bundle"
        };
      }
      hasTurnConfigured = Boolean(c.hasTurn);
    }
  } catch {}
}

$("enterBtn").onclick = async () => {
  const enteredName = sanitizeName($("yourName").value);
  if (!enteredName) {
    $("yourName").focus();
    return toast("Please enter your name before joining.");
  }
  myName = enteredName;
  herName = sanitizeName($("herName").value) || "Guriiiii";
  room = normalizeRoom($("roomCode").value.trim() || makeRoom());
  if (room.length < 4) return toast("Please use a room code with at least 4 characters.");
  $("roomCode").value = room;
  $("yourName").value = myName;
  saveSelfName(room, myName);
  saveRole(room, selectedRole);

  $("enterBtn").disabled = true; $("enterBtn").textContent = "Opening your little world…";

  if (selectedRole === "host") {
    const savedTok = hostToken || getSavedHostToken(room);
    if (savedTok) hostToken = savedTok;
    if (welcomeMessageDirty) {
      const saved = await saveWelcomeMessageToServer(room);
      if (!saved) {
        $("enterBtn").disabled = false;
        $("enterBtn").innerHTML = 'Enter our little world <span>↗</span>';
        return;
      }
    }
  }

  await fetchIceConfig();
  socket.emit("join-room", {
    room,
    name: myName,
    participantId: getOrCreateParticipantId(),
    role: selectedRole,
    hostToken: selectedRole === "host" ? (hostToken || getSavedHostToken(room)) : "",
    herName
  });
};

socket.on("connect", async () => {
  if (joined && room && myName) {
    closePeer();
    peerId = null;
    peerName = "";
    peerInCall = false;
    await fetchIceConfig();
    socket.emit("join-room", {
      room,
      name: myName,
      participantId: getOrCreateParticipantId(),
      role: isHost ? "host" : "recipient",
      hostToken: isHost ? hostToken : "",
      herName
    });
  }
});

socket.on("room-error", msg => {
  toast(msg);
  $("enterBtn").disabled = false;
  $("enterBtn").innerHTML = 'Enter our little world <span>↗</span>';
});

socket.on("room-joined", async ({
  room: joinedRoom,
  peers,
  peerId: existingPeerId,
  peerName: existingPeerName,
  selfName,
  isHost: serverIsHost,
  hostToken: issuedToken,
  roomState
}) => {
  const firstJoin = !joined;
  joined = true;
  room = joinedRoom;
  myName = sanitizeName(selfName) || myName;
  peerId = existingPeerId || null;
  peerName = sanitizeName(existingPeerName);
  peerInCall = peers > 0;
  isHost = Boolean(serverIsHost);
  saveSelfName(room, myName);
  saveRole(room, isHost ? "host" : "recipient");
  if (isHost && issuedToken) saveHostToken(room, issuedToken);

  if (roomState) {
    if (roomState.herName) herName = roomState.herName;
    if (roomState.hostName) hostDisplayName = sanitizeName(roomState.hostName);
    else if (isHost) hostDisplayName = myName;
    applyMessageUI(roomState.message, hostDisplayName);
    if (roomState.cake?.hasBlown && !hasBlown) {
      hasBlown = true;
      $("cake").classList.add("extinguished");
      $("cakeCaption").textContent = "Your wish is on its way to the stars! ✨";
      $("blowBtn").textContent = "✨  Wish made!";
    }
    if (roomState.cake?.hasCut && !hasCut) {
      hasCut = true;
      $("cake").classList.add("cut");
      $("cakeCaption").textContent = "One cake, two hearts, zero miles between this moment.";
      $("cutBtn").disabled = true;
      $("cutBtn").textContent = "♡ Cake shared!";
    }
  } else {
    if (isHost) hostDisplayName = myName;
    applyMessageUI(roomMessage, hostDisplayName);
  }

  history.replaceState({}, "", `?room=${encodeURIComponent(room)}`);
  $("welcome").classList.add("hidden");
  $("celebration").classList.remove("hidden");
  $("herHeading").textContent = `${herName} ❤️`;
  $("cakeHerName").textContent = `${herName}.`;
  $("localNameBadge").textContent = myName;
  $("remoteName").textContent = peerName || "Waiting…";

  // Host-only vs recipient-only controls
  $("editLetterBtn").classList.toggle("hidden", !isHost);
  $("musicUploadLabel").classList.toggle("hidden", !isHost);
  $("reopenEnvelopeBtn").textContent = isHost ? "Preview letter envelope 💌 ↗" : "Read my letter 💌 ↗";

  updateMediaUI();
  updateHangupButton();
  refreshRemoteVideoVisibility();
  refreshCallStatus();

  if (roomState?.music) {
    applyMusicState(roomState.music, { fromJoin: true });
  } else {
    refreshMusicUI();
  }

  if (firstJoin) {
    if (!isHost) {
      openEnvelopeModal(false);
    } else {
      toast("You're in. Turn on your camera anytime or share the room link. ♡");
    }
  }
  if (callActive && peerId && peerInCall) {
    await startPeerCall();
  }
});

socket.on("room-message", ({ message, hostName: senderHost, herName: updatedHer }) => {
  if (updatedHer) herName = updatedHer;
  applyMessageUI(message, senderHost || hostDisplayName);
  if (!isHost) {
    showReactionBanner(`💌 New birthday note from ${hostDisplayName || "your host"}`);
  }
});

socket.on("room-count", n => {
  if (n < 2 && !peerId) {
    refreshCallStatus();
  }
});

socket.on("peer-joined", async ({ peerId: id, name, isHost: peerIsHost }) => {
  if (peerConnection && peerId && peerId !== id) {
    closePeer();
  }
  peerId = id;
  peerName = sanitizeName(name) || "Your person";
  if (peerIsHost) {
    hostDisplayName = peerName;
    $("hostSubtitleName").textContent = hostDisplayName;
  }
  $("remoteName").textContent = peerName;
  peerInCall = true;
  remoteCameraOn = null;
  toast(`${peerName} joined the celebration!`);
  refreshMusicUI();
  if (callActive) {
    await startPeerCall();
  } else {
    refreshRemoteVideoVisibility();
    refreshCallStatus();
  }
});

socket.on("peer-left", () => {
  const departed = peerName || "Your person";
  peerId = null;
  peerName = "";
  peerInCall = false;
  $("remoteName").textContent = "Waiting…";
  closePeer();
  refreshCallStatus();
  refreshMusicUI();
  toast(`${departed} left the room.`);
});

socket.on("call-leave", () => {
  peerInCall = false;
  closePeer();
  refreshCallStatus();
  toast(`${peerName || "Your person"} left the video call.`);
});

socket.on("call-join", async ({ from, senderName }) => {
  if (from) peerId = from;
  if (senderName) {
    peerName = sanitizeName(senderName) || peerName;
    $("remoteName").textContent = peerName || "Waiting…";
  }
  peerInCall = true;
  remoteCameraOn = null;
  if (callActive) {
    await startPeerCall();
  } else {
    refreshRemoteVideoVisibility();
    refreshCallStatus();
  }
});

socket.on("media-state", ({ cameraOn: remoteCam }) => {
  if (typeof remoteCam === "boolean") {
    remoteCameraOn = remoteCam;
    refreshRemoteVideoVisibility();
  }
});

socket.on("webrtc-offer", async ({ description, from }) => {
  if (!joined || !callActive || !description) return;
  if (from && !peerId) peerId = from;
  if (from && from !== peerId) return;
  peerInCall = true;

  const pc = createPeerConnection();
  try {
    const offerCollision = makingOffer || pc.signalingState !== "stable";
    ignoreOffer = !isPolite() && offerCollision;
    if (ignoreOffer) return;

    isHandlingRemoteOffer = true;
    setConnectionStatus("Connecting call", "connecting");
    await pc.setRemoteDescription(description);
    await flushIceCandidates(pc);
    await syncTracksToPeerConnection(pc, { triggerNegotiation: false });

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    negotiationQueued = false;
    socket.emit("webrtc-answer", { description: pc.localDescription });
    socket.emit("media-state", { cameraOn, micOn });
    refreshRemoteVideoVisibility();
    refreshCallStatus();
  } catch (err) {
    console.error("Failed handling WebRTC offer:", err);
    setConnectionStatus("Connection failed", "failed");
    toast("Could not connect the call. Try clicking Rejoin.");
  } finally {
    isHandlingRemoteOffer = false;
  }
});

socket.on("webrtc-answer", async ({ description, from }) => {
  if (!peerConnection || !description) return;
  if (from && peerId && from !== peerId) return;
  const pc = peerConnection;
  try {
    await pc.setRemoteDescription(description);
    await flushIceCandidates(pc);
    refreshCallStatus();
    if (negotiationQueued && peerConnection === pc && pc.signalingState === "stable") {
      negotiationQueued = false;
      triggerOffer(pc);
    }
  } catch (err) {
    console.error("Failed handling WebRTC answer:", err);
  }
});

socket.on("webrtc-ice", async ({ candidate, from }) => {
  if (!candidate || !callActive) return;
  if (from && peerId && from !== peerId) return;
  const pc = peerConnection;
  if (!pc || !pc.remoteDescription) {
    pendingIceCandidates.push(candidate);
    return;
  }
  try {
    await pc.addIceCandidate(candidate);
  } catch (err) {
    if (!ignoreOffer) console.warn("ICE candidate error:", err);
  }
});

$("cameraBtn").onclick = async () => {
  if (!joined) return toast("Enter your room first.");
  const videoTracks = getLiveTracks("video");
  if (!videoTracks.length) {
    const needAudio = getLiveTracks("audio").length === 0;
    await acquireLocalMedia({ wantVideo: true, wantAudio: needAudio });
    return;
  }
  cameraOn = !cameraOn;
  videoTracks.forEach(t => { t.enabled = cameraOn; });
  updateMediaUI();
  socket.emit("media-state", { cameraOn, micOn });
};

$("micBtn").onclick = async () => {
  if (!joined) return toast("Enter your room first.");
  const audioTracks = getLiveTracks("audio");
  if (!audioTracks.length) {
    await acquireLocalMedia({ wantVideo: false, wantAudio: true });
    return;
  }
  micOn = !micOn;
  audioTracks.forEach(t => { t.enabled = micOn; });
  updateMediaUI();
  socket.emit("media-state", { cameraOn, micOn });
};

$("hangupBtn").onclick = async () => {
  if (!joined) return toast("Enter your room first.");
  if (callActive) {
    callActive = false;
    closePeer();
    if (localStream) {
      localStream.getTracks().forEach(t => {
        t.onended = null;
        t.stop();
      });
      localStream = null;
    }
    localVideo.srcObject = null;
    cameraOn = false;
    micOn = false;
    updateMediaUI();
    updateHangupButton();
    refreshCallStatus();
    socket.emit("call-leave");
    toast("You left the video call. Click Rejoin anytime — the celebration room is still open.");
  } else {
    callActive = true;
    updateHangupButton();
    socket.emit("call-join", { name: myName });
    if (peerId && peerInCall) {
      await startPeerCall();
    } else {
      refreshRemoteVideoVisibility();
      refreshCallStatus();
    }
    toast("Rejoined the call. ♡");
  }
};

$("copyInviteBtn").onclick = async () => { const url = location.href; try { await navigator.clipboard.writeText(url); toast("Private room link copied. Send it to her!"); } catch { prompt("Copy this invitation link:", url); } };

function showReactionBanner(text) {
  const banner = $("reactionBanner");
  banner.textContent = text;
  banner.classList.remove("hidden");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => banner.classList.add("hidden"), 2800);
}

function spawnReactionElements(count, className, buildFn) {
  const layer = $("reactionLayer");
  while (layer.childElementCount > 85) {
    layer.firstElementChild?.remove();
  }
  for (let i = 0; i < count; i++) {
    const el = document.createElement("span");
    el.className = `fx-item ${className}`;
    buildFn(el, i);
    layer.appendChild(el);
    setTimeout(() => el.remove(), 4600);
  }
}

function showHugOverlay(senderName, isRemote) {
  const overlay = $("hugOverlay");
  const partnerLabel = peerName || "your person";
  const senderLabel = senderName || partnerLabel;
  $("hugTitle").textContent = "A warm virtual hug 🤗";
  $("hugSubtitle").textContent = isRemote
    ? `${senderLabel} is wrapping you in the biggest hug across the miles.`
    : `Sending the biggest warm hug to ${partnerLabel} 🤗`;
  overlay.classList.remove("hidden");
  clearTimeout(hugTimer);
  hugTimer = setTimeout(() => overlay.classList.add("hidden"), 3800);
  spawnReactionElements(16, "fx-heart", el => {
    el.textContent = Math.random() > 0.3 ? "❤️" : "💖";
    el.style.left = `${8 + Math.random() * 84}%`;
    el.style.setProperty("--dx", `${(Math.random() - 0.5) * 90}px`);
    el.style.setProperty("--dur", `${2.5 + Math.random() * 1.4}s`);
  });
}

$("hugOverlay").onclick = () => {
  clearTimeout(hugTimer);
  $("hugOverlay").classList.add("hidden");
};

function playReactionEffect(kind, emoji, senderName, isRemote) {
  const fromLabel = senderName || (isRemote ? (peerName || "Your person") : myName);
  const targetLabel = peerName || "your person";
  showReactionBanner(isRemote ? `${fromLabel} sent you ${emoji}` : `Sent ${emoji} to ${targetLabel}`);

  if (kind === "heart") {
    spawnReactionElements(16, "fx-heart", el => {
      el.textContent = Math.random() > 0.25 ? "❤️" : "🩷";
      el.style.left = `${6 + Math.random() * 88}%`;
      el.style.fontSize = `${22 + Math.random() * 18}px`;
      el.style.setProperty("--dx", `${(Math.random() - 0.5) * 110}px`);
      el.style.setProperty("--dur", `${2.4 + Math.random() * 1.3}s`);
    });
    for (let i = 0; i < 16; i++) particle(innerWidth * (0.2 + Math.random() * 0.6), innerHeight * 0.72, "spark");
  } else if (kind === "kiss") {
    spawnReactionElements(11, "fx-kiss", (el, i) => {
      el.textContent = i % 3 === 0 ? "💋" : "😘";
      el.style.top = `${14 + Math.random() * 68}%`;
      el.style.animationDelay = `${i * 0.08}s`;
      el.style.setProperty("--dy", `${(Math.random() - 0.5) * 140}px`);
      el.style.setProperty("--dur", `${2.0 + Math.random() * 0.7}s`);
    });
    for (let i = 0; i < 18; i++) particle(innerWidth * (0.25 + Math.random() * 0.5), innerHeight * 0.5, "spark");
  } else if (kind === "hug") {
    showHugOverlay(fromLabel, isRemote);
  } else if (kind === "rose") {
    spawnReactionElements(18, "fx-rose", (el, i) => {
      el.textContent = i % 3 === 0 ? "🌸" : "🌹";
      el.style.left = `${4 + Math.random() * 92}%`;
      el.style.animationDelay = `${Math.random() * 0.6}s`;
      el.style.setProperty("--dx", `${(Math.random() - 0.5) * 120}px`);
      el.style.setProperty("--rot", `${180 + Math.random() * 360}deg`);
      el.style.setProperty("--dur", `${3.2 + Math.random() * 1.3}s`);
    });
    launchPetals(40);
  } else {
    spawnReactionElements(22, "fx-sparkle", (el, i) => {
      el.textContent = ["✨", "✦", "✧", "🌟"][i % 4];
      el.style.left = `${8 + Math.random() * 84}%`;
      el.style.top = `${12 + Math.random() * 72}%`;
      el.style.animationDelay = `${Math.random() * 0.45}s`;
      el.style.setProperty("--dur", `${1.4 + Math.random() * 0.9}s`);
    });
    for (let i = 0; i < 28; i++) particle(innerWidth * (0.15 + Math.random() * 0.7), innerHeight * (0.25 + Math.random() * 0.5), "spark");
  }
}

function sendCelebration(type, data = {}) {
  socket.emit("celebration", { type, data, at: Date.now() });
  applyCelebration(type, data, false, myName);
}
socket.on("celebration", ({ type, data, senderName }) => applyCelebration(type, data, true, senderName));
socket.on("candle-blown", ({ senderName } = {}) => {
  handleRemoteCandleBlown(senderName);
});

function applyCelebration(type, data = {}, remote, senderName) {
  if (type === "blow") handleRemoteCandleBlown(senderName);
  if (type === "cut") cutCake(remote);
  if (type === "reaction") playReactionEffect(data.kind || "sparkle", data.emoji || "✨", senderName, remote);
  if (type === "hug") playReactionEffect("hug", "🤗", senderName, remote);
}

function playWishChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = [523.25, 659.25, 783.99, 987.77]; // C5 E5 G5 B5 soft starry chord
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.08;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.07, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.1);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 1.15);
    });
    setTimeout(() => { try { ctx.close(); } catch {} }, 1500);
  } catch {}
}

function extinguishCandles(remote, senderName) {
  if (hasBlown) return;
  hasBlown = true;
  $("cake").classList.add("extinguished");
  $("cakeCaption").textContent = "Your wish is on its way to the stars! ✨";
  $("blowBtn").textContent = "✨  Wish made!";
  playWishChime();
  toast(remote ? `${senderName || "Your person"} blew the candles! Make a wish ✨` : "Your wish is on its way to the stars! ✨");
  for (let i = 0; i < 35; i++) {
    particle(window.innerWidth / 2 + (Math.random() - 0.5) * 170, window.innerHeight * 0.55, "spark");
  }
}

function handleRemoteCandleBlown(senderName) {
  stopBlowDetection();
  if (!$("blowModal").classList.contains("hidden")) {
    $("blowMicAnim").className = "blow-mic-stage detected";
    $("blowMeterFill").style.width = "100%";
    $("blowStateText").textContent = "Your wish is on its way to the stars! ✨";
    $("retryBlowBtn").classList.add("hidden");
    clearTimeout(blowCloseTimer);
    blowCloseTimer = setTimeout(() => $("blowModal").classList.add("hidden"), 1600);
  }
  extinguishCandles(true, senderName);
}

function cutCake(remote) {
  if (hasCut) return; hasCut = true; $("cake").classList.add("cut");
  $("cakeCaption").textContent = "One cake, two hearts, zero miles between this moment.";
  $("cutBtn").disabled = true; $("cutBtn").textContent = "♡ Cake shared!";
  launchConfetti(230); launchPetals(55); fireworks(7);
  toast(remote ? "THE CAKE IS CUT! Your celebration is together! ♡" : "THE CAKE IS CUT! Let the celebration begin! ♡");
}
$("blowBtn").onclick = () => openBlowModal();
$("cutBtn").onclick = () => {
  if (!hasBlown) {
    extinguishCandles(false);
    socket.emit("candle-blown");
  }
  sendCelebration("cut");
};
document.querySelectorAll(".reaction").forEach(b => {
  b.onclick = () => sendCelebration("reaction", { kind: b.dataset.kind, emoji: b.dataset.reaction });
});
$("hugBtn").onclick = () => sendCelebration("hug", { kind: "hug", emoji: "🤗" });

$("editLetterBtn").onclick = () => {
  if (!isHost) return toast("Only the room host can edit the birthday letter.");
  $("letterInput").value = roomMessage;
  $("letterModal").classList.remove("hidden");
};
$("closeModal").onclick = () => $("letterModal").classList.add("hidden");
$("saveLetter").onclick = async () => {
  if (!isHost) return;
  const t = $("letterInput").value.trim();
  if (!t) return toast("Please write a birthday message before saving.");
  socket.emit("update-message", { message: t });
  $("hostWelcomeMessage").value = t;
  await saveWelcomeMessageToServer(room);
  $("letterModal").classList.add("hidden");
  toast("Your letter has been updated for both of you. ♡");
};

// Synchronised room music player
function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

function computeTargetMusicPos(sync) {
  if (!sync) return 0;
  const serverOffset = sync.playing ? Math.max(0, (sync.serverTime - sync.updatedAt) / 1000) : 0;
  const clientOffset = sync.playing ? Math.max(0, (performance.now() - sync.receivedAt) / 1000) : 0;
  return Math.max(0, (sync.position || 0) + serverOffset + clientOffset);
}

function refreshMusicUI() {
  const hasSong = Boolean(currentMusicSync?.audioUrl);
  const playing = Boolean(currentMusicSync?.playing && !birthdayAudio.paused);
  $("musicToggle").disabled = !hasSong || (!isHost && !currentMusicSync?.playing);
  $("musicToggle").textContent = playing ? "Ⅱ" : "▶";
  $("musicSeek").disabled = !hasSong || !isHost;

  const hostLabel = hostDisplayName || "your host";
  const partnerLabel = peerName || "your person";
  if (!hasSong) {
    $("musicTrackName").classList.add("hidden");
    $("musicUnlockBtn").classList.add("hidden");
    $("musicStatus").textContent = isHost
      ? "Choose an MP3 or audio file to play together across both devices."
      : `Waiting for ${hostLabel} to play a song for you…`;
    return;
  }

  $("musicTrackName").textContent = `♫ ${currentMusicSync.filename}`;
  $("musicTrackName").classList.remove("hidden");
  if (currentMusicSync.playing) {
    $("musicStatus").textContent = isHost
      ? `Playing together with ${partnerLabel} ❤️`
      : `${hostLabel} is playing a song for you ❤️`;
  } else {
    $("musicStatus").textContent = isHost
      ? "Song paused — press play to listen together."
      : `${hostLabel} paused the song.`;
  }
}

function seekAudioSafely(targetSeconds) {
  if (!Number.isFinite(targetSeconds) || targetSeconds < 0) return;
  const applySeek = () => {
    const dur = Number.isFinite(birthdayAudio.duration) && birthdayAudio.duration > 0 ? birthdayAudio.duration : Infinity;
    const clamped = Math.min(targetSeconds, dur);
    if (Math.abs(birthdayAudio.currentTime - clamped) > 0.35) {
      try { birthdayAudio.currentTime = clamped; } catch {}
    }
  };
  if (birthdayAudio.readyState >= 1) applySeek();
  else birthdayAudio.addEventListener("loadedmetadata", applySeek, { once: true });
}

async function applyMusicState(snapshot, { fromJoin = false } = {}) {
  if (!snapshot || !snapshot.audioUrl) return;
  currentMusicSync = { ...snapshot, receivedAt: performance.now() };
  const targetPos = computeTargetMusicPos(currentMusicSync);

  if (loadedAudioUrl !== snapshot.audioUrl) {
    loadedAudioUrl = snapshot.audioUrl;
    birthdayAudio.src = snapshot.audioUrl;
    birthdayAudio.load();
  }

  refreshMusicUI();
  seekAudioSafely(targetPos);

  if (snapshot.playing) {
    try {
      await birthdayAudio.play();
      $("musicUnlockBtn").classList.add("hidden");
    } catch {
      $("musicUnlockBtn").classList.remove("hidden");
      if (!fromJoin && !isHost) {
        toast("Tap 'Tap to listen together' to start the shared song ♫");
      }
    }
  } else {
    birthdayAudio.pause();
    $("musicUnlockBtn").classList.add("hidden");
  }
  refreshMusicUI();
}

socket.on("music-state", snapshot => {
  applyMusicState(snapshot);
});

$("musicVolume").value = "0.85";
birthdayAudio.volume = 0.85;
$("musicVolume").oninput = () => {
  birthdayAudio.volume = Number($("musicVolume").value);
};

birthdayAudio.addEventListener("loadedmetadata", () => {
  const dur = Number.isFinite(birthdayAudio.duration) ? birthdayAudio.duration : 0;
  $("musicSeek").max = dur > 0 ? String(dur) : "100";
  $("musicTime").textContent = `${formatClock(birthdayAudio.currentTime)} / ${formatClock(dur)}`;
});

birthdayAudio.addEventListener("timeupdate", () => {
  const dur = Number.isFinite(birthdayAudio.duration) ? birthdayAudio.duration : 0;
  if (!isSeekingMusic) {
    if (dur > 0) $("musicSeek").max = String(dur);
    $("musicSeek").value = String(birthdayAudio.currentTime || 0);
  }
  $("musicTime").textContent = `${formatClock(birthdayAudio.currentTime)} / ${formatClock(dur)}`;
});

birthdayAudio.addEventListener("ended", () => {
  if (isHost && joined) {
    socket.emit("music-control", { action: "pause", position: 0, duration: birthdayAudio.duration || 0 });
  }
});

$("musicFile").onchange = async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (!isHost) return toast("Only the room host can upload a shared song.");
  if (f.size > 15 * 1024 * 1024) return toast("Please choose an audio file smaller than 15 MB.");

  $("musicStatus").textContent = "Uploading song for both of you…";
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(room)}/music`, {
      method: "POST",
      headers: {
        "Content-Type": f.type || "audio/mpeg",
        "X-Host-Token": hostToken,
        "X-File-Name": encodeURIComponent(f.name)
      },
      body: f
    });
    const data = await res.json();
    if (!res.ok) {
      refreshMusicUI();
      return toast(data.error || "Could not upload song.");
    }
    await applyMusicState(data.music);
    toast(`Loaded "${data.music.filename}" for both of you. Press ▶ to play together!`);
  } catch {
    refreshMusicUI();
    toast("Upload failed. Check your connection and try again.");
  }
};

$("musicUnlockBtn").onclick = async () => {
  if (!currentMusicSync) return;
  const targetPos = computeTargetMusicPos(currentMusicSync);
  seekAudioSafely(targetPos);
  try {
    await birthdayAudio.play();
    $("musicUnlockBtn").classList.add("hidden");
    refreshMusicUI();
  } catch {
    toast("Tap again to allow audio playback.");
  }
};

$("musicToggle").onclick = async () => {
  if (!currentMusicSync) return toast("Choose an audio file first.");
  if (!isHost) {
    if (birthdayAudio.paused && currentMusicSync.playing) {
      $("musicUnlockBtn").click();
    } else {
      toast(`${hostDisplayName} controls shared playback. Use the volume slider to adjust your audio.`);
    }
    return;
  }

  const dur = Number.isFinite(birthdayAudio.duration) ? birthdayAudio.duration : 0;
  if (birthdayAudio.paused) {
    const pos = birthdayAudio.currentTime || 0;
    try { await birthdayAudio.play(); } catch {}
    socket.emit("music-control", { action: pos > 0.2 ? "resume" : "play", position: pos, duration: dur });
  } else {
    const pos = birthdayAudio.currentTime || 0;
    birthdayAudio.pause();
    socket.emit("music-control", { action: "pause", position: pos, duration: dur });
  }
};

$("musicSeek").addEventListener("input", () => {
  isSeekingMusic = true;
  const dur = Number.isFinite(birthdayAudio.duration) ? birthdayAudio.duration : 0;
  $("musicTime").textContent = `${formatClock(Number($("musicSeek").value))} / ${formatClock(dur)}`;
});

$("musicSeek").addEventListener("change", () => {
  isSeekingMusic = false;
  if (!isHost || !currentMusicSync) return;
  const pos = Number($("musicSeek").value) || 0;
  const dur = Number.isFinite(birthdayAudio.duration) ? birthdayAudio.duration : 0;
  seekAudioSafely(pos);
  socket.emit("music-control", { action: "seek", position: pos, duration: dur });
});

// Real microphone-based candle-blowing detector (Web Audio API, local-only)
const BLOW_DETECTOR_CONFIG = {
  fftSize: 1024,
  smoothingTimeConstant: 0.25,
  warmupMs: 280,
  listenTimeoutMs: 12000,
  sustainedMsRequired: 500,
  minRms: 0.022,
  noiseFloorMultiplier: 2.3,
  maxAdaptiveFloor: 0.16,
  minZcr: 0.075,
  minHighToLowRatio: 0.72,
  minSpectralSpread: 0.22
};

let blowAudioCtx = null;
let blowAnalyser = null;
let blowStream = null;
let blowSourceNode = null;
let ownsBlowStream = false;
let blowRafId = 0;
let blowSessionId = 0;
let blowCloseTimer = 0;

function evaluateBlowFrame(timeData, freqData, sampleRate, noiseFloorRms, cfg = BLOW_DETECTOR_CONFIG) {
  let sumSq = 0;
  let zeroCrossings = 0;
  for (let i = 0; i < timeData.length; i++) {
    const v = timeData[i];
    sumSq += v * v;
    if (i > 0 && ((timeData[i - 1] >= 0 && v < 0) || (timeData[i - 1] < 0 && v >= 0))) {
      zeroCrossings++;
    }
  }
  const rms = Math.sqrt(sumSq / timeData.length);
  const zcr = zeroCrossings / Math.max(1, timeData.length - 1);

  const nyquist = (sampleRate || 48000) / 2;
  const binHz = nyquist / freqData.length;
  const lowStart = Math.max(1, Math.floor(150 / binHz));
  const lowEnd = Math.min(freqData.length - 1, Math.ceil(900 / binHz));
  const highStart = Math.max(lowEnd + 1, Math.floor(1800 / binHz));
  const highEnd = Math.min(freqData.length - 1, Math.ceil(6500 / binHz));
  const spreadStart = Math.max(1, Math.floor(1000 / binHz));

  let lowSum = 0;
  for (let b = lowStart; b <= lowEnd; b++) lowSum += freqData[b];
  const lowMean = lowSum / Math.max(1, lowEnd - lowStart + 1);

  let highSum = 0;
  for (let b = highStart; b <= highEnd; b++) highSum += freqData[b];
  const highMean = highSum / Math.max(1, highEnd - highStart + 1);

  let bandPeak = 0;
  let bandSum = 0;
  const spreadCount = Math.max(1, highEnd - spreadStart + 1);
  for (let b = spreadStart; b <= highEnd; b++) {
    const val = freqData[b];
    bandSum += val;
    if (val > bandPeak) bandPeak = val;
  }
  const bandMean = bandSum / spreadCount;
  const spectralSpread = bandPeak > 8 ? bandMean / bandPeak : 0;

  const rmsThreshold = Math.max(
    cfg.minRms,
    Math.min(cfg.maxAdaptiveFloor, (noiseFloorRms || 0) * cfg.noiseFloorMultiplier)
  );
  const highToLowRatio = highMean / (lowMean + 4);

  const loudEnough = rms >= rmsThreshold;
  const isTurbulentAirflow =
    loudEnough &&
    zcr >= cfg.minZcr &&
    highToLowRatio >= cfg.minHighToLowRatio &&
    spectralSpread >= cfg.minSpectralSpread;

  const isVoicedSpeech = loudEnough && lowMean > highMean * 1.45 && zcr < cfg.minZcr * 1.15;

  return {
    rms,
    zcr,
    rmsThreshold,
    highToLowRatio,
    spectralSpread,
    isTurbulentAirflow,
    isVoicedSpeech
  };
}

function stopBlowDetection() {
  if (blowRafId) {
    cancelAnimationFrame(blowRafId);
    blowRafId = 0;
  }
  if (blowSourceNode) {
    try { blowSourceNode.disconnect(); } catch {}
    blowSourceNode = null;
  }
  if (blowAnalyser) {
    try { blowAnalyser.disconnect(); } catch {}
    blowAnalyser = null;
  }
  if (blowStream && ownsBlowStream) {
    blowStream.getTracks().forEach(t => t.stop());
  }
  blowStream = null;
  ownsBlowStream = false;
  if (blowAudioCtx) {
    try { blowAudioCtx.close(); } catch {}
    blowAudioCtx = null;
  }
}

function describeBlowMicError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Microphone permission was denied. Allow microphone access in your browser and try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found on this device. Connect a mic and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "Your microphone is busy in another app. Close it and try again.";
  }
  if (name === "SecurityError") {
    return "Microphone access requires HTTPS (or localhost).";
  }
  return "Could not start the microphone. Try again or allow microphone access.";
}

async function acquireBlowMicStream() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const err = new Error("Unsupported");
    err.name = window.isSecureContext ? "NotSupportedError" : "SecurityError";
    throw err;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
    return { stream, owned: true };
  } catch (err) {
    const name = err?.name || "";
    if (name === "OverconstrainedError" || name === "TypeError") {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      return { stream, owned: true };
    }
    if ((name === "NotReadableError" || name === "AbortError") && localStream) {
      const liveAudio = localStream.getAudioTracks().find(t => t.readyState === "live" && t.enabled);
      if (liveAudio) {
        return { stream: new MediaStream([liveAudio]), owned: false };
      }
    }
    throw err;
  }
}

function setBlowModalState(state, text) {
  const stage = $("blowMicAnim");
  stage.classList.remove("listening", "detected");
  if (state === "listening") stage.classList.add("listening");
  if (state === "detected") stage.classList.add("detected");
  $("blowStateText").textContent = text;
  $("retryBlowBtn").classList.toggle("hidden", state !== "not-detected");
  if (state === "waiting" || state === "not-detected") {
    $("blowMeterFill").style.width = "0%";
  }
}

async function startBlowDetection() {
  const mySession = ++blowSessionId;
  stopBlowDetection();
  clearTimeout(blowCloseTimer);
  setBlowModalState("waiting", "Allow microphone access to blow your candles.");

  let streamResult;
  try {
    streamResult = await acquireBlowMicStream();
  } catch (err) {
    if (mySession !== blowSessionId) return;
    setBlowModalState("not-detected", describeBlowMicError(err));
    return;
  }

  if (mySession !== blowSessionId || hasBlown || $("blowModal").classList.contains("hidden")) {
    if (streamResult.owned) streamResult.stream.getTracks().forEach(t => t.stop());
    return;
  }

  blowStream = streamResult.stream;
  ownsBlowStream = streamResult.owned;

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    blowAudioCtx = new AudioCtx();
    if (blowAudioCtx.state === "suspended") await blowAudioCtx.resume();
    blowAnalyser = blowAudioCtx.createAnalyser();
    blowAnalyser.fftSize = BLOW_DETECTOR_CONFIG.fftSize;
    blowAnalyser.smoothingTimeConstant = BLOW_DETECTOR_CONFIG.smoothingTimeConstant;

    blowSourceNode = blowAudioCtx.createMediaStreamSource(blowStream);
    blowSourceNode.connect(blowAnalyser);
  } catch (err) {
    stopBlowDetection();
    if (mySession === blowSessionId) {
      setBlowModalState("not-detected", "Could not initialize audio analysis on this browser.");
    }
    return;
  }

  setBlowModalState("listening", "Blow gently towards your microphone...");

  const timeBuf = new Float32Array(blowAnalyser.fftSize);
  const freqBuf = new Uint8Array(blowAnalyser.frequencyBinCount);
  const startedAt = performance.now();
  let lastTick = startedAt;
  let noiseFloorSum = 0;
  let noiseFloorFrames = 0;
  let noiseFloorRms = 0.008;
  let sustainedMs = 0;

  const tick = now => {
    if (mySession !== blowSessionId || hasBlown || !blowAnalyser || $("blowModal").classList.contains("hidden")) {
      return;
    }

    const dt = Math.min(80, Math.max(0, now - lastTick));
    lastTick = now;
    const elapsed = now - startedAt;

    blowAnalyser.getFloatTimeDomainData(timeBuf);
    blowAnalyser.getByteFrequencyData(freqBuf);

    const frame = evaluateBlowFrame(timeBuf, freqBuf, blowAudioCtx.sampleRate, noiseFloorRms);

    if (elapsed < BLOW_DETECTOR_CONFIG.warmupMs) {
      noiseFloorSum += frame.rms;
      noiseFloorFrames++;
      noiseFloorRms = noiseFloorSum / Math.max(1, noiseFloorFrames);
      $("blowMeterFill").style.width = "0%";
      blowRafId = requestAnimationFrame(tick);
      return;
    }

    if (frame.isTurbulentAirflow) {
      sustainedMs += dt;
    } else if (frame.isVoicedSpeech) {
      sustainedMs = Math.max(0, sustainedMs - dt * 1.6);
    } else {
      sustainedMs = Math.max(0, sustainedMs - dt * 0.65);
      // Slowly adapt noise floor when quiet
      if (!frame.isTurbulentAirflow && frame.rms < frame.rmsThreshold * 0.85) {
        noiseFloorRms = noiseFloorRms * 0.96 + frame.rms * 0.04;
      }
    }

    const pct = Math.min(100, Math.round((sustainedMs / BLOW_DETECTOR_CONFIG.sustainedMsRequired) * 100));
    $("blowMeterFill").style.width = `${pct}%`;

    if (sustainedMs >= BLOW_DETECTOR_CONFIG.sustainedMsRequired) {
      stopBlowDetection();
      setBlowModalState("detected", "Your wish is on its way to the stars! ✨");
      $("blowMeterFill").style.width = "100%";
      extinguishCandles(false);
      socket.emit("candle-blown");
      blowCloseTimer = setTimeout(() => $("blowModal").classList.add("hidden"), 1800);
      return;
    }

    if (elapsed >= BLOW_DETECTOR_CONFIG.listenTimeoutMs) {
      stopBlowDetection();
      setBlowModalState(
        "not-detected",
        "I couldn't feel your wish yet! Try blowing a little closer to the microphone. 💗"
      );
      return;
    }

    blowRafId = requestAnimationFrame(tick);
  };

  blowRafId = requestAnimationFrame(tick);
}

function openBlowModal() {
  if (hasBlown) {
    toast("Your wish is already on its way to the stars! ✨");
    return;
  }
  $("blowModalTitle").textContent = `Make a wish, ${herName}! ✨`;
  $("blowModal").classList.remove("hidden");
  startBlowDetection();
}

function cancelBlowModal() {
  blowSessionId++;
  clearTimeout(blowCloseTimer);
  stopBlowDetection();
  $("blowModal").classList.add("hidden");
}

$("cancelBlowBtn").onclick = cancelBlowModal;
$("closeBlowModalX").onclick = cancelBlowModal;
$("retryBlowBtn").onclick = () => startBlowDetection();
window.addEventListener("pagehide", stopBlowDetection);
socket.on("disconnect", stopBlowDetection);

// Lightweight canvas particle effects.
const canvas=$("fxCanvas"), ctx=canvas.getContext("2d"); let particles=[];
function resize(){canvas.width=innerWidth*devicePixelRatio;canvas.height=innerHeight*devicePixelRatio;ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0)}
addEventListener("resize",resize);resize();
function particle(x,y,type="confetti"){if(particles.length>450)particles.shift();particles.push({x,y,type,vx:(Math.random()-.5)*(type==="petal"?1.5:7),vy:type==="petal"?Math.random()*1.7+.5:Math.random()*-8-2,life:100+Math.random()*80,rot:Math.random()*6.28,size:type==="petal"?Math.random()*7+5:Math.random()*7+3,color:["#f4b4ce","#e8a2bd","#f7d9e5","#d9b6f0","#f7d28a"][Math.floor(Math.random()*5)]})}
function launchConfetti(n){for(let i=0;i<n;i++)particle(Math.random()*innerWidth,innerHeight*.3+Math.random()*innerHeight*.2)}
function launchPetals(n){for(let i=0;i<n;i++)particle(Math.random()*innerWidth,-Math.random()*innerHeight*.5,"petal")}
function burstReaction(emoji){for(let i=0;i<18;i++)particle(innerWidth*(.25+Math.random()*.5),innerHeight*.55,"spark");toast(`${emoji}  A little love just crossed the miles.`)}
function fireworks(n){for(let j=0;j<n;j++){const x=innerWidth*(.15+Math.random()*.7),y=innerHeight*(.12+Math.random()*.45);for(let i=0;i<35;i++){const a=i/35*Math.PI*2,s=Math.random()*4+1;particles.push({x,y,vx:Math.cos(a)*s,vy:Math.sin(a)*s,life:55+Math.random()*25,rot:0,size:2+Math.random()*2,color:["#f4b4ce","#f7d28a","#fff0f4","#d9b6f0"][j%4],type:"spark"})}}}
function animate(){ctx.clearRect(0,0,innerWidth,innerHeight);particles=particles.filter(p=>p.life>0&&p.y<innerHeight+30);for(const p of particles){p.x+=p.vx;p.y+=p.vy;p.vy+=p.type==="petal"?.018:.09;p.life--;p.rot+=.05;ctx.save();ctx.translate(p.x,p.y);ctx.rotate(p.rot);ctx.globalAlpha=Math.min(1,p.life/35);ctx.fillStyle=p.color;if(p.type==="petal"){ctx.beginPath();ctx.ellipse(0,0,p.size,p.size*.55,0,0,Math.PI*2);ctx.fill()}else{ctx.fillRect(-p.size/2,-p.size/2,p.size,p.size*.65)}ctx.restore()}requestAnimationFrame(animate)}animate();
