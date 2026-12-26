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
let rejoinFallbackTimer = null;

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

function renderQrFallback(box, url) {
  box.innerHTML = `
    <div style="display:grid;gap:8px;place-items:center;padding:12px;text-align:center;color:#111;">
      <img alt="QR-код" src="https://api.qrserver.com/v1/create-qr-code/?size=420x420&margin=10&data=${encodeURIComponent(url)}" style="max-width:220px;height:auto;border-radius:10px;" onerror="this.remove()">
      <div style="font-size:12px;font-weight:700;word-break:break-all;">${escapeHtml(url)}</div>
    </div>
  `;
}

async function applyRoomCode(code) {
  if (!code) return;
  roomCode = String(code).toUpperCase();
  localStorage.setItem(HOST_ROOM_KEY, roomCode);
  if ($("roomCode")) $("roomCode").textContent = roomCode;
  const url = `${location.origin}/join.html?room=${encodeURIComponent(roomCode)}`;
  if ($("joinUrl")) $("joinUrl").textContent = url;

  const qrBox = $("qr");
  if (!qrBox) return;
  if (lastQrCode === roomCode && qrBox.querySelector("img")) return;
  lastQrCode = roomCode;

  renderQrFallback(qrBox, url);

  const qrEndpoint = "https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=12&data=" + encodeURIComponent(url);
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(qrEndpoint, { signal: controller.signal });
    clearTimeout(t);
    if (!res.ok) throw new Error("QR HTTP error");
    const blob = await res.blob();
    qrBox.innerHTML = "";
    const img = document.createElement("img");
    img.alt = "Ойынға қосылу QR-коды";
    img.src = URL.createObjectURL(blob);
    qrBox.appendChild(img);
  } catch (_e) {
    renderQrFallback(qrBox, url);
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
  clearTimeout(rejoinFallbackTimer);
  const savedCode = (localStorage.getItem(HOST_ROOM_KEY) || "").trim().toUpperCase();
  if (savedCode) {
    if ($("hostMessage")) $("hostMessage").textContent = `${savedCode} бөлмесі қалпына келтірілуде...`;
    socket.emit("rejoinHost", { roomCode: savedCode });
    rejoinFallbackTimer = setTimeout(() => {
      if (!roomCode) {
        localStorage.removeItem(HOST_ROOM_KEY);
        hasRequestedInitialRoom = true;
        socket.emit("createRoom");
      }
    }, 2500);
  } else if (!hasRequestedInitialRoom) {
    hasRequestedInitialRoom = true;
    socket.emit("createRoom");
  }
  syncLiveBar();
});

socket.on("roomCreated", async ({ roomCode: code }) => {
  clearTimeout(rejoinFallbackTimer);
  hasRequestedInitialRoom = true;
  await applyRoomCode(code);
  syncLiveBar();
});

socket.on("roomNotFound", () => {
  clearTimeout(rejoinFallbackTimer);
  localStorage.removeItem(HOST_ROOM_KEY);
  lastQrCode = null;
  roomCode = null;
  socket.emit("createRoom");
});

