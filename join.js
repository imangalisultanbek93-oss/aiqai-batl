const socket = io({ transports: ["websocket", "polling"] });
const $ = id => document.getElementById(id);
const room = new URLSearchParams(location.search).get("room") || "";
$("roomDisplay").textContent = room || "КОД ЖОҚ";

const TOKEN_KEY = room ? `aiqai_player_token_${room.toUpperCase()}` : "aiqai_player_token";
let audioContext, analyser, stream, source, raf, sendTimer, active = false, joined = false;
let currentLevel = 0;
let myToken = sessionStorage.getItem(TOKEN_KEY) || "";
let myName = "";

function formatPlaceText(place, total) {
  const totalText = total ? ` / ${total} қатысушы` : "";
  if (place === 1) return `🥇 1-ОРЫН АЛДЫҢЫЗ! ҚҰТТЫҚТАЙМЫЗ!${totalText}`;
  if (place === 2) return `🥈 2-ОРЫН АЛДЫҢЫЗ!${totalText}`;
  if (place === 3) return `🥉 3-ОРЫН АЛДЫҢЫЗ!${totalText}`;
  return `🏅 ${place}-ОРЫН АЛДЫҢЫЗ!${totalText}`;
}

$("joinBtn").addEventListener("click", () => {
  const name = $("name").value.trim();
  if (!room) { $("error").textContent = "QR-кодтағы бөлме коды табылмады."; return; }
  if (!name) { $("error").textContent = "Атыңызды енгізіңіз."; return; }
  socket.emit("joinRoom", { roomCode: room, name, playerToken: myToken });
});

socket.on("connect", () => {
  if (joined && room && myName) {
    socket.emit("joinRoom", { roomCode: room, name: myName, playerToken: myToken });
  }
});

socket.on("joined", ({ name, playerToken, status }) => {
  joined = true;
  myName = String(name || "").trim();
  if (playerToken) {
    myToken = String(playerToken);
    sessionStorage.setItem(TOKEN_KEY, myToken);
  }
  $("joinCard").classList.add("hidden");
  $("gameCard").classList.remove("hidden");
  $("helloName").textContent = `СӘЛЕМ, ${myName.toUpperCase()}!`;
  if (status === "running") {
    $("playerStatus").textContent = active
      ? "ЖАРЫС ЖҮРІП ЖАТЫР! АЙҚАЙЛА! 🔥"
      : "Жарыс жүріп жатыр. Микрофонды қос!";
  }
});

socket.on("joinError", msg => { $("error").textContent = msg; });

socket.on("gameStarted", () => {
  $("playerStatus").textContent = active
    ? "ЖАРЫС БАСТАЛДЫ! АЙҚАЙЛА! 🔥"
    : "Жарыс басталды. Микрофонды қос!";
});

socket.on("gameEnded", ({ winner, results } = {}) => {
  stopMic();
  const list = Array.isArray(results) ? results : [];
  const total = list.length;

  let myIndex = -1;
  if (myToken) myIndex = list.findIndex(p => p.token === myToken);
  if (myIndex === -1) myIndex = list.findIndex(p => p.id === socket.id);
  if (myIndex === -1 && myName) myIndex = list.findIndex(p => String(p.name || "").trim() === myName);
  if (myIndex === -1 && winner && (winner.token === myToken || winner.id === socket.id)) myIndex = 0;

  if (myIndex !== -1) {
    const place = myIndex + 1;
    const me = list[myIndex] || winner;
    const scoreText = me ? ` • Мәре: ${Math.round(me.progress || 0)}% • Орташа: ${me.score || 0}%` : "";
    $("playerStatus").textContent = `${formatPlaceText(place, total)}${scoreText}`;
  } else {
    $("playerStatus").textContent = winner
      ? `Жарыс аяқталды! 1-орын: ${winner.name}.`
      : "Жарыс аяқталды! Нәтижені экраннан көр.";
  }

  $("micBtn").classList.add("hidden");
});

socket.on("roomClosed", () => {
  sessionStorage.removeItem(TOKEN_KEY);
  $("playerStatus").textContent = "Ойын бөлмесі жабылды.";
  stopMic();
});

$("micBtn").addEventListener("click", async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false
    });
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.35;
    source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);
    active = true;
    $("micBtn").textContent = "🎤 МИКРОФОН ҚОСУЛЫ";
    $("micBtn").disabled = true;
    $("playerStatus").textContent = "Дайын! Жүргізуші бастағанда айқайла!";
    measure();
    sendTimer = setInterval(() => {
      if (active) socket.emit("level", currentLevel);
    }, 100);
  } catch (_e) {
    $("playerStatus").textContent = "Микрофонға рұқсат берілмеді. Браузер баптауынан рұқсат беріп, қайта көр.";
  }
});

function measure() {
  if (!active) return;
  const data = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / data.length);
  currentLevel = Math.max(0, Math.min(100, Math.round(Math.pow(rms, 0.72) * 260)));
  $("myMeter").style.width = currentLevel + "%";
  $("myLevel").textContent = currentLevel + "%";
  raf = requestAnimationFrame(measure);
}

function stopMic() {
  active = false;
  cancelAnimationFrame(raf);
  clearInterval(sendTimer);
  if (stream) stream.getTracks().forEach(t => t.stop());
  if (audioContext && audioContext.state !== "closed") audioContext.close();
}

window.addEventListener("pagehide", stopMic);
