const { io } = require("socket.io-client");

const URL = process.argv[2] || "http://localhost:3000";
const ROOM = (process.argv[3] || "").toUpperCase();
const COUNT = Number(process.argv[4] || 50);

if (!ROOM) {
  console.log("Қолдану: node stress-test.js <URL> <БӨЛМЕ_КОДЫ> <АДАМ_САНЫ>");
  process.exit(1);
}

console.log(`${COUNT} бот ${ROOM} бөлмесіне қосылып жатыр (${URL})...`);

let connectedCount = 0;
let errorLogged = false;

for (let i = 1; i <= COUNT; i++) {
  const s = io(URL);

  s.on("connect", () => {
    connectedCount += 1;
    if (connectedCount === 1 || connectedCount % 25 === 0 || connectedCount === COUNT) {
      console.log(`Қосылды: ${connectedCount}/${COUNT}`);
    }
    s.emit("joinRoom", { roomCode: ROOM, name: `Тест_${i}` });
  });

  s.on("connect_error", (err) => {
    if (!errorLogged) {
      errorLogged = true;
      console.log("ҚОСЫЛУ ҚАТЕСІ:", err.message);
    }
  });

  s.on("gameStarted", () => {
    const timer = setInterval(() => {
      if (!s.connected) return clearInterval(timer);
      const level = Math.floor(15 + Math.random() * 80);
      s.emit("level", level);
    }, 150);
    s.once("gameEnded", () => clearInterval(timer));
  });
}