socket.on("hostRestored", async (payload = {}) => {
  clearTimeout(rejoinFallbackTimer);
  const code = payload.roomCode || localStorage.getItem(HOST_ROOM_KEY);
  await applyRoomCode(code);

  latestPlayers = Array.isArray(payload.players) ? payload.players : [];
  if ($("count")) $("count").textContent = latestPlayers.length;

  started = Boolean(payload.started || payload.state === "playing" || payload.state === "running");
  if (started) {
    setRaceMode(true);
    $("raceArena")?.classList.remove("hidden");
    if ($("startBtn")) {
      $("startBtn").disabled = true;
      $("startBtn").textContent = "🔥 ЖАРЫС ЖҮРІП ЖАТЫР";
    }
    if ($("status")) $("status").textContent = "АЙҚАЙЛАҢДАР! 🔥";
    const leftSec = typeof payload.remainingSeconds === "number" ? payload.remainingSeconds : GAME_DURATION_SEC;
    startHostTimer(leftSec, payload.endsAt || null);
    renderRace(latestPlayers);
  } else {
    setRaceMode(false);
    stopTimerLoop();
    gameEndsAt = 0;
    const leftSec = typeof payload.remainingSeconds === "number" ? payload.remainingSeconds : GAME_DURATION_SEC;
    setTimerDisplay(leftSec);
    if ($("startBtn")) {
      $("startBtn").disabled = latestPlayers.length === 0;
      $("startBtn").textContent = "🔥 ОЙЫНДЫ БАСТАУ";
    }
    if ($("status")) $("status").textContent = "Бөлме қалпына келтірілді";
  }

  if ($("hostMessage")) {
    $("hostMessage").textContent = `${roomCode} бөлмесі сақталды.`;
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
      <div class="bar-bg"><div class="bar-fill" style="width:${p.level}%"></div></div>
      <div class="score">${p.score}%</div>
    </div>`).join("");
}

function scheduleListRender() {
  if (uiTimer) return;
  uiTimer = setTimeout(() => {
    uiTimer = null;
    renderPlayersList(latestPlayers);
  }, 180);
}

function renderRace(players) {
  const ranked = sortByRaceRating(players);
  const container = $("raceLanes");
  if (!container) return;

  const prevRects = new Map();
  [...container.children].forEach(el => {
    prevRects.set(el.dataset.playerKey, el.getBoundingClientRect().top);
  });

  const keepKeys = new Set(ranked.map(getLaneKey));
  [...container.children].forEach(el => {
    if (!keepKeys.has(el.dataset.playerKey)) el.remove();
  });

  const compact = ranked.length > 18;
  ranked.forEach((p, idx) => {
    const key = getLaneKey(p);
    const rankNum = idx + 1;
    const progress = Math.max(0, Math.min(100, Number(p.progress) || 0));
    const level = Math.max(0, Math.min(100, Number(p.level) || 0));
    const laneIdx = getLaneIndex(key);
    let laneEl = container.querySelector(`[data-player-key="${CSS.escape(key)}"]`);

    if (!laneEl) {
      laneEl = document.createElement("div");
      laneEl.dataset.playerKey = key;
      laneEl.style.transition = "transform 320ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 220ms ease";
      laneEl.style.willChange = "transform";
      laneEl.innerHTML = `
        <div class="lane-name"><b class="js-name"></b><span class="js-voice"></span></div>
        <div class="track">
          <div class="track-curb"></div>
          <div class="track-line"></div>
          <div class="race-car js-car" style="transition:left 140ms linear;">${carEmojis[laneIdx % carEmojis.length]}</div>
        </div>
        <div class="lane-progress"><span class="js-speed"></span><b class="js-pct"></b></div>`;
    }

    if (container.children[idx] !== laneEl) {
      container.insertBefore(laneEl, container.children[idx] || null);
    }

    laneEl.className = rankNum === 1 ? "race-lane top-lane rank-1" : (rankNum <= 10 ? "race-lane top-lane" : "race-lane rot-lane");
    laneEl.style.padding = compact ? "4px 8px" : "";
    laneEl.style.minHeight = compact ? "34px" : "";

    const badge = medals[idx] ? `${medals[idx]} ` : "";
    laneEl.querySelector(".js-name").textContent = `${badge}#${rankNum} ${p.name}`;
    laneEl.querySelector(".js-voice").textContent = `${Math.round(level)}% ДАУЫС`;
    laneEl.querySelector(".js-speed").textContent = `ЖЫЛДАМДЫҚ: ${Math.round(level)}%`;
    laneEl.querySelector(".js-pct").textContent = `${Math.round(progress)}%`;
    laneEl.querySelector(".js-car").style.left = `calc(${progress}% * 0.86)`;
  });

  requestAnimationFrame(() => {
    [...container.children].forEach(el => {
      const key = el.dataset.playerKey;
      const oldTop = prevRects.get(key);
      if (oldTop === undefined) return;
      const newTop = el.getBoundingClientRect().top;
      const deltaY = oldTop - newTop;
      if (Math.abs(deltaY) < 1) return;

      el.style.transition = "none";
      el.style.transform = `translateY(${deltaY}px)`;
      el.getBoundingClientRect();
      el.style.transition = "transform 320ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 220ms ease";
      el.style.transform = "";
    });
  });
}

