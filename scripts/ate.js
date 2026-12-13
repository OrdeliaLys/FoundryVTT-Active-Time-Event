/* ==========================================================================
   Ordy's Active Time Events
   Final Fantasy XIV-style quick-time prompts for FoundryVTT.

   This is the main file. It talks to Foundry (settings, chat, sockets),
   keeps track of results on the GM's side, and hands the prompt itself to
   overlay.js and the GM window to panel.js.

   How it flows:
     1. The GM starts an event (window, /ate command or macro).
     2. A socket message tells the chosen players' browsers to show the prompt.
     3. Each player's browser runs its own timer and sends back the result.
     4. The GM's browser collects the results and posts them to chat.

   Chat commands (GM only):
     /ate                              -> opens the GM window
     /ate click 4 Dodge the debris!    -> click prompt, 4 seconds
     /ate mash 8 Hold the door!        -> mash prompt (survive), 8 seconds
     /ate fill 6 Break free!           -> mash prompt (fill the gauge), 6 seconds
     /ate struggle 12 Hold on!         -> mash prompt that gets harder, 12 seconds
     /ate stop                         -> closes any prompt on everyone's screen

   From a macro (the results come back, so you can act on them):
     const ate = game.modules.get("ordelia-ate").api;
     const results = await ate.start({
       mode: "mash",            // "click" or "mash"
       goal: "survive",         // mash only: "survive", "fill" or "struggle"
       prompt: "Hold the door!",
       duration: 8,             // seconds
       difficulty: "normal",    // veryEasy, easy, normal, hard, veryHard, extreme or custom
       // with difficulty "custom":
       //   drain: 25,             // % the gauge empties per second
       //   gain: 5,               // % each press adds
       //   start: 50,             // % the gauge starts at
       //   peak: 60,              // struggle only: drain % at the last 20%
       warning: 1.5,            // seconds of warning banner first (optional)
       players: []              // user ids; empty = every connected player
     });
     // results = [{ userId, name, success, score, responded }]
   ========================================================================== */

import { showPrompt, closePrompt, DIFFICULTIES, normalizeGoal } from "./overlay.js";
import { createPanel } from "./panel.js";

const MODULE_ID = "ordelia-ate";
const SOCKET_NAME = `module.${MODULE_ID}`;

// Extra time the GM waits for answers after the timer ends, for slow connections.
const GRACE_MS = 4000;

// Events the GM is waiting on: id -> { event, players, results, resolve, timeout }
const pending = new Map();

let panel = null;


/* --------------------------------------------------------------------------
   1. SETUP
   -------------------------------------------------------------------------- */

Hooks.once("init", () => {
  registerSettings();

  game.keybindings.register(MODULE_ID, "open", {
    name: "Open or close the Active Time Event window",
    editable: [],
    restricted: true, // GM only
    onDown: () => {
      togglePanel();
      return true;
    }
  });

  game.modules.get(MODULE_ID).api = {
    start,
    test,
    stop,
    open: openPanel,
    close: () => panel?.close(),
    toggle: togglePanel,
    difficulties: [...Object.keys(DIFFICULTIES), "custom"]
  };
});

Hooks.once("ready", () => {
  game.socket.on(SOCKET_NAME, handleSocketMessage);
  applyDisplayFont();
});

