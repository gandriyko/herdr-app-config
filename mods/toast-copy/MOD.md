---
name: toast-copy
summary: Notifications (clone of toast) where Herdr's "<agent> finished" and its sound are switches in Settings > Look, on by default.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/toast-copy
install: copy the folder mods/toast-copy into ~/.config/herdr-app/mods/toast-copy, then the layout and settings.json keys under Settings and data
place: none
needs: []
shared_keys: []
reads_keys: []
commands: [the notification's own action on a click]
---

## What it does
Draws every notification: Herdr's own and each `notify()` from a mod. A click runs its action and closes it. Cloned from the stock `toast` mod (Herdr 0.1.21).

The change from the stock mod: a notification whose title ends with " finished" (Herdr's "Claude Code finished") follows two layout options. With `finished_toasts` off it closes itself as it opens and is never drawn. With `finished_sound` on the mod plays `done.mp3`. Errors, an agent that needs you and the mods' notifications stay as they were.

## Files
- main.js: the whole view; `isFinished()` picks the notification the options apply to.
- done.mp3: the finish sound, Herdr's own (copied out of the 0.1.21 app).
- silent.mp3: 0.1 s of silence that replaces Herdr's own finish sound.
- mod.json: title "Notifications", cloned_from toast 0.1.21.
- gpui-kit.d.ts, jsconfig.json: editor typings.

## Settings and data
At the root of the layout: `"toast": "toast-copy"` and the switches in `options` (`"kind": "switch"`, `"default": true`): `finished_toasts`, `finished_sound`. Without the options the notification shows and the mod plays no sound.

In `settings.json`: `"sounds": { "enabled": true, "done": "mods/toast-copy/silent.mp3" }`. Without `done` Herdr's own finish sound plays whatever `finished_sound` says.

Props from the app: `{ title, body, level, icon, action, timeout, overlay }`.

## Notes
- `sounds.enabled` off (Play sounds in Settings > Alerts) also silences `finished_sound`.
- `sounds.done` applies to every layout: in one without this mod a finish is silent. The Play button for "An agent finished" in Alerts plays the silence.
- A `notify()` from a mod with a title ending in " finished" follows the options too.
- Without the `toast` key in the layout Herdr uses the stock mod.
