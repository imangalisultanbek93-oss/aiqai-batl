const socket = io({ transports: ["websocket", "polling"] });
const $ = id => document.getElementById(id);

const HOST_ROOM_KEY = "aiqai_host_room_code";
const GAME_DURATION_SEC = 60;

let roomCode = null, started = false, tick = null, seconds = GAME_DURATION_SEC;
let gameEndsAt = 0;
let latestPlayers = [];
let uiTimer = null, raceUiTimer = null;
let lastQrCode = null;
let hasRequestedInitialRoom = false;

let countdownTimer = null;
let isCountingDown = false;

const carEmojis = ["🏎️", "🚙", "🚕", "🚗", "🚓", "🚘"];
const medals = ["🥇", "🥈", "🥉"];
const laneOrder = new Map();

function setRaceMode(active) {
  document.body.classList.toggle("race-mode", Boolean(active));
}

function formatTimer(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function ensureLiveBar() {
  if ($("liveControlBar")) return;
  const bar = document.createElement("div");
  bar.id = "liveControlBar";
  bar.className = "live-control-bar";
  bar.innerHTML = `
    <div class="lcb-left">
      <span class="lcb-pill">⏱️ <b id="liveTimer">${formatTimer(GAME_DURATION_SEC)}</b></span>
      <span class="lcb-pill">👥 <b id="liveCount">0</b></span>
      <span class="lcb-status" id="liveStatus">Күтуде</span>
    </div>
    <div class="lcb-actions">
      <button id="liveStartBtn" type="button" class="lcb-btn lcb-primary" disabled>🔥 Бастау</button>
      <button id="liveStopBtn" type="button" class="lcb-btn lcb-danger">⏹ Өшіру</button>
      <button id="liveFsBtn" type="button" class="lcb-btn">⛶ Толық экран</button>
      <button id="liveHideWinnerBtn" type="button" class="lcb-btn">✖ Жеңімпаз</button>
    </div>
  `;

  const wrap = document.querySelector(".host-wrap") || document.body;
  const raceArena = $("raceArena");
  if (raceArena && raceArena.parentNode) {
    raceArena.parentNode.insertBefore(bar, raceArena);
  } else {
    wrap.prepend(bar);
  }

  $("liveStartBtn").addEventListener("click", () => {
    if ($("startBtn") && !$("startBtn").disabled) $("startBtn").click();
  });
  $("liveStopBtn").addEventListener("click", stopGameOnly);
  $("liveFsBtn").addEventListener("click", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
  $("liveHideWinnerBtn").addEventListener("click", () => {
    $("winnerModal")?.classList.add("hidden");
  });
}

function syncLiveBar() {
  ensureLiveBar();
  const txt = $("timer")?.textContent || formatTimer(seconds);
  if ($("liveTimer")) $("liveTimer").textContent = txt;
  if ($("liveCount")) $("liveCount").textContent = String(latestPlayers.length);
  if ($("liveStatus")) {
    $("liveStatus").textContent = $("status")?.textContent || $("hostMessage")?.textContent || "Дайын";
  }
  if ($("liveStartBtn")) {
    $("liveStartBtn").disabled = started || isCountingDown || latestPlayers.length === 0;
    $("liveStartBtn").textContent = started ? "🔥 Жүріп жатыр" : (isCountingDown ? "⏳ Санақ" : "🔥 Бастау");
  }
}

function setTimerDisplay(sec) {
  seconds = Math.max(0, Math.ceil(Number(sec) || 0));
  const txt = formatTimer(seconds);
  if ($("timer")) $("timer").textContent = txt;
  if ($("liveTimer")) $("liveTimer").textContent = txt;
}

function stopTimerLoop() {
  clearInterval(tick);
  tick = null;
}

function startHostTimer(initialSeconds = GAME_DURATION_SEC, endsAtTimestamp = null) {
  stopTimerLoop();
  const safeSec = Math.max(0, Number(initialSeconds) || GAME_DURATION_SEC);
  gameEndsAt = endsAtTimestamp && Number(endsAtTimestamp) > Date.now()
    ? Number(endsAtTimestamp)
    : Date.now() + safeSec * 1000;

  const updateFromClock = () => {
    const left = Math.max(0, Math.ceil((gameEndsAt - Date.now()) / 1000));
    setTimerDisplay(left);
    if (left <= 0) stopTimerLoop();
  };

  updateFromClock();
  tick = setInterval(updateFromClock, 250);
}

function buildCountdownHtml(secondsLeft) {
  return `
    <div style="max-width:780px;padding:28px;">
      <div style="font-size:clamp(24px,3.4vw,40px);letter-spacing:2px;color:#fff;text-transform:uppercase;margin-bottom:14px;">
        ДАУЫСЫҢДЫ ДАЙЫНДА! 60 СЕК АЙҚАЙ!
      </div>
      <div style="font-size:clamp(115px,21vw,230px);line-height:1;color:#ffd66b;text-shadow:0 0 45px rgba(255,214,107,.55);">
        ${secondsLeft}
      </div>
    </div>
  `;
}

function showCountdownOverlay(secondsLeft) {
  let el = $("countdownOverlay");
  if (!el) {
    el = document.createElement("div");
    el.id = "countdownOverlay";
    el.style.cssText = `
      position:fixed;inset:0;z-index:9998;display:grid;place-items:center;
      background:radial-gradient(circle at center,#331854 0%,#12071f 70%);
      backdrop-filter:blur(8px);font-weight:900;text-align:center;
    `;
    document.body.appendChild(el);
  }
  el.innerHTML = buildCountdownHtml(secondsLeft);
  el.classList.remove("hidden");
}

function hideCountdownOverlay() {
  $("countdownOverlay")?.classList.add("hidden");
}

function cancelCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = null;
  isCountingDown = false;
  hideCountdownOverlay();
}

async function applyRoomCode(code) {
  if (!code) return;
  roomCode = String(code).toUpperCase();
  localStorage.setItem(HOST_ROOM_KEY, roomCode);
  if ($("roomCode")) $("roomCode").textContent = roomCode;
  const url = `${location.origin}/join.html?room=${encodeURIComponent(roomCode)}`;
  if ($("joinUrl")) $("joinUrl").textContent = url;

  if (lastQrCode === roomCode && $("qr")?.querySelector("img")) return;
  lastQrCode = roomCode;

  if (!$("qr")) return;
  const qrEndpoint = "https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=12&data=" + encodeURIComponent(url);
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(qrEndpoint, { signal: controller.signal });
    clearTimeout(t);
    if (!res.ok) throw new Error("QR HTTP error");
    const blob = await res.blob();
    $("qr").innerHTML = "";
    const img = document.createElement("img");
    img.alt = "Ойынға қосылу QR-коды";
    img.src = URL.createObjectURL(blob);
    $("qr").appendChild(img);
  } catch (_e) {
    $("qr").innerHTML = `
      <img alt="QR-код" src="${qrEndpoint}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'qr-placeholder',textContent:'QR уақытша қолжетімсіз. Төмендегі сілтемені бөлісіңіз.'}))">
    `;
  }
}

