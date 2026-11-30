#!/usr/bin/env node
/**
 * Andora MCP connector.
 *
 * Connects an AI assistant (Claude, Cursor, VS Code, ...) to the Andora desktop app
 * (https://getandora.in), which manages Android phones from a Windows PC. This file is a
 * RELAY, nothing more: it reads MCP JSON-RPC messages on stdin, POSTs each one to the
 * Andora app running on this PC (http://127.0.0.1:<port>/mcp), and writes the reply to
 * stdout. Every tool runs inside the app, under the app's own permissions, Pro checks and
 * limits. Nothing is sent anywhere except 127.0.0.1.
 *
 * Where the address comes from: Andora writes `mcp.json` in its data folder when you turn on
 * Settings > AI assistants. It holds the port, a random access token, and how to start
 * Andora. This script reads that file; it never writes it.
 *
 * Before the token is sent, the program on that port has to prove it is Andora: the script
 * sends a random challenge WITHOUT the token and checks the answer is
 * HMAC-SHA256(token, "andora-mcp-proof:" + challenge). So another program sitting on the
 * port while Andora is closed never receives the token. If Andora is not running, the script
 * starts it (the command Andora itself recorded in mcp.json) and waits for it.
 *
 * Requires Node.js 18 or newer. No dependencies.
 */
'use strict'

const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const readline = require('readline')
const { spawn, execFile } = require('child_process')

const VERSION = '1.0.0'
const MCP_PATH = '/mcp'
const HEARTBEAT_MS = 10000
const LAUNCH_WAIT_MS = 30000
const H = {
  challenge: 'x-andora-challenge',
  proof: 'x-andora-proof',
  bridge: 'x-andora-bridge',
  heartbeat: 'x-andora-heartbeat',
  heartbeatEnd: 'x-andora-heartbeat-end',
}

const INSTALL = 'Andora is not installed on this PC, or AI assistants were never turned on in it. Install Andora from https://getandora.in, open it, and turn on Settings > AI assistants > "Allow AI assistants".'
const TURN_ON = 'Andora\'s AI assistant server is off. Open Andora, go to Settings > AI assistants and turn on "Allow AI assistants".'
const NO_ANSWER = 'Andora did not answer. Open Andora and check Settings > AI assistants.'
const LOST = 'Andora stopped while handling this request, so it may or may not have finished. Check before trying again.'

function log(...a) { process.stderr.write('[andora-mcp] ' + a.join(' ') + '\n') }

// ── Finding Andora's mcp.json ──

/**
 * Every place Andora keeps mcp.json: the installer and portable builds use
 * %APPDATA%\Andora; the Microsoft Store build's AppData is redirected to its package folder.
 * ANDORA_USER_DATA points at another data folder (Andora started with --user-data-dir).
 * When several exist, the most recently written one is the Andora in use.
 */
function configCandidates() {
  if (process.env.ANDORA_USER_DATA) return [path.join(process.env.ANDORA_USER_DATA, 'mcp.json')]
  const out = []
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  out.push(path.join(appData, 'Andora', 'mcp.json'))
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  try {
    for (const pkg of fs.readdirSync(path.join(local, 'Packages'))) {
      if (/andora/i.test(pkg)) out.push(path.join(local, 'Packages', pkg, 'LocalCache', 'Roaming', 'Andora', 'mcp.json'))
    }
  } catch { /* no Packages folder */ }
  return out
}

/** The current config, or null when there is none. Never throws. */
function readConfig() {
  let best = null
  for (const file of configCandidates()) {
    try {
      const st = fs.statSync(file)
      if (!best || st.mtimeMs > best.mtime) best = { file, mtime: st.mtimeMs }
    } catch { /* not there */ }
  }
  if (!best) return null
  try {
    // A BOM (Notepad saves one) must not make the file unreadable.
    const raw = JSON.parse(fs.readFileSync(best.file, 'utf8').replace(/^\uFEFF/, ''))
    const port = Number(raw.port)
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof raw.token !== 'string' || raw.token.length < 32) return null
    return { enabled: raw.enabled === true, port, token: raw.token, launch: raw.launch, startError: raw.startError }
  } catch {
    return null
  }
}

// ── Talking to Andora ──

function rawPost(port, headers, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: MCP_PATH, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode || 0, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
      res.on('error', reject)
    })
    req.on('error', reject)
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error('no answer')))
    req.end(payload)
  })
}

function proofFor(token, challenge) {
  return crypto.createHmac('sha256', token).update('andora-mcp-proof:' + challenge).digest('base64url')
}

/** Whether the program on `port` is the Andora holding `token`, asked WITHOUT sending the token. */
async function isAndoraOn(port, token) {
  const challenge = crypto.randomBytes(24).toString('base64url')
  try {
    const r = await rawPost(port, { [H.challenge]: challenge }, '{}', 3000)
    const got = Buffer.from(String(r.headers[H.proof] || ''))
    const want = Buffer.from(proofFor(token, challenge))
    return got.length === want.length && crypto.timingSafeEqual(got, want)
  } catch {
    return false
  }
}

class NotAndora extends Error {}

/** Sends `payload` with the token, only to a server that has just proved it is Andora. */
async function post(cfg, payload) {
  if (!(await isAndoraOn(cfg.port, cfg.token))) throw new NotAndora()
  return rawPost(cfg.port, { Authorization: 'Bearer ' + cfg.token, [H.bridge]: '1' }, payload, 0)
}

/** "This assistant is still connected" for Andora's Settings panel. Never throws. */
async function heartbeat(name, end) {
  try {
    const cfg = readConfig()
    if (!cfg || !cfg.enabled || !(await isAndoraOn(cfg.port, cfg.token))) return
    await rawPost(cfg.port, { Authorization: 'Bearer ' + cfg.token, [end ? H.heartbeatEnd : H.heartbeat]: encodeURIComponent(name) }, '', 3000)
  } catch { /* Andora closed: the status lapses by itself */ }
}

