/* The prompt a player sees during an Active Time Event.

   Two kinds:
     click - one big button. Press it (or Space / Enter) before the timer runs out.
     mash  - a gauge that drains by itself. Every press pushes it back up.
             goal "survive": keep it above empty until the timer runs out.
             goal "fill":    fill it to the top before the timer runs out.

   Each player's own browser runs the timer and decides success or failure,
   then reports back. That way a slow connection can't make anyone fail. */

// How hard mashing is. Numbers are "percent of the gauge".
//   drain: how much it empties per second
//   gain:  how much one press adds
// Presses per second needed to hold the gauge steady = drain / gain.
export const DIFFICULTIES = {
  veryEasy: { label: "Very Easy", drain: 12, gain: 6 },  // 2 presses/sec
  easy:     { label: "Easy",      drain: 18, gain: 6 },  // 3
  normal:   { label: "Normal",    drain: 25, gain: 5 },  // 5
  hard:     { label: "Hard",      drain: 35, gain: 5 },  // 7
  veryHard: { label: "Very Hard", drain: 45, gain: 5 },  // 9
  extreme:  { label: "Extreme",   drain: 55, gain: 5 }   // 11
};

// In "fill" mode the gauge starts empty, so presets drain more gently there.
// Custom numbers are always used exactly as given.
const FILL_DRAIN_FACTOR = 0.5;

// Works out the gauge rules for an event: a preset, or custom numbers.
// Returns { drain, gain, start }.
export function gaugeRules(event) {
  const goal = event.goal === "fill" ? "fill" : "survive";
  const defaultStart = goal === "fill" ? 0 : 50;
  if (event.difficulty === "custom") {
    return {
      drain: clamp(event.drain, 0, 200, 25),
      gain: clamp(event.gain, 0.5, 100, 5),
      start: clamp(event.start, 1, 99, defaultStart || 1)
    };
  }
  const preset = DIFFICULTIES[event.difficulty] ?? DIFFICULTIES.normal;
  return {
    drain: goal === "fill" ? preset.drain * FILL_DRAIN_FACTOR : preset.drain,
    gain: preset.gain,
    start: defaultStart
  };
}