window.startNewGameSession = function () {
  cancelCountdown();
  stopTimerLoop();
  started = false;
  setRaceMode(false);
  gameEndsAt = 0;
  latestPlayers = [];
  lastQrCode = null;
  localStorage.removeItem(HOST_ROOM_KEY);
  location.reload();
};

const modalReloadBtn = document.querySelector('#winnerModal button[onclick*="reload"]');
if (modalReloadBtn) {
  modalReloadBtn.removeAttribute("onclick");
  modalReloadBtn.addEventListener("click", () => window.startNewGameSession());
}

socket.on("connect", () => {
  const savedCode = (localStorage.getItem(HOST_ROOM_KEY) || "").trim().toUpperCase();
  if (savedCode) {
    if ($("hostMessage")) $("hostMessage").textContent = `${savedCode} бөлмесі қалпына келтірілуде...`; socket.emit("rejoinHost", { roomCode: savedCode }); } else if (!hasRequestedInitialRoom) { hasRequestedInitialRoom = true; socket.emit("createRoom"); } syncLiveBar(); });  socket.on("roomCreated", async ({ roomCode: code }) => { hasRequestedInitialRoom = true; await applyRoomCode(code); syncLiveBar(); });  socket.on("roomNotFound", () => { localStorage.removeItem(HOST_ROOM_KEY); lastQrCode = null; socket.emit("createRoom"); });  socket.on("hostRestored", async (payload = {}) => { const code = payload.roomCode \vert{}\vert{} localStorage.getItem(HOST_ROOM_KEY); await applyRoomCode(code);  latestPlayers = Array.isArray(payload.players) ? payload.players : []; if ($("count")) $("count").textContent = latestPlayers.length;  started = Boolean(payload.started \vert{}\vert{} payload.state === "playing" \vert{}\vert{} payload.state === "running"); if (started) { setRaceMode(true); $("raceArena")?.classList.remove("hidden"); if ($("startBtn")) { $("startBtn").disabled = true; $("startBtn").textContent = "🔥 ЖАРЫС ЖҮРІП ЖАТЫР"; } if ($("status")) $("status").textContent = "АЙҚАЙЛАҢДАР! 🔥"; const leftSec = typeof payload.remainingSeconds === "number" ? payload.remainingSeconds : GAME_DURATION_SEC; startHostTimer(leftSec, payload.endsAt \vert{}\vert{} null); renderRace(latestPlayers); } else { setRaceMode(false); stopTimerLoop(); gameEndsAt = 0; const leftSec = typeof payload.remainingSeconds === "number" ? payload.remainingSeconds : GAME_DURATION_SEC; setTimerDisplay(leftSec); if ($("startBtn")) { $("startBtn").disabled = latestPlayers.length === 0; $("startBtn").textContent = "🔥 ОЙЫНДЫ БАСТАУ"; } if ($("status")) $("status").textContent = "Бөлме қалпына келтірілді"; }  if ($("hostMessage")) { $("hostMessage").textContent = `${roomCode} бөлмесі сақталды.`;
  }

  scheduleListRender();
  syncLiveBar();
});

