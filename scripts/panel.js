/* The GM window: pick the kind of event, the text, the time limit and who
   gets it, then press Start. It also shows who has answered so far and the
   results of the last event.

   It is plain HTML built here (not a Foundry sheet), like the narration
   window in Ordy's Narration Helper. Drag the title bar to move it. */

import { DIFFICULTIES, gaugeRules, LAST_STAND } from "./overlay.js";

const STORAGE_KEY = "ordelia-ate.panel";

/* config = {
     getDefaults()        -> { duration, difficulty } from the world settings
     getPlayers()         -> [{ id, name }] connected players
     getSelectedOwners()  -> user ids owning the selected tokens
     onStart(options), onTest(options), onStop()
   } */
export function createPanel(config) {
  let root = null;
  let parts = {};
  const remembered = loadRemembered();
  const defaults = config.getDefaults();
  const state = {
    kind: remembered.kind ?? "click",         // "click", "mash", "fill" or "struggle"
    prompt: remembered.prompt ?? "",
    duration: remembered.duration ?? defaults.duration,
    difficulty: remembered.difficulty ?? defaults.difficulty,
    custom: { drain: 25, gain: 5, start: 50, peak: 60, ...remembered.custom }, // numbers for "Custom"
    position: remembered.position ?? null
  };
  let audience = new Set(); // player ids; empty means everyone

  /* ---- Opening and closing ---- */

  function open() {
    if (!root) build();
    if (!root.isConnected) document.body.append(root);
    root.hidden = false;
    refreshPlayers();
    place();
  }

  function close() {
    if (root) root.hidden = true;
  }

  function toggle() {
    if (root && !root.hidden && root.isConnected) close();
    else open();
  }

  /* ---- Building it ---- */

  function build() {
    root = make("div", { id: "ordelia-ate-panel" });
    root.hidden = true;

    const title = make("div", { className: "oap-title" }, [
      make("span", { textContent: "Active Time Events" }),
      button("×", "oap-close", close, "Close")
    ]);
    enableDragging(title);

    // Kind of event
    parts.kind = select({
      click: "Click: press before time runs out",
      mash: "Mash: keep the gauge from emptying",
      fill: "Mash: fill the gauge in time",
      struggle: "Mash: desperate struggle (gets harder)"
    }, state.kind, (value) => {
      state.kind = value;
      refreshKind();
      remember();
    });

    // Prompt text
    parts.prompt = make("input", {
      type: "text",
      className: "oap-input",
      placeholder: "Prompt, e.g. Dodge the falling debris!",
      value: state.prompt,
      maxLength: 200
    });
    parts.prompt.addEventListener("input", () => {
      state.prompt = parts.prompt.value;
      remember();
    });
    parts.prompt.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        startEvent();
      }
    });

    // Time limit
    parts.duration = make("input", {
      type: "number",
      className: "oap-input oap-number",
      min: 1,
      max: 60,
      step: 0.5,
      value: state.duration
    });
    parts.duration.addEventListener("change", () => {
      state.duration = Number(parts.duration.value) || defaults.duration;
      remember();
    });

    // Difficulty (mash only): presets, or Custom with exact numbers
    parts.difficulty = select(
      {
        ...Object.fromEntries(Object.entries(DIFFICULTIES).map(([id, d]) => [id, d.label])),
        custom: "Custom…"
      },
      state.difficulty,
      (value) => {
        state.difficulty = value;
        refreshKind();
        remember();
      }
    );
    parts.difficultyRow = row("Difficulty", parts.difficulty);

    const customInput = (key, label, min, max, step, tip) => {
      const input = make("input", {
        type: "number",
        className: "oap-input oap-tiny",
        min, max, step,
        value: state.custom[key],
        title: tip
      });
      input.addEventListener("input", () => {
        state.custom[key] = Number(input.value);
        refreshHint();
        remember();
      });
      return make("label", { className: "oap-custom-field", title: tip }, [make("span", { textContent: label }), input]);
    };
    parts.customRow = make("div", { className: "oap-custom" }, [
      customInput("drain", "Drain/s", 0, 200, 1, "How much of the gauge (%) empties every second"),
      customInput("gain", "Per press", 0.5, 100, 0.5, "How much of the gauge (%) each press adds"),
      customInput("start", "Start", 1, 99, 1, "Where the gauge (%) starts"),
      parts.peakField = customInput("peak", "Peak/s", 0, 300, 1, "Struggle only: the drain (%) per second at the last 20%")
    ]);

    // "About N presses a second to hold steady"
    parts.hint = make("div", { className: "oap-hint" });

    // Players
    parts.players = make("div", { className: "oap-players" });
    const playerTools = make("div", { className: "oap-player-tools" }, [
      button("Everyone", "oap-small", () => {
        audience.clear();
        refreshPlayers();
      }, "Send to every connected player"),
      button("Selected tokens", "oap-small", () => {
        audience = new Set(config.getSelectedOwners());
        if (audience.size === 0) ui.notifications.info("None of the selected tokens belong to a connected player.");
        refreshPlayers();
      }, "Send to the owners of the tokens you have selected")
    ]);

    // Buttons
    const actions = make("div", { className: "oap-actions" }, [
      button("Start", "oap-start", startEvent, "Send the event (Enter in the prompt box also works)"),
      button("Try it", "", () => config.onTest(currentOptions()), "Show it on your screen only"),
      button("Stop", "", () => config.onStop(), "Close the prompt on every screen")
    ]);

    // Status / results
    parts.status = make("div", { className: "oap-status", textContent: "No event yet." });

    root.append(
      title,
      make("div", { className: "oap-body" }, [
        row("Kind", parts.kind),
        row("Prompt", parts.prompt),
        row("Seconds", parts.duration),
        parts.difficultyRow,
        parts.customRow,
        parts.hint,
        make("div", { className: "oap-label", textContent: "Players (none ticked = everyone)" }),
        parts.players,
        playerTools,
        actions,
        parts.status
      ])
    );
    refreshKind();
  }

  function currentOptions() {
    return {
      mode: state.kind === "click" ? "click" : "mash",
      goal: state.kind === "fill" || state.kind === "struggle" ? state.kind : "survive",
      prompt: state.prompt.trim(),
      duration: state.duration,
      difficulty: state.difficulty,
      ...(state.difficulty === "custom" ? state.custom : {}),
      players: [...audience]
    };
  }

  function startEvent() {
    config.onStart(currentOptions());
  }

  function refreshKind() {
    if (!parts.difficultyRow) return;
    const mash = state.kind !== "click";
    parts.difficultyRow.hidden = !mash;
    parts.customRow.hidden = !mash || state.difficulty !== "custom";
    parts.peakField.hidden = state.kind !== "struggle";
    parts.customRow.classList.toggle("oap-four", state.kind === "struggle");
    parts.hint.hidden = !mash;
    refreshHint();
  }

  // Shows how fast players need to press, so the numbers mean something.
  function refreshHint() {
    if (!parts.hint) return;
    const rules = gaugeRules(currentOptions());
    const steady = rules.gain > 0 ? rules.drain / rules.gain : Infinity;
    if (state.kind === "fill") {
      // Time to fill at a comfortable 6 presses a second
      const net = 6 * rules.gain - rules.drain;
      const secs = net > 0 ? (100 - rules.start) / net : Infinity;
      parts.hint.textContent = Number.isFinite(secs)
        ? `At 6 presses/sec the gauge fills in about ${secs.toFixed(1)}s.`
        : "Can't be filled at 6 presses/sec: lower the drain or raise the gain.";
    } else if (state.kind === "struggle") {
      const peak = rules.gain > 0 ? rules.peak / rules.gain : Infinity;
      parts.hint.textContent = `Starts at about ${steady.toFixed(1)} presses/sec, climbing to ${peak.toFixed(1)} for the last ${Math.round(LAST_STAND * 100)}%.`;
    } else {
      parts.hint.textContent = `About ${steady.toFixed(1)} presses/sec holds the gauge steady.`;
    }
  }

  function refreshPlayers() {
    if (!parts.players) return;
    const players = config.getPlayers();
    // Forget players who have left
    for (const id of audience) if (!players.some((p) => p.id === id)) audience.delete(id);

    parts.players.replaceChildren();
    if (players.length === 0) {
      parts.players.append(make("div", { className: "oap-empty", textContent: "No players connected." }));
      return;
    }
    for (const player of players) {
      const box = make("input", { type: "checkbox", checked: audience.has(player.id) });
      box.addEventListener("change", () => {
        if (box.checked) audience.add(player.id);
        else audience.delete(player.id);
      });
      parts.players.append(make("label", { className: "oap-player" }, [box, make("span", { textContent: player.name })]));
    }
  }

  /* ---- Status shown while waiting and afterwards ---- */

  // entry = { event, players, results: Map(userId -> answer) }
  function showProgress(entry) {
    if (!parts.status) return;
    const done = entry.results.size;
    parts.status.replaceChildren(
      make("div", { className: "oap-status-title", textContent: `Waiting... ${done} / ${entry.players.length} answered` }),
      list(entry.players.map((user) => {
        const answer = entry.results.get(user.id);
        if (!answer) return { name: user.name, text: "…", css: "waiting" };
        return { name: user.name, text: answer.success ? "✔" : "✘", css: answer.success ? "success" : "fail" };
      }))
    );
  }

  // results = [{ name, responded, success }]
  function showResults(event, results) {
    if (!parts.status) return;
    const passed = results.filter((r) => r.success).length;
    parts.status.replaceChildren(
      make("div", { className: "oap-status-title", textContent: `Last event: ${passed} / ${results.length} succeeded` }),
      list(results.map((r) => ({
        name: r.name,
        text: !r.responded ? "—" : r.success ? "✔" : "✘",
        css: !r.responded ? "none" : r.success ? "success" : "fail"
      })))
    );
  }

  function list(items) {
    return make("ul", { className: "oap-results" }, items.map((item) =>
      make("li", { className: `oap-${item.css}` }, [
        make("span", { className: "oap-mark", textContent: item.text }),
        make("span", { textContent: item.name })
      ])
    ));
  }

  /* ---- Moving the window ---- */

  function place() {
    if (state.position) {
      root.style.left = `${Math.min(state.position.left, window.innerWidth - 100)}px`;
      root.style.top = `${Math.min(state.position.top, window.innerHeight - 60)}px`;
    } else {
      root.style.left = `${Math.max(20, window.innerWidth / 2 - 170)}px`;
      root.style.top = "120px";
    }
  }

  function enableDragging(handle) {
    handle.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      event.preventDefault();
      const startX = event.clientX - root.offsetLeft;
      const startY = event.clientY - root.offsetTop;
      const move = (e) => {
        root.style.left = `${Math.max(0, e.clientX - startX)}px`;
        root.style.top = `${Math.max(0, e.clientY - startY)}px`;
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        state.position = { left: root.offsetLeft, top: root.offsetTop };
        remember();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }

  /* ---- Remembering choices between sessions (this browser only) ---- */

  function remember() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) { /* storage can be unavailable; not important */ }
  }

  return { open, close, toggle, showProgress, showResults };
}

function loadRemembered() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
  } catch (error) {
    return {};
  }
}

/* ---- Tiny HTML helpers ---- */

function make(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  Object.assign(element, props);
  element.append(...children);
  return element;
}

function button(text, className, onClick, title = "") {
  const el = make("button", { type: "button", className, textContent: text, title });
  el.addEventListener("click", onClick);
  return el;
}

function select(choices, value, onChange) {
  const el = make("select", { className: "oap-input" },
    Object.entries(choices).map(([id, label]) => make("option", { value: id, textContent: label }))
  );
  el.value = value in choices ? value : Object.keys(choices)[0];
  el.addEventListener("change", () => onChange(el.value));
  return el;
}

function row(label, control) {
  return make("label", { className: "oap-row" }, [make("span", { className: "oap-label", textContent: label }), control]);
}
