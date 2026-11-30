// The restore loop's bookkeeping, kept pure for tests: which shells were typed
// into, send attempts, when a recorded terminal went missing, and the confirm step.
// main.js does the I/O (hc, record.py, timers, notifications).
import { decide } from "./decide.js";

export const MAX_SENDS = 3; // attempts per revived shell
export const ABSENT_MS = 10000; // a terminal must stay missing this long before its record goes
export const MAX_REARMS = 3; // times the confirm waits for the machine to be ready

export function newState() {
  return { sent: new Set(), attempts: new Map(), absentSince: new Map(), batch: [], failed: [], rearms: 0 };
}

// The local machine isn't ready, or lists no terminals of its own: what is
// missing now says nothing, so start the absence clock over.
export function notReady(state) {
  state.absentSince.clear();
}

// One ready pass. Returns {resume: [{terminal, line, agent, key, pid}], drop: [terminal]}.
export function plan(state, records, terms, paned, now) {
  const { resume, drop } = decide(records, terms, paned, state.sent);
  const missing = new Set(drop.filter((t) => !terms.has(t)));
  for (const t of [...state.absentSince.keys()]) if (!missing.has(t)) state.absentSince.delete(t);
  const dropNow = [];
  for (const t of drop) {
    if (missing.has(t)) {
      // Missing on two ready passes at least ABSENT_MS apart, with nothing in between.
      const since = state.absentSince.get(t);
      if (since === undefined) { state.absentSince.set(t, now); continue; }
      if (now - since < ABSENT_MS) continue;
      state.absentSince.delete(t);
    }
    dropNow.push(t);
  }
  return {
    resume: resume.map(({ terminal, line }) => {
      const pid = terms.get(terminal).pid;
      const agent = records.find((r) => r.terminal === terminal).agent;
      return { terminal, line, agent, key: `${terminal}:${pid}`, pid };
    }),
    drop: dropNow,
  };
}

// Records a send. Returns "sent", "retry" (a later pass tries again) or
// "failed" (the cap is reached: this shell is left alone and reported).
export function sendResult(state, { terminal, agent, key, pid }, ok) {
  if (ok) {
    state.sent.add(key);
    state.attempts.delete(key);
    state.batch.push({ terminal, agent, pid });
    return "sent";
  }
  const n = (state.attempts.get(key) ?? 0) + 1;
  if (n < MAX_SENDS) {
    state.attempts.set(key, n);
    return "retry";
  }
  state.attempts.delete(key);
  state.sent.add(key);
  state.failed.push({ terminal, agent });
  return "failed";
}

// When the confirm timer fires: "report", "wait" (re-arm: the machine isn't
// ready, so terminals() can't tell), or "skip" (still not ready after
// MAX_REARMS waits: hand the batch over without judging it).
export function onConfirm(state, ready) {
  if (!ready && state.rearms < MAX_REARMS) {
    state.rearms++;
    return "wait";
  }
  state.rearms = 0;
  return ready ? "report" : "skip";
}

export function takeBatch(state) {
  const out = { batch: state.batch, failed: state.failed };
  state.batch = [];
  state.failed = [];
  return out;
}

// Judges a batch against the terminal list. A terminal that is gone or has a
// different shell by now is left to the next pass.
export function outcome(batch, failed, list) {
  const touch = [];
  const drop = [];
  const failures = [];
  for (const { terminal, agent, pid } of batch) {
    const t = list.find((x) => x.address === terminal);
    if (!t || t.pid !== pid) continue;
    const fg = t.foreground;
    if (fg && fg.pid !== t.pid) {
      // The revived shell and agent become the recorded ones, so a later restart
      // doesn't resume it again before its own SessionStart fires.
      touch.push({ terminal, term_pid: t.pid, agent_pid: fg.pid });
    } else {
      // Retyping a command that didn't start on every restart helps nobody.
      drop.push(terminal);
      failures.push({ terminal, agent, why: "didn't start, won't retry" });
    }
  }
  for (const { terminal, agent } of failed) failures.push({ terminal, agent, why: "couldn't type the resume command" });
  return { restored: touch.length, touch, drop, failures };
}
