/** Stand-in for the transcription service in the phone tests. The words it "hears" are set with PUT /reply. */
import fs from 'node:fs';
import http from 'node:http';

const log = process.argv[2] || 'requests.log';
fs.writeFileSync(log, '');
let reply = {};

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'x-jar-backend': 'jar-compute' }); res.end(JSON.stringify(value)); };
    if (req.url === '/reply') { reply = JSON.parse(String(body) || '{}'); return send(200, {}); }
    if (req.url === '/health') return send(200, { ok: true });
    const riff = body.indexOf('RIFF');
    const entry = { url: req.url, auth: String(req.headers.authorization).slice(0, 14), agent: req.headers['user-agent'], reply: reply.text };
    if (riff > 0) {
      const size = body.readUInt32LE(riff + 40);
      let peak = 0;
      for (let i = riff + 44; i + 1 < Math.min(riff + 44 + size, body.length); i += 2) peak = Math.max(peak, Math.abs(body.readInt16LE(i)));
      const fields = Object.fromEntries([...body.toString('latin1').matchAll(/name="(\w+)"\r\n\r\n([^\r]*)/g)].map((m) => [m[1], m[2]]));
      Object.assign(entry, { rate: body.readUInt32LE(riff + 24), seconds: size / 32000, peak, fields });
    }
    fs.appendFileSync(log, `${JSON.stringify(entry)}\n`);
    if (riff < 0) return send(400, { error: { message: 'file missing' } });
    const { text = 'We meet at nine.', status = 200, delay = 600 } = reply;
    setTimeout(() => send(status, status === 200 ? { text, language: 'english', duration: entry.seconds } : { error: { message: 'broken' } }), delay);
  });
}).listen(8898, '127.0.0.1');