function clamp(value, min, max, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  value = Number(value);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

// For players who turned on "hold instead of mash": holding the key counts
// as this many presses per second.
const HOLD_PRESSES_PER_SECOND = 6;

let active = null; // the prompt on screen right now, if any


/* event = { id, mode, goal, prompt, duration, difficulty, warning }
   difficulty "custom" also uses event.drain, event.gain and event.start
   options = { holdMode, onDone(result) }
   result  = { success, score }   score: reaction ms (click) or final gauge % (mash) */
export function showPrompt(event, options) {
  closePrompt(); // only one at a time

  const mode = event.mode === "mash" ? "mash" : "click";
  const goal = event.goal === "fill" ? "fill" : "survive";
  const rules = gaugeRules(event);
  const durationMs = Math.max(1, Number(event.duration) || 5) * 1000;
  // Heads-up before the timer starts: the prompt shows "Get ready!" and
  // presses don't count yet.
  const warningMs = Math.max(0, Number(event.warning) || 0) * 1000;

  // Gauge rules for mash mode
  const drain = rules.drain;
  let gauge = rules.start;

  // ---- Build the overlay ----
  // Layout (like FFXIV's Active Time Events):
  //   (button)  Title
  //             [=========== bar ===========]
  //             MANEUVER                08.11
  //   (   Tap Space rapidly to push back!   )
  const root = make("div", { id: "ordelia-ate-overlay", className: `ate-${mode} ate-goal-${goal}` });
  const widget = make("div", { className: "ate-widget" });

  const pressButton = make("button", { type: "button", className: "ate-orb", title: "Press Space or click" });

  const title = make("div", { className: "ate-title", textContent: event.prompt || defaultPrompt(mode, goal) });
  const bar = make("div", { className: "ate-bar" }, [make("div", { className: "ate-bar-fill" })]);
  const barFill = bar.firstChild;
  const kind = make("div", { className: "ate-kind", textContent: mode === "click" ? "Reaction" : "Maneuver" });
  const countdown = make("div", { className: "ate-countdown", textContent: formatTime(durationMs) });
  const info = make("div", { className: "ate-info" }, [
    title,
    bar,
    make("div", { className: "ate-under" }, [kind, countdown])
  ]);

  const instruction = make("div", { className: "ate-instruction", textContent: instructionText(mode, goal, options.holdMode) });

  // The warning: a big gold "ACTIVE TIME MANEUVER" banner shown before the prompt.
  if (warningMs > 0) {
    root.classList.add("ate-ready");
    const banner = make("div", { className: "ate-banner", textContent: "Active Time Maneuver" });
    banner.style.setProperty("--ate-warning-ms", `${warningMs}ms`);
    root.append(banner);
  }

  widget.append(make("div", { className: "ate-top" }, [pressButton, info]), instruction);
  root.append(widget);
  document.body.append(root);

  // In mash mode the bar is the gauge; in click mode it shows the time left.
  const gaugeFill = mode === "mash" ? barFill : null;
  const timerFill = mode === "click" ? barFill : null;
  if (gaugeFill) gaugeFill.style.width = `${gauge}%`;

  // Take focus away from the chat box etc., so Space doesn't type a space.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();

  // ---- State ----
  const start = performance.now() + warningMs; // the timer starts after the warning
  let last = start;
  let ready = warningMs > 0;
  let holding = false;
  let finished = false;
  let frame = null;

  function press() {
    if (finished || performance.now() < start) return; // still in the warning

    if (mode === "click") {
      finish(true, Math.round(performance.now() - start));
      return;
    }
    if (options.holdMode) return; // in hold mode, presses don't count, holding does
    gauge = Math.min(100, gauge + rules.gain);
    bump();
    if (goal === "fill" && gauge >= 100) {
      gaugeFill.style.width = "100%";
      finish(true, 100);
    }
  }

  // A tiny "pop" on each press so mashing feels responsive.
  function bump() {
    for (const el of [pressButton, gaugeFill]) {
      if (!el) continue;
      el.classList.remove("ate-bump");
      void el.offsetWidth; // restarts the CSS animation
      el.classList.add("ate-bump");
    }
  }

  // ---- The timer loop: runs every animation frame ----
  function tick(now) {
    if (finished) return;
    if (now < start) {                 // warning: wait
      frame = requestAnimationFrame(tick);
      return;
    }
    if (ready) {                       // warning just ended: go!
      ready = false;
      last = now;
      root.classList.remove("ate-ready");
      root.querySelector(".ate-banner")?.remove();
      widget.style.animation = "none";       // replay the pop-in now that it's visible
      void widget.offsetWidth;
      widget.style.animation = "";
    }
    const elapsed = now - start;
    const seconds = (now - last) / 1000;
    last = now;

    // Countdown number, time bar, and urgency colours
    const left = Math.max(0, durationMs - elapsed);
    const fraction = left / durationMs;
    if (timerFill) timerFill.style.width = `${fraction * 100}%`;
    countdown.textContent = formatTime(left);
    root.classList.toggle("ate-warn", fraction <= 0.5 && fraction > 0.25);
    root.classList.toggle("ate-critical", fraction <= 0.25);

    if (mode === "mash") {
      if (holding) gauge = Math.min(100, gauge + HOLD_PRESSES_PER_SECOND * rules.gain * seconds);
      if (goal === "fill" && gauge >= 100) {
        gaugeFill.style.width = "100%";
        return finish(true, 100);
      }
      gauge = Math.max(0, gauge - drain * seconds);
      gaugeFill.style.width = `${gauge}%`;
      root.classList.toggle("ate-danger", goal === "survive" && gauge < 25);
      if (goal === "survive" && gauge <= 0) return finish(false, 0);
    }

    if (elapsed >= durationMs) {
      // Time's up. Click: too late. Survive: you made it. Fill: not full enough.
      if (mode === "click") return finish(false, null);
      return finish(goal === "survive", Math.round(gauge));
    }
    frame = requestAnimationFrame(tick);
  }

  function finish(success, score) {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(frame);
    root.classList.remove("ate-warn", "ate-critical");
    root.classList.add(success ? "ate-success" : "ate-fail");
    instruction.textContent = success ? "Success!" : "Failed...";
    pressButton.disabled = true;
    // Leave the result up for a moment, then fade out.
    setTimeout(() => closePrompt(root), 1400);
    options.onDone?.({ success, score });
  }

  // ---- Input ----
  pressButton.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    if (options.holdMode && mode === "mash") holding = true;
    press();
  });
  pressButton.addEventListener("pointerup", () => { holding = false; });
  pressButton.addEventListener("pointerdown", () => pressButton.classList.add("ate-down"));
  pressButton.addEventListener("pointerup", () => pressButton.classList.remove("ate-down"));
  pressButton.addEventListener("pointerleave", () => {
    holding = false;
    pressButton.classList.remove("ate-down");
  });

  // Listens on window in the "capture" phase so it runs before Foundry's own
  // hotkeys, then stops the key there. Space won't also pan the map or similar.
  const isOurKey = (event) => event.code === "Space" || event.code === "Enter" || event.code === "NumpadEnter";
  function onKeyDown(event) {
    if (!isOurKey(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (options.holdMode && mode === "mash") {
      holding = true;
      return;
    }
    pressButton.classList.add("ate-down");
    if (event.repeat) return; // holding a key down doesn't count as mashing
    press();
  }
  function onKeyUp(event) {
    if (!isOurKey(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    holding = false;
    pressButton.classList.remove("ate-down");
  }
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);

  active = {
    root,
    // Called when the prompt closes, whatever the reason.
    cleanup() {
      finished = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    }
  };

  frame = requestAnimationFrame(tick);
}

// Closes the prompt. Pass the overlay element to only close that one
// (so an old timeout can't close a newer prompt).
export function closePrompt(root = null) {
  if (!active) return;
  if (root && active.root !== root) return;
  const current = active;
  active = null;
  current.cleanup();
  current.root.classList.add("ate-closing");
  setTimeout(() => current.root.remove(), 300);
}

// 8110 ms -> "08.11"
function formatTime(ms) {
  return (Math.max(0, ms) / 1000).toFixed(2).padStart(5, "0");
}

function instructionText(mode, goal, holdMode) {
  if (mode === "click") return "Press Space or the button!";
  if (holdMode) return goal === "fill" ? "Hold Space to break free!" : "Hold Space to push back!";
  return goal === "fill" ? "Tap Space rapidly to break free!" : "Tap Space rapidly to push back!";
}

function defaultPrompt(mode, goal) {
  if (mode === "click") return "Evade";
  return goal === "fill" ? "Break Free" : "Clash";
}

function make(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  Object.assign(element, props);
  element.append(...children);
  return element;
}