// Loads the font picked in the settings (if any) and tells the CSS to use it.
// Without one, the CSS falls back to the bundled wide font.
async function applyDisplayFont() {
  const path = game.settings.get(MODULE_ID, "displayFont");
  const root = document.documentElement;
  if (!path) {
    root.style.removeProperty("--ate-display-font");
    return;
  }
  try {
    const url = path.startsWith("http") || path.startsWith("/") ? path : `/${path}`;
    const face = new FontFace("ATE Custom", `url("${encodeURI(url)}")`);
    await face.load();
    document.fonts.add(face);
    root.style.setProperty("--ate-display-font", `"ATE Custom", "ATE Display"`);
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not load the prompt font "${path}".`, error);
    root.style.removeProperty("--ate-display-font");
  }
}

Hooks.on("chatMessage", (chatLog, message) => {
  const text = toPlainText(message);
  const match = text.match(/^\/ate(?:\s+([\s\S]+))?$/i);
  if (!match) return;

  if (!game.user.isGM) {
    ui.notifications.warn("Only the GM can start Active Time Events.");
    return false;
  }

  const args = match[1]?.trim();
  if (!args) {
    openPanel();
    return false;
  }

  // /ate <click|mash|fill|struggle|stop> [seconds] [prompt]
  const parts = args.match(/^(click|mash|fill|struggle|stop)(?:\s+(\d+(?:\.\d+)?))?(?:\s+([\s\S]+))?$/i);
  if (!parts) {
    ui.notifications.warn("Try: /ate click 4 Dodge!   /ate mash 8 Resist!   /ate fill 6 Break free!   /ate struggle 12 Hold on!   /ate stop");
    return false;
  }
  const kind = parts[1].toLowerCase();
  if (kind === "stop") {
    stop();
    return false;
  }
  start({
    mode: kind === "click" ? "click" : "mash",
    goal: kind === "fill" || kind === "struggle" ? kind : "survive",
    duration: parts[2] ? Number(parts[2]) : undefined,
    prompt: parts[3] ?? ""
  });
  return false;
});

// A lightning-bolt button in the token tools on the left (GM only).
// Foundry changed the shape of this list in v13, so both shapes are handled.
Hooks.on("getSceneControlButtons", (controls) => {
  try {
    if (!game.user?.isGM) return;
    const tool = {
      name: MODULE_ID,
      title: "Active Time Events",
      icon: "fa-solid fa-bolt",
      button: true,
      visible: true
    };
    if (Array.isArray(controls)) {
      const tokenTools = controls.find((control) => control.name === "token");
      tokenTools?.tools.push({ ...tool, onClick: () => togglePanel() });
    } else {
      const tokenTools = controls.tokens ?? controls.token;
      if (!tokenTools?.tools) return;
      tokenTools.tools[MODULE_ID] = {
        ...tool,
        order: Object.keys(tokenTools.tools).length,
        onChange: () => togglePanel()
      };
    }
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not add the toolbar button.`, error);
  }
});


/* --------------------------------------------------------------------------
   2. SETTINGS
   -------------------------------------------------------------------------- */

function registerSettings() {
  game.settings.register(MODULE_ID, "duration", {
    name: "Default time limit (seconds)",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 1, max: 30, step: 0.5 },
    default: 5
  });

  game.settings.register(MODULE_ID, "warning", {
    name: "Warning banner (seconds)",
    hint: "Shows a gold \"ACTIVE TIME MANEUVER\" banner for this long before the prompt, so nobody is caught off guard. 0 turns it off.",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 0, max: 3, step: 0.25 },
    default: 1.5
  });

  game.settings.register(MODULE_ID, "difficulty", {
    name: "Default mash difficulty",
    hint: "How fast the gauge drains compared to how much each press adds. The GM window also has a Custom option with exact numbers.",
    scope: "world",
    config: true,
    type: String,
    choices: Object.fromEntries(Object.entries(DIFFICULTIES).map(([id, d]) => [id, d.label])),
    default: "normal"
  });

  game.settings.register(MODULE_ID, "chatResults", {
    name: "Post results to chat",
    scope: "world",
    config: true,
    type: String,
    choices: {
      everyone: "Everyone sees them",
      gm: "Whisper to the GM",
      off: "Don't post"
    },
    default: "everyone"
  });

  game.settings.register(MODULE_ID, "sound", {
    name: "Sound when an event starts",
    hint: "Path to a sound file. Leave empty for no sound.",
    scope: "world",
    config: true,
    type: String,
    filePicker: "audio",
    default: "sounds/notify.wav"
  });

  game.settings.register(MODULE_ID, "displayFont", {
    name: "Prompt font (optional)",
    hint: "A .ttf, .otf or .woff2 file in your Foundry Data folder, used for the MANEUVER label and the timer. Leave empty for the built-in wide font.",
    scope: "world",
    config: true,
    type: String,
    filePicker: "font",
    default: "",
    onChange: () => applyDisplayFont()
  });

  // ---- Per-player settings (each player sets their own) ----
  game.settings.register(MODULE_ID, "holdMode", {
    name: "Hold instead of mash",
    hint: "For mash events, holding Space or the button counts as steady mashing. Easier on the hands.",
    scope: "client",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "volume", {
    name: "Event sound volume",
    scope: "client",
    config: true,
    type: Number,
    range: { min: 0, max: 1, step: 0.05 },
    default: 0.6
  });
}


