/* eslint-disable */
/**
 * The connector against a fake Andora on 127.0.0.1, run as a real child process over stdio.
 *
 * Covers: relays requests and replies (plain JSON and SSE); the token is sent ONLY after the
 * server proves it is Andora, and never to an impostor on the port; Andora's Settings panel
 * hears the assistant's name (heartbeat) and its goodbye; no mcp.json -> install message;
 * AI assistants off -> turn-on message; Andora closed -> started with the command it recorded,
 * then answered; a request sent and then lost is never re-sent; notifications get no reply;
 * a parse error gets one. Windows only (the connector refuses elsewhere, which is checked too).
 *
 * Usage: node test/connector-test.js
 */
const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')

const CONNECTOR = path.join(__dirname, '..', 'server', 'andora-mcp.js')
let pass = 0, fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}${detail !== undefined ? ` -> ${JSON.stringify(detail).slice(0, 300)}` : ''}`) }
}
const proof = (token, ch) => crypto.createHmac('sha256', token).update('andora-mcp-proof:' + ch).digest('base64url')

/** A fake Andora: answers the proof, then tools/list and tools/call with the token. */
function fakeAndora(token, { sse = false, impostor = false, dropCall = false } = {}) {
  const seen = { tokens: [], heartbeats: [], ends: [], bodies: [] }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => body += c)
    req.on('end', () => {
      const auth = req.headers.authorization
      if (auth) seen.tokens.push(auth)
      if (req.headers['x-andora-challenge'] && !auth) {
        // An impostor answers anything, with a wrong proof.
        res.writeHead(401, { 'x-andora-proof': impostor ? 'nope' : proof(token, req.headers['x-andora-challenge']) })
        return res.end()
      }
      if (auth !== `Bearer ${token}`) { res.writeHead(401); return res.end() }
      if (req.headers['x-andora-heartbeat']) { seen.heartbeats.push(decodeURIComponent(req.headers['x-andora-heartbeat'])); res.writeHead(204); return res.end() }
      if (req.headers['x-andora-heartbeat-end']) { seen.ends.push(decodeURIComponent(req.headers['x-andora-heartbeat-end'])); res.writeHead(204); return res.end() }
      seen.bodies.push(body)
      const msg = JSON.parse(body)
      if (msg.id === undefined) { res.writeHead(202); return res.end() }
      if (dropCall && msg.method === 'tools/call') { req.socket.destroy(); return }
      const result = msg.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'andora', version: 't' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'list_devices' }] }
        : { content: [{ type: 'text', text: 'PHONE1' }] }
      const reply = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })
      if (sse) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(`event: message\ndata: ${reply}\n\n`) }
      else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(reply) }
    })
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, seen })))
}

/** Runs the connector with `dataDir` as Andora's data folder, sends `lines`, collects replies. */
function runConnector(dataDir, lines, { waitMs = 4000, closeAfter = true } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CONNECTOR], { env: { ...process.env, ANDORA_USER_DATA: dataDir }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', d => out += d)
    child.stderr.on('data', d => err += d)
    for (const l of lines) child.stdin.write(l + '\n')
    const want = lines.map(l => { try { const m = JSON.parse(l); return m.id } catch { return null } }).filter(id => id !== undefined).length
    const started = Date.now()
    const t = setInterval(() => {
      const got = out.split('\n').filter(Boolean).length
      if (got >= want || Date.now() - started > waitMs) {
        clearInterval(t)
        if (closeAfter) child.stdin.end()
        setTimeout(() => { try { child.kill() } catch {} ; resolve({ replies: out.split('\n').filter(Boolean).map(l => JSON.parse(l)), err }) }, 800)
      }
    }, 100)
  })
}

const INIT = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '9' } } })
const LIST = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
const CALL = JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_devices', arguments: {} } })
const NOTE = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })

async function main() {
  if (process.platform !== 'win32') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    const r = await runConnector(dir, [LIST])
    check('outside Windows: says Andora runs on Windows', /runs on Windows/.test(r.replies[0]?.error?.message || ''), r.replies)
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
  const token = crypto.randomBytes(32).toString('base64url')
  const writeCfg = (dir, cfg) => fs.writeFileSync(path.join(dir, 'mcp.json'), '﻿' + JSON.stringify(cfg))

  console.log('== relaying to Andora ==')
  for (const sse of [false, true]) {
    const a = await fakeAndora(token, { sse })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    writeCfg(dir, { enabled: true, port: a.port, token })
    const r = await runConnector(dir, [INIT, NOTE, LIST, CALL])
    const by = Object.fromEntries(r.replies.map(m => [m.id, m]))
    check(`${sse ? 'SSE' : 'JSON'} reply: initialize answered by Andora`, by[1]?.result?.serverInfo?.name === 'andora', r.replies)
    check(`${sse ? 'SSE' : 'JSON'} reply: tools/list relayed`, by[2]?.result?.tools?.[0]?.name === 'list_devices')
    check(`${sse ? 'SSE' : 'JSON'} reply: tools/call relayed`, by[3]?.result?.content?.[0]?.text === 'PHONE1')
    check('a notification gets no reply', r.replies.length === 3, r.replies.length)
    check('a BOM in mcp.json does not break it', !!by[1])
    if (!sse) {
      check('Andora hears the assistant\'s name (Settings shows it connected)', a.seen.heartbeats.includes('claude-code'), a.seen.heartbeats)
      check('...and its goodbye when the assistant closes it', a.seen.ends.includes('claude-code'), a.seen.ends)
    }
    a.server.close()
  }

  console.log('== the token goes only to Andora ==')
  {
    const imp = await fakeAndora(token, { impostor: true })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    writeCfg(dir, { enabled: true, port: imp.port, token, launch: { exe: path.join(dir, 'missing.exe'), args: [] } })
    const r = await runConnector(dir, [LIST])
    check('an impostor on the port never receives the token', imp.seen.tokens.length === 0, imp.seen.tokens)
    check('...and the assistant is told Andora did not answer', /did not answer/.test(r.replies[0]?.error?.message || ''), r.replies)
    imp.server.close()
  }

  console.log('== not installed, turned off ==')
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    let r = await runConnector(dir, [LIST])
    check('no mcp.json: tells the user to install Andora and turn assistants on', /getandora\.in/.test(r.replies[0]?.error?.message || '') && /Allow AI assistants/.test(r.replies[0]?.error?.message || ''), r.replies)
    writeCfg(dir, { enabled: false, port: 47326, token })
    r = await runConnector(dir, [LIST])
    check('assistants off: says where to turn them on', /server is off/.test(r.replies[0]?.error?.message || ''), r.replies)
    fs.writeFileSync(path.join(dir, 'mcp.json'), '{not json')
    r = await runConnector(dir, [LIST])
    check('a broken mcp.json reads as not set up, not a crash', /getandora\.in/.test(r.replies[0]?.error?.message || ''), r.replies)
  }

  console.log('== Andora closed: started with the command it recorded ==')
  {
    // "Andora" here is a tiny node script that starts the fake server on the recorded port.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    const port = 40000 + Math.floor(Math.random() * 20000)
    const starter = path.join(dir, 'start-andora.js')
    fs.writeFileSync(starter, `
      const http = require('http'), crypto = require('crypto')
      const token = ${JSON.stringify(token)}
      http.createServer((req, res) => { let b=''; req.on('data', c => b += c); req.on('end', () => {
        const ch = req.headers['x-andora-challenge']
        if (ch && !req.headers.authorization) { res.writeHead(401, { 'x-andora-proof': crypto.createHmac('sha256', token).update('andora-mcp-proof:' + ch).digest('base64url') }); return res.end() }
        const m = b ? JSON.parse(b) : {}
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { started: true } }))
      }) }).listen(${port}, '127.0.0.1')
      setTimeout(() => process.exit(0), 15000)
    `)
    writeCfg(dir, { enabled: true, port, token, launch: { exe: process.execPath, args: [starter] } })
    const r = await runConnector(dir, [LIST], { waitMs: 12000 })
    check('Andora was started and the request answered', r.replies[0]?.result?.started === true, r)
  }

  console.log('== a request lost mid-call is not sent twice ==')
  {
    const a = await fakeAndora(token, { dropCall: true })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    writeCfg(dir, { enabled: true, port: a.port, token })
    const r = await runConnector(dir, [CALL])
    check('the assistant is told it may or may not have run', /may or may not have finished/.test(r.replies[0]?.error?.message || ''), r.replies)
    check('...and it was sent exactly once', a.seen.bodies.filter(b => /tools\/call/.test(b)).length === 1, a.seen.bodies.length)
    a.server.close()
  }

  console.log('== malformed input ==')
  {
    const a = await fakeAndora(token)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'andora-conn-'))
    writeCfg(dir, { enabled: true, port: a.port, token })
    const r = await runConnector(dir, ['{oops', LIST])
    check('a parse error is answered, and the next request still works', r.replies.some(m => m.error?.code === -32700) && r.replies.some(m => m.id === 2 && m.result), r.replies)
    a.server.close()
  }

  console.log('== the plugin ships the same connector ==')
  {
    const npmCopy = fs.readFileSync(CONNECTOR, 'utf8').replace(/^#![^\n]*\n/, '')
    const pluginCopy = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'server', 'andora-mcp.js'), 'utf8')
    check('plugin/server/andora-mcp.js is the npm connector without its #! line', pluginCopy === npmCopy)
    check('the plugin copy has no #! line (the directory refuses one)', !pluginCopy.startsWith('#!'))
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (pass + fail < 18) { console.log(`FAIL  only ${pass + fail} checks ran`); process.exit(1) }
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error('CRASH', e); process.exit(1) })
