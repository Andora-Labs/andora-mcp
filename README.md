# Andora for AI assistants

Use your Android phones and tablets from Claude, Cursor, VS Code and other AI assistants, through
[Andora](https://getandora.in), the Windows app for managing Android devices from a PC.

Ask things like *"Install the APK in my Downloads on my phone"*, *"Take a screenshot"*, *"Record the
screen for 30 seconds"*, *"Open Settings and turn on dark theme"*, *"Copy today's photos to my
desktop"*, *"Why does my app crash? Read the log"* or *"Benchmark this game for a minute"*.

## What you need

- A Windows 10 or 11 PC with **Andora** installed: <https://getandora.in>
- In Andora: **Settings > AI assistants > Allow AI assistants**
- An Android phone connected by USB (with USB debugging on) or over Wi-Fi
- Node.js 18 or newer (Claude Code and most assistants already have it)

Some tools need Andora Pro, and the free plan has daily limits on installs, file transfers and
screenshots. The assistant tells you when a tool needs Pro.

## Install

**Claude Code**

```
/plugin install andora --marketplace Andora-Labs/andora-mcp
```

**Cursor, VS Code, Claude Desktop and other MCP clients**: add a stdio server that runs
`npx -y andora-mcp@1.0.0`, for example:

```json
{ "mcpServers": { "andora": { "command": "npx", "args": ["-y", "andora-mcp@1.0.0"] } } }
```

Andora's own **Settings > AI assistants** page can also add itself to Claude Desktop, Claude Code and
Cursor with one click.

## What it can do

48 tools: list devices and their status; install, open, stop, disable, restore, uninstall and export
apps; browse, copy, move and delete files; screenshots, screen recording and Instant Replay; read and
clear logcat; run shell commands; processes; developer settings; Wi-Fi pairing; game benchmarks; and
controlling the phone (read what is on screen, tap, swipe, type, press keys, open links).

## What this plugin runs, sends and fetches

- It runs **one file**, [`server/andora-mcp.js`](server/andora-mcp.js), with Node.js. It has no
  dependencies and is short enough to read.
- It **reads** Andora's `mcp.json` (in `%APPDATA%\Andora`, or the Microsoft Store app's data folder)
  for the local port, access token and how to start Andora. It never writes it.
- It **sends** each request from the assistant to the Andora app on `127.0.0.1` (this PC) and
  nothing anywhere else. Before sending the token, it checks the program on that port proves it is
  Andora (an HMAC challenge), so the token never reaches another program.
- If Andora is not running, it **starts** Andora with the command Andora recorded in `mcp.json`.
- It fetches nothing from the internet. What Andora itself does is covered by its
  [privacy policy](https://getandora.in/privacy).

The phone work itself happens inside the Andora app, which is not part of this repository.

## This repository

- `plugin/`: the Claude plugin (what Claude Code and the Claude directory install).
- `server/andora-mcp.js`: the connector, published to npm as `andora-mcp`. The plugin carries the same
  file without its `#!` line; the test checks they match.
- `server.json`: the MCP Registry entry, `in.getandora/andora`.

## Support

support@getandora.in, or <https://getandora.in/support>.

## License

MIT. See [LICENSE](LICENSE).
