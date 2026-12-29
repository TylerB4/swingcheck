// Fake PiTrac web server for testing PiSwing without the hardware.
// Serves ws://127.0.0.1:8080/ws like PiTrac: sends the current shot on connect,
// then a new "Hit" every few seconds. Run: node piswing/scripts/fake-pitrac.mjs
import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT || 8080);
const EVERY = Number(process.env.EVERY_MS || 4000);
let shotId = 100;

function frame(text) {
  const data = Buffer.from(text);
  const len = data.length;
  const head = len < 126 ? Buffer.from([0x81, len]) : Buffer.from([0x81, 126, len >> 8, len & 255]);
  return Buffer.concat([head, data]);
}

function shot(hit) {
  return {
    speed: +(100 + Math.random() * 10).toFixed(1),
    carry: 0,
    launch_angle: +(16 + Math.random() * 2).toFixed(1),
    side_angle: +(-2 + Math.random() * 3).toFixed(1),
    back_spin: Math.round(6200 + Math.random() * 800),
    side_spin: Math.round(200 + Math.random() * 700),
    result_type: hit ? "Hit" : "Waiting for ball...",
    message: "",
    timestamp: new Date().toISOString(),
    shot_id: hit ? ++shotId : shotId,
    images: [],
  };
}

const server = http.createServer((_, res) => res.writeHead(404).end());
server.on("upgrade", (req, socket) => {
  if (req.url !== "/ws") return socket.destroy();
  const accept = crypto
    .createHash("sha1")
    .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.write(frame(JSON.stringify(shot(true)))); // stale shot on connect, like PiTrac
  const t = setInterval(() => socket.write(frame(JSON.stringify(shot(true)))), EVERY);
  socket.on("close", () => clearInterval(t));
  socket.on("error", () => clearInterval(t));
  socket.on("data", (b) => {
    if ((b[0] & 0x0f) === 8) socket.end(); // close frame
  });
  console.log("client connected");
});
server.listen(PORT, "127.0.0.1", () => console.log(`fake PiTrac on ws://127.0.0.1:${PORT}/ws`));
