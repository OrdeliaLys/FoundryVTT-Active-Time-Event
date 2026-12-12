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
// On "normal" survive, about 5 presses a second holds the gauge steady.
export const DIFFICULTIES = {
  easy:   { label: "Easy",   drain: 18, gain: 6 },
  normal: { label: "Normal", drain: 25, gain: 5 },
  hard:   { label: "Hard",   drain: 35, gain: 5 }
};

// In "fill" mode the gauge starts empty, so it drains more gently.
const FILL_DRAIN_FACTOR = 0.5;

// For players who turned on "hold instead of mash": holding the key counts
// as this many presses per second.
const HOLD_PRESSES_PER_SECOND = 6;

let active = null; // the prompt on screen right now, if any


/* event = { id, mode, goal, prompt, duration, difficulty }
   options = { holdMode, onDone(result) }
   result  = { success, score }   score: reaction ms (click) or final gauge % (mash) */
export function showPrompt(event, options) {
  closePrompt(); // only one at a time

  const mode = event.mode === "mash" ? "mash" : "click";
  const goal = event.goal === "fill" ? "fill" : "survive";
  const difficulty = DIFFICULTIES[event.difficulty] ?? DIFFICULTIES.normal;
  const durationMs = Math.max(1, Number(event.duration) || 5) * 1000;

  // Gauge rules for mash mode
  const drain = goal === "fill" ? difficulty.drain * FILL_DRAIN_FACTOR : difficulty.drain;
  let gauge = goal === "fill" ? 0 : 50;

  // ---- Build the overlay ----
  const root = make("div", { id: "ordelia-ate-overlay", className: `ate-${mode}` });
  const box = make("div", { className: "ate-box" });

  const header = make("div", { className: "ate-header", textContent: "Active Time Event" });
  const prompt = make("div", { className: "ate-prompt", textContent: event.prompt || defaultPrompt(mode, goal) });

  const timerBar = make("div", { className: "ate-timer" }, [make("div", { className: "ate-timer-fill" })]);
  const timerFill = timerBar.firstChild;

  let gaugeFill = null;
  if (mode === "mash") {
    const gaugeBar = make("div", { className: `ate-gauge ate-goal-${goal}` }, [make("div", { className: "ate-gauge-fill" })]);
    gaugeFill = gaugeBar.firstChild;
    box.append(header, prompt, gaugeBar);
  } else {
    box.append(header, prompt);
  }

  const buttonLabel = mode === "mash"
    ? (options.holdMode ? "Hold!" : "Mash!")
    : "Press!";
  const pressButton = make("button", { type: "button", className: "ate-button", textContent: buttonLabel });
  const keyHint = make("div", {
    className: "ate-keyhint",
    textContent: mode === "mash" && options.holdMode
      ? "Hold Space or the button"
      : mode === "mash" ? "Mash Space or click the button" : "Click or press Space"
  });
  box.append(pressButton, keyHint, timerBar);
  root.append(box);
  document.body.append(root);

  // Take focus away from the chat box etc., so Space doesn't type a space.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();

  // ---- State ----
  const start = performance.now();
  let last = start;
  let holding = false;
  let finished = false;
  let frame = null;

  function press() {
    if (finished) return;
    if (mode === "click") {
      finish(true, Math.round(performance.now() - start));
      return;
    }
    if (options.holdMode) return; // in hold mode, presses don't count, holding does
    gauge = Math.min(100, gauge + difficulty.gain);
    bump();
    if (goal === "fill" && gauge >= 100) {
      gaugeFill.style.width = "100%";
      finish(true, 100);
    }
  }

  // A tiny "pop" on each press so mashing feels responsive.
  function bump() {
    pressButton.classList.remove("ate-bump");
    void pressButton.offsetWidth; // restarts the CSS animation
    pressButton.classList.add("ate-bump");
  }

  // ---- The timer loop: runs every animation frame ----
  function tick(now) {
    if (finished) return;
    const elapsed = now - start;
    const seconds = (now - last) / 1000;
    last = now;

    timerFill.style.width = `${Math.max(0, 100 - (elapsed / durationMs) * 100)}%`;

    if (mode === "mash") {
      if (holding) gauge = Math.min(100, gauge + HOLD_PRESSES_PER_SECOND * difficulty.gain * seconds);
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
    root.classList.add(success ? "ate-success" : "ate-fail");
    prompt.textContent = success ? "Success!" : "Failed...";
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
  pressButton.addEventListener("pointerleave", () => { holding = false; });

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
    if (event.repeat) return; // holding a key down doesn't count as mashing
    press();
  }
  function onKeyUp(event) {
    if (!isOurKey(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    holding = false;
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

function defaultPrompt(mode, goal) {
  if (mode === "click") return "React!";
  return goal === "fill" ? "Break free!" : "Resist!";
}

function make(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  Object.assign(element, props);
  element.append(...children);
  return element;
}