// ── Starting Andora ──

function startAndora(launch) {
  return new Promise((resolve) => {
    try {
      if (launch && typeof launch.exe === 'string' && Array.isArray(launch.args)) {
        if (!fs.existsSync(launch.exe)) return resolve(false)
        const child = spawn(launch.exe, launch.args, { detached: true, stdio: 'ignore', windowsHide: false })
        child.on('error', () => resolve(false))
        child.unref()
        return resolve(true)
      }
      if (launch && typeof launch.startApp === 'string' && process.platform === 'win32') {
        // Microsoft Store apps cannot be started by path: find the Start menu entry, open it through the shell.
        const name = launch.startApp.replace(/'/g, "''")
        const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', `(Get-StartApps -Name '${name}' | Select-Object -First 1).AppID`], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
          const appId = String(stdout || '').trim()
          if (err || !appId) return resolve(false)
          const explorer = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
          const child = spawn(explorer, ['shell:AppsFolder\\' + appId], { detached: true, stdio: 'ignore' })
          child.on('error', () => resolve(false))
          child.unref()
          resolve(true)
        })
        return
      }
    } catch { /* fall through */ }
    resolve(false)
  })
}

let launching = null
/** Starts Andora once (callers during a start share it) and waits until it answers. */
function launchAndWait() {
  if (launching) return launching
  launching = (async () => {
    const startedAt = Date.now()
    const cfg = readConfig()
    if (!cfg || !(await startAndora(cfg.launch))) return { up: false, reason: NO_ANSWER }
    while (Date.now() - startedAt < LAUNCH_WAIT_MS) {
      await new Promise((r) => setTimeout(r, 500))
      const now = readConfig()
      if (now && await isAndoraOn(now.port, now.token)) return { up: true }
      const se = now && now.startError
      if (se && se.at >= startedAt) return { up: false, reason: `Andora is open, but ports ${se.from} to ${se.to} are all in use, so AI assistants cannot reach it. Close the program using them, or restart the PC.` }
    }
    return { up: false, reason: NO_ANSWER }
  })().finally(() => { launching = null })
  return launching
}

// ── The relay ──

function messagesFromReply(contentType, body) {
  if (!body.trim()) return []
  if (contentType.includes('text/event-stream')) {
    const out = []
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n')
      if (!data) continue
      try { out.push(JSON.parse(data)) } catch { /* not JSON */ }
    }
    return out
  }
  try {
    const parsed = JSON.parse(body)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

function main() {
  const write = (msg) => { fs.writeSync(1, JSON.stringify(msg) + '\n') }
  const errorReply = (id, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: -32000, message } })
  let clientName = ''
  let beatTimer = null

  const forward = async (line) => {
    let parsed
    try { parsed = JSON.parse(line) } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    const batch = Array.isArray(parsed) ? parsed : [parsed]
    const ids = batch.filter((m) => m && typeof m === 'object' && m.id !== undefined && m.id !== null && typeof m.method === 'string').map((m) => m.id)
    const failAll = (message) => { for (const id of ids) write(errorReply(id, message)) }

    if (process.platform !== 'win32') { failAll('Andora runs on Windows. Install it on a Windows PC from https://getandora.in.'); return }
    let cfg = readConfig()
    if (!cfg) { failAll(INSTALL); return }
    if (!cfg.enabled) { failAll(TURN_ON); return }

    let res
    try {
      res = await post(cfg, line)
    } catch (e) {
      // Sent, then lost: it may have run, so it is never sent again (an install or a delete must not repeat).
      if (!(e instanceof NotAndora)) { failAll(LOST); return }
      const started = await launchAndWait()
      if (!started.up) { failAll(started.reason); return }
      cfg = readConfig()
      try {
        res = await post(cfg, line)
      } catch (e2) {
        failAll(e2 instanceof NotAndora ? NO_ANSWER : LOST)
        return
      }
    }
    const replies = messagesFromReply(res.contentType, res.body)
    if (ids.length === 0) return
    if (res.status >= 400 || replies.length === 0) {
      const reason = replies[0] && replies[0].error && replies[0].error.message
      failAll(reason || `Andora answered HTTP ${res.status}.`)
      return
    }
    for (const r of replies) write(r)
    if (!clientName) {
      const init = batch.find((m) => m && m.method === 'initialize')
      const n = init && init.params && init.params.clientInfo && init.params.clientInfo.name
      if (typeof n === 'string' && n.trim()) {
        clientName = n.trim().slice(0, 80)
        heartbeat(clientName, false)
        beatTimer = setInterval(() => heartbeat(clientName, false), HEARTBEAT_MS)
        if (beatTimer.unref) beatTimer.unref()
      }
    }
    const answered = new Set(replies.map((r) => r.id))
    for (const id of ids) if (!answered.has(id)) write(errorReply(id, 'Andora returned no answer for this request.'))
  }

  if (process.argv.includes('--version')) { process.stdout.write(VERSION + '\n'); return }
  const pending = new Set()
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    const p = forward(line).catch((e) => log('relay failed:', e && e.message ? e.message : String(e))).finally(() => pending.delete(p))
    pending.add(p)
  })
  rl.once('close', async () => {
    await Promise.allSettled([...pending])
    if (beatTimer) clearInterval(beatTimer)
    if (clientName) await Promise.race([heartbeat(clientName, true), new Promise((r) => setTimeout(r, 3000))])
    process.exit(0)
  })
}

if (require.main === module) main()
module.exports = { readConfig, configCandidates, proofFor, isAndoraOn, messagesFromReply, VERSION }