function getLaneKey(p) {
  return p.token || p.id;
}

function getLaneIndex(key) {
  if (!laneOrder.has(key)) laneOrder.set(key, laneOrder.size);
  return laneOrder.get(key);
}

// 1-орын: алда келе жатқан (progress), тең болса дауысы қатты шыққан (level)
function sortByRaceRating(list) {
  return [...list].sort((a, b) => {
    const progDiff = (Number(b.progress) || 0) - (Number(a.progress) || 0);
    if (progDiff !== 0) return progDiff;

    const levelDiff = (Number(b.level) || 0) - (Number(a.level) || 0);
    if (levelDiff !== 0) return levelDiff;

    const scoreDiff = (Number(b.score) || 0) - (Number(a.score) || 0);
    if (scoreDiff !== 0) return scoreDiff;

    return String(a.name || "").localeCompare(String(b.name || ""), "kk");
  });
}

function stopGameOnly() {
  cancelCountdown();
  started = false;
  stopTimerLoop();
  gameEndsAt = 0;
  setTimerDisplay(GAME_DURATION_SEC);
  if ($("status")) $("status").textContent = "Тоқтатылды";
  if ($("startBtn")) {
    $("startBtn").disabled = latestPlayers.length === 0;
    $("startBtn").textContent = "🔥 ОЙЫНДЫ БАСТАУ";
  }
  setRaceMode(false);
  document.body.classList.remove("race-only-mode");
  $("raceArena")?.classList.add("hidden");
  $("winnerModal")?.classList.add("hidden");
  socket.emit("stopGame");
  syncLiveBar();
}

function renderPlayersList(players) {
  const box = $("players");
  if (!box) return;
  if (!players.length) {
    box.className = "players-empty";
    box.textContent = "Қонақтар QR-кодты сканерлеп қосылғанда, осында көрінеді 👀";
    return;
  }
  const ranked = sortByRaceRating(players);
  box.className = "";
  box.innerHTML = ranked.slice(0, 100).map((p, i) => `
    <div class="player-row">
      <div class="rank">${i === 0 ? "👑" : i + 1}</div>
      <div class="p-name">${escapeHtml(p.name)}</div>
      <div class="bar-bg"><div
