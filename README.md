# Ordy's Active Time Events

A FoundryVTT module for Final Fantasy XIV-style Active Time Events. The GM pops a quick-time prompt onto players' screens during a cutscene or a big moment in a fight. It works with any game system.

The prompt follows FFXIV's layout: a round button, the event's title over a red bar, a MANEUVER/REACTION label with a countdown timer, and the instruction in a dark pill underneath. The timer turns red and pulses in the last quarter.

- **Click**: one big button. Press it (or Space / Enter) before the timer runs out.
- **Mash (survive)**: a gauge drains on its own. Mash to keep it from emptying until the timer ends.
- **Mash (fill)**: fill the gauge to the top before the timer ends.
- **Mash (struggle)**: a desperate struggle. The gauge starts at 70%, and the pull grows steadily. It peaks for the last 20% of the time, when the screen edges pulse red and the prompt says "Hold on!". Survive by keeping the gauge above empty until time runs out.

Each player's own browser runs the timer, so lag can't make anyone fail. Results are posted to chat and sent back to macros, so you can act on them (damage, conditions, and so on).

## Install

Paste this manifest link into Foundry's "Install Module" box (or the Forge Bazaar's "Install From Manifest"):

```
https://raw.githubusercontent.com/OrdeliaLys/FoundryVTT-Active-Time-Event/main/module.json
```

## The GM window

You can open it in any of these ways:

- type `/ate` in chat
- click the lightning bolt in the token tools on the left
- run a macro: `game.modules.get("ordelia-ate").api.toggle();`
- assign a hotkey under Configure Controls

Pick the kind of event, type a prompt, set the seconds and (for mash) the difficulty, choose players, then press **Start**. Leave every box unticked to send it to all connected players. **Selected tokens** ticks the owners of the tokens you have selected. **Try it** shows the prompt on your screen only. **Stop** closes it everywhere.

The bottom of the window shows who has answered, then the results.

## Chat commands (GM only)

| Type in chat | What happens |
|---|---|
| `/ate` | Opens the GM window |
| `/ate click 4 Dodge the debris!` | Click event, 4 seconds |
| `/ate mash 8 Hold the door!` | Mash event (survive), 8 seconds |
| `/ate fill 6 Break free!` | Mash event (fill), 6 seconds |
| `/ate struggle 12 Hold on!` | Mash event (struggle), 12 seconds |
| `/ate stop` | Closes the prompt on every screen |

The seconds and the prompt are optional.

## Macros

`start` returns everyone's results, so a macro can react to them:

```js
const ate = game.modules.get("ordelia-ate").api;

const results = await ate.start({
  mode: "mash",           // "click" or "mash"
  goal: "survive",        // mash only: "survive" or "fill"
  prompt: "Hold the door!",
  duration: 8,            // seconds
  difficulty: "normal",   // "easy", "normal" or "hard"
  players: []             // user ids; empty = every connected player
});

for (const r of results) {
  // r = { userId, name, responded, success, score }
  if (!r.success) ChatMessage.create({ content: `${r.name} gets knocked back!` });
}
```

Other functions: `ate.test({...})` (your screen only), `ate.stop()`, `ate.open()`, `ate.close()`, `ate.toggle()`.

## Settings

**World (GM):** warning banner length (the gold "ACTIVE TIME MANEUVER" shown before each prompt; 0 turns it off), default time limit, default mash difficulty, where results are posted (everyone / whisper to GM / off), start sound.

- **Prompt font (optional):** a font file in your Foundry Data folder for the MANEUVER label and the timer. Leave it empty to use the built-in wide font.

**Per player:**
- **Hold instead of mash**: holding Space or the button counts as steady mashing. It's easier on the hands.
- **Event sound volume**

## Difficulty

| Preset | Gauge drain per second | Each press adds | Presses/sec to hold steady |
|---|---|---|---|
| Very Easy | 12% | 6% | 2 |
| Easy | 18% | 6% | 3 |
| Normal | 25% | 5% | 5 |
| Hard | 35% | 5% | 7 |
| Very Hard | 45% | 5% | 9 |
| Extreme | 55% | 5% | 11 |

With the presets, Survive starts the gauge at 50%, and Fill starts it empty and drains at half speed. Struggle starts at 70%, with the pull at 0.6× the preset's drain, rising to 1.6× by the last 20% (Normal: 3 presses/sec rising to 8).

**Custom** (in the GM window's Difficulty list) lets you set the exact numbers: drain per second, how much each press adds, and where the gauge starts. For Struggle there's also **Peak/s**, the drain during the last 20%; the drain climbs from Drain/s up to it. They're used exactly as given in both Survive and Fill. The window shows how many presses a second that works out to. From a macro:

```js
ate.start({ mode: "mash", difficulty: "custom", drain: 30, gain: 4, start: 70 });
```

## Updating the zip

Foundry installs from `module.zip`. After changing any file, rebuild it from the repo folder:

```
zip -r module.zip module.json scripts styles
```

Raise `version` in `module.json` so Foundry notices the update.

## Using your own font

The built-in display font is Michroma, which looks like Eurostile Extended. To use a different font:

1. Put the `.ttf`, `.otf` or `.woff2` file in your Foundry **Data** folder, for example `Data/fonts/`. On Windows that's usually `%localappdata%\FoundryVTT\Data\fonts`.
2. In **Configure Settings → Ordy's Active Time Events**, click the folder icon next to **Prompt font** and pick the file.

Keep commercial fonts in your own Data folder rather than in this repo: the repo is public.

## Credits

- Michroma font by Vernon Adams and the Michroma Project Authors, licensed under the SIL Open Font License 1.1. See `fonts/OFL-Michroma.txt`.
