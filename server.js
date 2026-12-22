const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const QRCode = require("qrcode");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });
const PORT = process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/$/, "");
app.use(express.static(path.join(__dirname, "public")));
app.get("/play", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "play.html"));
});

app.get("/host", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "host.html"));
});

let players = new Map();
let race = { state: "waiting", endsAt: 0, duration: 60, winnerId: null };
let tickTimer = null;

function snapshot() {
  return {
    players: [...players.values()].map(p => ({ id:p.id, name:p.name, distance:p.distance, taps:p.taps })),
    race: { state:race.state, endsAt:race.endsAt, duration:race.duration, winnerId:race.winnerId }
  };
}
function broadcast() { io.emit("state", snapshot()); }
function cleanName(v) {
  return String(v || "").trim().replace(/[<>]/g, "").slice(0, 24);
}
function endRace() {
  if (race.state !== "running") return;
  race.state = "finished";
  race.endsAt = Date.now();
  const sorted = [...players.values()].sort((a,b)=>b.distance-a.distance || b.taps-a.taps);
  race.winnerId = sorted[0]?.id || null;
  clearInterval(tickTimer);
  tickTimer = null;
  broadcast();
}
io.on("connection", socket => {
  socket.emit("state", snapshot());
  socket.on("join", rawName => {
    const name = cleanName(rawName);
    if (!name) return socket.emit("joinError", "Введите имя участника.");
    if (race.state === "running") return socket.emit("joinError", "Гонка уже началась. Подождите следующего раунда.");
    if (players.size >= 200) return socket.emit("joinError", "Участников уже 200 — мест больше нет.");
    // A reconnect with the same socket replaces only that socket's own entry.
    players.set(socket.id, { id:socket.id, name, distance:0, taps:0 });
    socket.emit("joined", { id:socket.id, name });
    broadcast();
  });
  socket.on("tap", () => {
    const p = players.get(socket.id);
    if (!p || race.state !== "running") return;
    p.taps++;
    // Each tap advances the sled. Cap the per-event gain to prevent accidental huge jumps.
    p.distance = Math.min(100, p.distance + 0.18);
    socket.emit("tapAccepted");
    broadcast();
  });
  socket.on("disconnect", () => {
    // Keep registered racer in the standings if phone temporarily loses connection.
    broadcast();
  });
});
app.get("/config", async (req,res) => {
  const url = PUBLIC_URL || `${req.protocol}://${req.get("host")}`;
  try { res.json({ playerUrl: `${url}/play`, qr: await QRCode.toDataURL(`${url}/play`, { margin:1, width:280 }) }); }
  catch { res.json({ playerUrl:`${url}/play`, qr:null }); }
});
app.post("/api/start", (req,res) => {
  if (race.state === "running") return res.status(409).json({error:"Гонка уже идёт"});
  if (!players.size) return res.status(400).json({error:"Сначала пусть участники зарегистрируются"});
  for (const p of players.values()) { p.distance=0; p.taps=0; }
  race = { state:"running", endsAt:Date.now()+60000, duration:60, winnerId:null };
  clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    if (Date.now() >= race.endsAt) endRace();
    else io.emit("clock", Math.max(0, Math.ceil((race.endsAt-Date.now())/1000)));
  }, 100);
  broadcast();
  res.json({ok:true});
});
app.post("/api/reset", (req,res) => {
  clearInterval(tickTimer); tickTimer=null;
  race = { state:"waiting", endsAt:0, duration:60, winnerId:null };
  players.clear();
  broadcast();
  res.json({ok:true});
});
server.listen(PORT, "0.0.0.0", () => console.log(`Sleigh race running on port ${PORT}`));