function scheduleRaceRender() {
  if (raceUiTimer) return;
  raceUiTimer = setTimeout(() => {
    raceUiTimer = null;
    if (started) renderRace(latestPlayers);
  }, 120);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderPodium(results = [], fallbackWinner = null) {
  const sourceList = Array.isArray(results) && results.length
    ? results
    : (latestPlayers.length ? sortByRaceRating(latestPlayers) : (fallbackWinner ? [fallbackWinner] : []));
  const list = sourceList.slice(0, 3);
  const labels = ["1-ОРЫН", "2-ОРЫН", "3-ОРЫН"];

  let podiumBox = $("podiumList");
  const card = document.querySelector("#winnerModal .modal-card");
  if (card && !podiumBox) {
    podiumBox = document.createElement("div");
    podiumBox.id = "podiumList";
    podiumBox.style.cssText = "display:grid;gap:10px;margin:16px 0 10px;text-align:left;";
    const scoreEl = $("winnerScore");
    if (scoreEl) scoreEl.insertAdjacentElement("afterend", podiumBox);
    else card.appendChild(podiumBox);
  }

  if (!list.length) {
    if ($("winnerName")) $("winnerName").textContent = "ҚАТЫСУШЫ ЖОҚ";
    if ($("winnerScore")) $("winnerScore").textContent = "";
    if (podiumBox) podiumBox.innerHTML = "";
    return;
  }

  const first = list[0];
  if ($("winnerName")) $("winnerName").textContent = first.name;
  if ($("winnerScore")) {
    $("winnerScore").textContent = `🥇 Мәре: ${Math.round(first.progress || 0)}% • Орташа: ${first.score || 0}%`;
  }

  if (podiumBox) {
    podiumBox.innerHTML = list.map((p, i) => `
      <div style="
        display:flex;align-items:center;justify-content:space-between;gap:12px;
        padding:12px 14px;border-radius:14px;
        background:${i === 0 ? "rgba(255,214,107,.16)" : "rgba(255,255,255,.07)"};
        border:1px solid ${i === 0 ? "rgba(255,214,107,.65)" : "rgba(255,255,255,.16)"};
      ">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          <span style="font-size:24px;line-height:1;">${medals[i] || "🏅"}</span>
          <div style="min-width:0;">
            <div style="font-size:11px;font-weight:900;letter-spacing:1px;color:#ffd66b;">${labels[i] || `${i + 1}-ОРЫН`}</div>
            <div style="font-size:16px;font-weight:900;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.name)}</div>
          </div>
        </div>
        <div style="text-align:right;font-size:12px;font-weight:800;color:#50e5df;white-space:nowrap;">
          ${Math.round(p.progress || 0)}% · ${p.score || 0}%
        </div>
      </div>
    `).join("");
  }
}

socket.on("players", players => {
  latestPlayers = Array.isArray(players) ? players : [];
  if ($("count")) $("count").textContent = latestPlayers.length;
  if ($("startBtn")) $("startBtn").disabled = started || isCountingDown || latestPlayers.length === 0;
  if (!started && latestPlayers.length && $("hostMessage")) {
    $("hostMessage").textContent = "Қатысушылар дайын. Ойынды бастауға болады!";
  }
  scheduleListRender();
  scheduleRaceRender();
  syncLiveBar();
});

$("startBtn")?.addEventListener("click", () => {
  if (started || isCountingDown) return;

  $("winnerModal")?.classList.add("hidden");
  $("raceArena")?.classList.remove("hidden");
  if ($("raceLanes")) $("raceLanes").innerHTML = "";

  let left = 5;
  isCountingDown = true;
  if ($("startBtn")) {
    $("startBtn").disabled = true;
    $("startBtn").textContent = `⏳ БАСТАЛУҒА ${left}...`;
  }
  showCountdownOverlay(left);
  syncLiveBar();

  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    left -= 1;
    if (left > 0) {
      if ($("startBtn")) $("startBtn").textContent = `⏳ БАСТАЛУҒА ${left}...`;
      showCountdownOverlay(left);
      syncLiveBar();
    } else {
      clearInterval(countdownTimer);
      countdownTimer = null;
      isCountingDown = false;
      hideCountdownOverlay();
      socket.emit("startGame");
      syncLiveBar();
    }
  }, 1000);
});

socket.on("hostError", msg => {
  cancelCountdown();
  if ($("hostMessage")) $("hostMessage").textContent = msg;
  syncLiveBar();
});

socket.on("gameStarted", (payload = {}) => {
  cancelCountdown();
  started = true;
  setRaceMode(true);
  $("winnerModal")?.classList.add("hidden");
  $("raceArena")?.classList.remove("hidden");
  if ($("raceLanes")) $("raceLanes").innerHTML = "";
  renderRace(latestPlayers);
  if ($("startBtn")) {
    $("startBtn").disabled = true;
    $("startBtn").textContent = "🔥 ЖАРЫС ЖҮРІП ЖАТЫР";
  }
  if ($("status")) $("status").textContent = "АЙҚАЙЛАҢДАР! 🔥";
  const dur = Number(payload.duration) || GAME_DURATION_SEC;
  const endsAt = payload.endsAt
    ? Number(payload.endsAt)
    : (payload.startedAt ? Number(payload.startedAt) + dur * 1000 : null);
  startHostTimer(dur, endsAt);
  syncLiveBar();
});

socket.on("gameEnded", ({ winner, results } = {}) => {
  cancelCountdown();
  stopTimerLoop();
  gameEndsAt = 0;
  started = false;
  setRaceMode(false);
  setTimerDisplay(0);
  if ($("status")) $("status").textContent = "ЖАРЫС АЯҚТАЛДЫ!";
  if ($("startBtn")) {
    $("startBtn").disabled = latestPlayers.length === 0;
    $("startBtn").textContent = "🔥 ОЙЫНДЫ БАСТАУ";
  }
  renderPodium(results, winner);
  $("winnerModal")?.classList.remove("hidden");
  syncLiveBar();
});

socket.on("roomClosed", () => {
  cancelCountdown();
  stopTimerLoop();
  setRaceMode(false);
  localStorage.removeItem(HOST_ROOM_KEY);
  alert("Жүргізуші бөлмені жапты.");
});

ensureLiveBar();
syncLiveBar();