/* --------------------------------------------------------------------------
   3. STARTING AND STOPPING EVENTS (GM side)
   -------------------------------------------------------------------------- */

// Starts an event and returns a promise with everyone's results.
function start(options = {}) {
  if (!game.user.isGM) {
    ui.notifications.warn("Only the GM can start Active Time Events.");
    return Promise.resolve([]);
  }

  const event = normalizeEvent(options);
  const players = choosePlayers(options.players);
  if (players.length === 0) {
    ui.notifications.warn("No connected players to send the event to.");
    return Promise.resolve([]);
  }

  return new Promise((resolve) => {
    const entry = { event, players, results: new Map(), resolve, timeout: null };
    pending.set(event.id, entry);

    // If someone never answers (closed their tab, lost connection), stop
    // waiting a little after the timer would have ended.
    entry.timeout = setTimeout(() => finishEvent(event.id), (event.warning + event.duration) * 1000 + GRACE_MS);

    game.socket.emit(SOCKET_NAME, { action: "start", event, to: players.map((user) => user.id) });
    panel?.showProgress(entry);
  });
}

// Runs the prompt on the GM's own screen only, to try it out.
function test(options = {}) {
  const event = normalizeEvent(options);
  playStartSound();
  showPrompt(event, {
    holdMode: game.settings.get(MODULE_ID, "holdMode"),
    onDone: (result) => ui.notifications.info(`Test: ${result.success ? "success" : "failed"}${scoreText(event, result)}`)
  });
}

// Closes any prompt on every screen and stops waiting for results.
function stop() {
  if (!game.user.isGM) return;
  game.socket.emit(SOCKET_NAME, { action: "stop" });
  closePrompt();
  for (const id of [...pending.keys()]) finishEvent(id);
}

// Fills in anything missing and keeps values sensible.
function normalizeEvent(options) {
  const mode = options.mode === "mash" ? "mash" : "click";
  const duration = Number(options.duration);
  return {
    id: foundry.utils.randomID(),
    mode,
    goal: normalizeGoal(options.goal),
    prompt: String(options.prompt ?? "").slice(0, 200),
    duration: Number.isFinite(duration) && duration > 0
      ? Math.min(60, duration)
      : game.settings.get(MODULE_ID, "duration"),
    difficulty: DIFFICULTIES[options.difficulty] || options.difficulty === "custom"
      ? options.difficulty
      : game.settings.get(MODULE_ID, "difficulty"),
    drain: numberOrNull(options.drain),
    gain: numberOrNull(options.gain),
    start: numberOrNull(options.start),
    peak: numberOrNull(options.peak),
    warning: Number.isFinite(Number(options.warning)) && options.warning !== null && options.warning !== undefined
      ? Math.min(5, Math.max(0, Number(options.warning)))
      : game.settings.get(MODULE_ID, "warning")
  };
}

// Players to send to: the ids given, or every connected non-GM player.
function choosePlayers(ids) {
  const connected = game.users.filter((user) => user.active && !user.isGM);
  if (!Array.isArray(ids) || ids.length === 0) return connected;
  return connected.filter((user) => ids.includes(user.id));
}

// Called when everyone has answered, or when time (plus grace) runs out.
function finishEvent(id) {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  clearTimeout(entry.timeout);

  const results = entry.players.map((user) => {
    const answer = entry.results.get(user.id);
    return {
      userId: user.id,
      name: user.name,
      responded: Boolean(answer),
      success: answer?.success ?? false,
      score: answer?.score ?? null
    };
  });

  postResults(entry.event, results);
  panel?.showResults(entry.event, results);
  entry.resolve(results);
}

