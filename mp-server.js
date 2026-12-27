// 我嘞个骚邦啊 · 零依赖联机小服务（Node.js >= 16 即可直接运行，无需 npm install）
// 功能：1) 同端口伺服联机版 HTML（朋友浏览器打开 http://房主IP:8787/ 直接玩）
//       2) RFC6455 WebSocket 按房间/收件人转发消息（房主客户端为权威 Listen Server）
//       3) GET /api/info 返回本机所有局域网 IPv4，供页面生成“一键复制 IP/链接”
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.WLK_MP_PORT || 8787);
const DIR = __dirname;
const GAME_FILES = ['BASELINE-5v5-联机版.html', 'index.html', 'BASELINE-5v5.html'];

function getLanIps() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const it of (list || [])) {
      if ((it.family === 'IPv4' || it.family === 4) && !it.internal && !out.includes(it.address)) out.push(it.address);
    }
  }
  // 优先返回常见家庭/办公局域网段（192.168 / 10 / 172.16-31），把虚拟网卡地址排后面
  const rank = (ip) => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : (ip.startsWith('172.16.') || ip.startsWith('172.2') || ip.startsWith('172.30') || ip.startsWith('172.31')) ? 2 : 3;
  return out.sort((a, b) => rank(a) - rank(b));
}
function serveGameHtml(res) {
  const f = GAME_FILES.map((n) => path.join(DIR, n)).find((p) => fs.existsSync(p));
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('未找到 BASELINE-5v5-联机版.html，请把它与本服务放在同一目录。'); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(fs.readFileSync(f));
}
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (u.pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, port: PORT, ips: getLanIps() }));
    return;
  }
  serveGameHtml(res);
});

// ---------- 极简 RFC6455 帧编解码（仅文本/关闭/Ping/Pong，支持分片与 16/64 位长度） ----------
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const clients = new Set();
function wsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) { header = Buffer.from([0x80 | opcode, len]); }
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payloadBuf]);
}
function sendText(c, str) {
  if (c.socket.writable) { try { c.socket.write(wsFrame(1, Buffer.from(str, 'utf8'))); } catch {} }
}
function parseClientFrames(c) {
  // 返回本次解出的完整文本字符串数组，保留不足一帧的字节在 c.buf
  const msgs = [];
  let b = c.buf, offset = 0;
  while (offset + 2 <= b.length) {
    const fin = (b[offset] & 0x80) !== 0, op = b[offset] & 0x0f, masked = (b[offset + 1] & 0x80) !== 0;
    let len = b[offset + 1] & 0x7f, headLen = 2;
    if (len === 126) { if (offset + 4 > b.length) break; len = b.readUInt16BE(offset + 2); headLen = 4; }
    else if (len === 127) { if (offset + 10 > b.length) break; len = Number(b.readBigUInt64BE(offset + 2)); headLen = 10; }
    const maskLen = masked ? 4 : 0;
    if (offset + headLen + maskLen + len > b.length) break;
    let payload = Buffer.from(b.subarray(offset + headLen + maskLen, offset + headLen + maskLen + len));
    if (masked) {
      const key = b.subarray(offset + headLen, offset + headLen + 4);
      for (let i = 0; i < payload.length; i++) payload[i] ^= key[i % 4];
    }
    offset += headLen + maskLen + len;
    if (op === 8) { c.closeFrame = true; }
    else if (op === 9) { try { c.socket.write(wsFrame(0xA, payload)); } catch {} }
    else if (op === 1 || op === 0) {
      if (op === 1) { c.fragParts = []; c.fragActive = true; }
      c.fragParts.push(payload);
      if (fin) { msgs.push(Buffer.concat(c.fragParts).toString('utf8')); c.fragParts = []; c.fragActive = false; }
    }
  }
  c.buf = b.subarray(offset);
  return msgs;
}
function cleanupClient(c) {
  if (c.cleaned) return; c.cleaned = true;
  clients.delete(c);
  try { c.socket.destroy(); } catch {}
  if (c.room && c.peerId) {
    const notice = JSON.stringify({ kind: 'ws-peer-left', room: c.room, from: c.peerId });
    for (const o of clients) if (o !== c && o.room === c.room) sendText(o, notice);
  }
}
server.on('upgrade', (req, socket, head) => {
  if (!String(req.url || '').startsWith('/ws') && req.url !== '/') { /* 仍允许连接 */ }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const c = { socket, buf: head && head.length ? Buffer.from(head) : Buffer.alloc(0), room: null, peerId: null, fragParts: [] };
  clients.add(c);
  const handleData = (chunk) => {
    c.buf = Buffer.concat([c.buf, chunk]);
    const msgs = parseClientFrames(c);
    for (const text of msgs) {
      let msg = null; try { msg = JSON.parse(text); } catch { continue; }
      if (msg.kind === 'ws-register') {
        // 同一 peerId 重连时踢掉旧连接
        for (const o of clients) if (o !== c && o.peerId === msg.from && o.room === msg.room) cleanupClient(o);
        c.room = String(msg.room || ''); c.peerId = String(msg.from || '');
        continue;
      }
      if (!c.room) continue;
      const raw = text; // 原文透传，避免重复序列化开销
      for (const o of clients) {
        if (o === c || o.room !== c.room || !o.peerId || o.peerId === msg.from) continue;
        if (msg.to && msg.to !== '*' && o.peerId !== msg.to) continue;
        sendText(o, raw);
      }
    }
    if (c.closeFrame) { try { socket.end(wsFrame(8, Buffer.alloc(0))); } catch {} cleanupClient(c); }
  };
  socket.on('data', handleData);
  socket.on('close', () => cleanupClient(c));
  socket.on('error', () => cleanupClient(c));
  socket.on('end', () => cleanupClient(c));
  if (c.buf.length) { const buf = c.buf; c.buf = Buffer.alloc(0); handleData(buf); }
});

// 空闲心跳（浏览器原生 WebSocket 会自动回 Pong）
setInterval(() => { for (const c of clients) { if (c.socket.writable) { try { c.socket.write(wsFrame(9, Buffer.alloc(0))); } catch {} } } }, 25000).unref();

let boundPort = PORT;
function onListening() {
  const ips = getLanIps();
  console.log('==============================================================');
  console.log('  我嘞个骚邦啊 · 联机服务已启动（端口 ' + boundPort + '）');
  console.log('  房主本机游戏页面打开后，把下面任一地址发给同一 Wi-Fi 的朋友：');
  for (const ip of ips) console.log('    http://' + ip + ':' + boundPort + '/');
  console.log('    http://localhost:' + boundPort + '/  （本机测试）');
  console.log('  建议房主直接通过上面的 http://IP:' + boundPort + '/ 打开游戏建房，');
  console.log('  这样邀请链接可直接复制（ws://地址会自动跟随页面）。');
  console.log('==============================================================');
}
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE' && boundPort < PORT + 10) {
    boundPort++;
    console.log('端口 ' + (boundPort - 1) + ' 已被占用，自动改用端口 ' + boundPort + ' ...');
    setTimeout(() => { server.close(() => {}); server.listen(boundPort, '0.0.0.0', onListening); }, 120);
  } else {
    console.error('服务启动失败：', err && err.message ? err.message : err);
  }
});
server.listen(boundPort, '0.0.0.0', onListening);
