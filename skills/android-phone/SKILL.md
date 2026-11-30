---
name: android-phone
description: Use when the user asks to do something on their Android phone or tablet (install or remove an app, copy files, take a screenshot or recording, read logs, change a setting, tap through an app, test an app's performance). Explains how to drive the phone through Andora's tools.
---

# Working with the user's Android phone through Andora

Andora's tools act on Android devices connected to this Windows PC by USB or Wi-Fi.

1. **Start with `list_devices`.** When exactly one device is connected, `serial` can be left out of every other call. A device in state `unauthorized` is waiting for the user to tap **Allow** on the phone; tell them.
2. **To operate the phone, look first.** Call `read_screen`: it lists every text, button and switch on screen with its centre (`x`, `y`). Tap that centre with `tap`, then call `read_screen` again to see what changed. Use `take_screenshot` when the app draws its own UI (games, video players), where `read_screen` finds little.
3. **Typing:** tap the field, then `type_text`. Only plain ASCII can be typed through adb.
4. **If the screen is off or locked,** the tools say so. `press_key` with `wake` turns the screen on; Andora cannot enter a PIN or pattern, so ask the user to unlock.
5. **Ask before changing the phone.** Uninstalling, disabling apps, clearing data, deleting or moving files, killing processes, restarting and shell commands change the phone: confirm with the user first.
6. **Pro and limits.** Some tools need Andora Pro, and the free plan has daily limits. When a tool says so, tell the user rather than retrying.

If no tool works and the reply says Andora is not installed or AI assistants are off, the user needs to install Andora from https://getandora.in and turn on **Settings > AI assistants > Allow AI assistants**.