async function postResults(event, results) {
  const where = game.settings.get(MODULE_ID, "chatResults");
  if (where === "off") return;

  const rows = results.map((result) => {
    const icon = !result.responded ? "—" : result.success ? "✔" : "✘";
    const status = !result.responded ? "No response" : result.success ? "Success" : "Failed";
    const css = !result.responded ? "none" : result.success ? "success" : "fail";
    return `<li class="ate-result-${css}"><span>${icon}</span> <strong>${escapeHtml(result.name)}</strong>: ${status}${escapeHtml(scoreText(event, result))}</li>`;
  }).join("");

  const title = event.prompt ? escapeHtml(event.prompt) : (event.mode === "click" ? "Quick reaction" : "Resist");
  const content = `
    <div class="ate-chat">
      <div class="ate-chat-header">Active Time Event</div>
      <div class="ate-chat-title">${title}</div>
      <ul>${rows}</ul>
    </div>`;

  const data = { content, speaker: { alias: "Active Time Event" } };
  if (where === "gm") data.whisper = game.users.filter((user) => user.isGM).map((user) => user.id);
  await ChatMessage.create(data);
}

function scoreText(event, result) {
  if (!result || result.score === null || result.score === undefined) return "";
  if (event.mode === "click") return result.success ? ` (${(result.score / 1000).toFixed(2)}s)` : "";
  return ` (gauge ${result.score}%)`;
}


/* --------------------------------------------------------------------------
   4. SOCKET MESSAGES (everyone)
   -------------------------------------------------------------------------- */

function handleSocketMessage(message) {
  if (!message?.action) return;

  // A player's browser: show the prompt and report back.
  if (message.action === "start") {
    if (!message.to?.includes(game.user.id)) return;
    const event = message.event;
    playStartSound();
    showPrompt(event, {
      holdMode: game.settings.get(MODULE_ID, "holdMode"),
      onDone: (result) => {
        game.socket.emit(SOCKET_NAME, {
          action: "result",
          id: event.id,
          userId: game.user.id,
          success: Boolean(result.success),
          score: result.score
        });
      }
    });
    return;
  }

  if (message.action === "stop") {
    closePrompt();
    return;
  }

  // The GM's browser: collect a result. If several GMs are connected,
  // only the one that started the event has it in its list.
  if (message.action === "result") {
    const entry = pending.get(message.id);
    if (!entry || !game.user.isGM) return;
    if (!entry.players.some((user) => user.id === message.userId)) return;
    entry.results.set(message.userId, { success: message.success, score: message.score });
    panel?.showProgress(entry);
    if (entry.results.size >= entry.players.length) finishEvent(message.id);
  }
}

function playStartSound() {
  const src = game.settings.get(MODULE_ID, "sound");
  const volume = game.settings.get(MODULE_ID, "volume");
  if (!src || volume <= 0) return;
  try {
    const helper = foundry.audio?.AudioHelper ?? globalThis.AudioHelper;
    helper?.play({ src, volume, autoplay: true, loop: false }, false);
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not play the event sound.`, error);
  }
}


/* --------------------------------------------------------------------------
   5. THE GM WINDOW
   -------------------------------------------------------------------------- */

function getPanel() {
  if (!panel) {
    panel = createPanel({
      getDefaults: () => ({
        duration: game.settings.get(MODULE_ID, "duration"),
        difficulty: game.settings.get(MODULE_ID, "difficulty")
      }),
      getPlayers: () => game.users
        .filter((user) => user.active && !user.isGM)
        .map((user) => ({ id: user.id, name: user.name })),
      // Owners of the selected tokens (handy for "this hits these two characters")
      getSelectedOwners: () => {
        const ids = new Set();
        for (const token of canvas?.tokens?.controlled ?? []) {
          for (const user of game.users) {
            if (!user.isGM && user.active && token.actor?.testUserPermission(user, "OWNER")) ids.add(user.id);
          }
        }
        return [...ids];
      },
      onStart: (options) => start(options),
      onTest: (options) => test(options),
      onStop: () => stop()
    });
  }
  return panel;
}

function openPanel() {
  if (!game.user.isGM) return;
  getPanel().open();
}

function togglePanel() {
  if (!game.user.isGM) return;
  getPanel().toggle();
}


/* --------------------------------------------------------------------------
   6. SMALL HELPERS
   -------------------------------------------------------------------------- */

function numberOrNull(value) {
  const number = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(number) ? null : number;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Newer Foundry versions can hand the chat hook HTML instead of plain text.
function toPlainText(message) {
  const raw = String(message ?? "");
  if (!/^\s*<[a-z][^>]*>/i.test(raw)) return raw.trim();
  const doc = new DOMParser().parseFromString(raw.replace(/<br\s*\/?>/gi, "\n"), "text/html");
  return doc.body.textContent.trim();
}
