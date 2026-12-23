// Night Shift Dependency Watch
// An Omega two-agent crew watches a Node project's npm dependencies overnight,
// separates safe patch/minor candidates from risky major updates, writes a
// morning report, and hands safe candidates to Tirion as a bounded task file.
// It never auto-merges or silently modifies the watched project.

import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const REGISTRY = "https://registry.npmjs.org";

// ---------- pure helpers (exported for tests) ----------

export function parseSemver(v) {
  if (typeof v !== "string") return null;
  const m = v.trim().replace(/^[\^~>=<\s]+/, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function classify(current, latest) {
  const c = parseSemver(current);
  const l = parseSemver(latest);
  if (!c || !l) return "unknown";
  if (l[0] !== c[0]) return l[0] > c[0] ? "major" : "current";
  if (l[1] !== c[1]) return l[1] > c[1] ? "minor" : "current";
  if (l[2] !== c[2]) return l[2] > c[2] ? "patch" : "current";
  return "current";
}

export function safeCandidates(rows) {
  return rows.filter((r) => r.kind === "patch" || r.kind === "minor");
}

// Which step a resumed pass should run next, given its checkpoint.
export function chooseResumeStep(pass) {
  if (!pass) return "collect";
  if (!pass.evidence) return "collect";
  if (pass.inspectorText === undefined) return "inspect";
  if (pass.reviewerText === undefined) return "review";
  return "report";
}

export function renderReport(state, rows, inspectorText, reviewerText) {
  const safe = safeCandidates(rows);
  const majors = rows.filter((r) => r.kind === "major");
  const lines = [
    `# Morning report — shift ${state.shiftId}`,
    "",
    `- Shift started: ${state.startedAt}`,
    `- Passes completed: ${state.passCount}`,
    `- Target: ${state.targetDir}`,
    `- Last pass: ${state.lastPassAt ?? "n/a"}`,
    "",
    "## Dependency evidence (deterministic collector)",
    "",
    "| package | declared | latest | kind |",
    "|---|---|---|---|",
    ...rows.map(
      (r) => `| ${r.name} | ${r.declared} | ${r.latest ?? "unreachable"} | ${r.kind} |`,
    ),
    "",
    `Safe patch/minor candidates: ${safe.length ? safe.map((r) => `${r.name} ${r.declared} -> ${r.latest}`).join(", ") : "none"}`,
    `Major updates needing a human decision: ${majors.length ? majors.map((r) => `${r.name} ${r.declared} -> ${r.latest}`).join(", ") : "none"}`,
    "",
    "## Inspector agent (Omega)",
    "",
    inspectorText ?? "_Agent output unavailable this pass; see shift.log. Deterministic evidence above still stands._",
    "",
    "## Reviewer agent (Omega)",
    "",
    reviewerText ?? "_Agent output unavailable this pass; see shift.log._",
    "",
    "Nothing was merged or modified in the watched project. Safe candidates,",
    "if any, are written to tirion-task.md for a bounded Tirion run.",
    "",
  ];
  return lines.join("\n");
}

export function renderTirionTask(state, rows) {
  const safe = safeCandidates(rows);
  const lines = [
    `# Tirion task — safe dependency updates (shift ${state.shiftId})`,
    "",
    "Update only these dependencies, one commit each, then run the test suite.",
    "Do not merge. Do not touch major-version updates; a human decides those.",
    "",
    ...safe.map((r) => `- ${r.name}: ${r.declared} -> ${r.latest} (${r.kind})`),
    ...(safe.length ? [] : ["- (no safe candidates this pass)"]),
    "",
    "Verify: install, run `npm test`, report pass/fail per package.",
    "",
  ];
  return lines.join("\n");
}

// ---------- collector ----------

async function fetchLatest(name) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(`${REGISTRY}/${encodeURIComponent(name)}/latest`, {
      signal: ctrl.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body.version === "string" ? body.version : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function collectEvidence(targetDir) {
  const raw = await readFile(path.join(targetDir, "package.json"), "utf8");
  const pkg = JSON.parse(raw);
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const rows = [];
  for (const [name, declared] of Object.entries(deps)) {
    const latest = await fetchLatest(name);
    rows.push({
      name,
      declared: String(declared),
      latest,
      kind: latest ? classify(String(declared), latest) : "unknown",
    });
  }
  return rows;
}

// ---------- Omega crew ----------

async function runAgentTask(agentId, instructions, description, inputs) {
  const { agent, chatCompletionsModel, createOmega, createProviderFromModel, defineCrew } =
    await import("@future-agi/omega-core");
  let provider;
  let model;
  if (process.env.NIGHT_MODEL) {
    model = process.env.NIGHT_MODEL;
    provider = createProviderFromModel(model);
  } else {
    model = "local";
    provider = chatCompletionsModel({
      id: "local",
      baseUrl: process.env.LOCAL_LLM_BASE_URL ?? "http://127.0.0.1:9931/v1",
      model: process.env.LOCAL_LLM_MODEL ?? "qwen2.5-coder:1.5b",
    });
  }
  const app = createOmega({
    providers: [provider],
    agents: [agent({ id: agentId, name: agentId, instructions, model })],
  });
  const crew = defineCrew({
    app,
    tasks: [{ id: agentId, agent: agentId, description, expectedOutput: "short plain text" }],
  });
  const result = await crew.kickoff(inputs);
  const out = result?.tasks?.[0]?.output ?? result?.output;
  return typeof out === "string" ? out.trim() : JSON.stringify(out);
}

const INSPECTOR_INSTRUCTIONS =
  "You are the night-shift inspector. The evidence lists SAFE updates and RISKY major updates. In at most 100 words: restate the safe updates with exact versions, warn that majors need a human decision, and give the next action (hand the safe list to Tirion). Copy version numbers exactly; invent nothing.";
const REVIEWER_INSTRUCTIONS =
  "You are the night-shift reviewer. Compare the inspector note against the evidence lists. If every package and version matches, reply 'Matches evidence.' plus one short sentence. Otherwise list each mismatch. At most 60 words.";

// ---------- shift runtime ----------

const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Shift {
  constructor(shiftId, targetDir) {
    this.shiftId = shiftId;
    this.targetDir = targetDir;
    this.dir = path.join(process.cwd(), "runs", shiftId);
    this.state = null;
  }

  async log(event, detail = {}) {
    const entry = { ts: nowIso(), event, ...detail };
    await mkdir(this.dir, { recursive: true });
    await appendFile(path.join(this.dir, "events.jsonl"), JSON.stringify(entry) + "\n");
    await appendFile(
      path.join(this.dir, "shift.log"),
      `${entry.ts} ${event} ${JSON.stringify(detail)}\n`,
    );
    console.log(`${entry.ts} ${event}`, detail);
  }

  async checkpoint() {
    await mkdir(this.dir, { recursive: true });
    const tmp = path.join(this.dir, "state.json.tmp");
    await writeFile(tmp, JSON.stringify(this.state, null, 2));
    await rename(tmp, path.join(this.dir, "state.json"));
  }

  async loadOrInit(resume) {
    if (resume) {
      try {
        this.state = JSON.parse(await readFile(path.join(this.dir, "state.json"), "utf8"));
        await this.log("shift_resumed", { passCount: this.state.passCount });
        return;
      } catch {
        await this.log("resume_no_checkpoint_starting_fresh");
      }
    }
    this.state = {
      shiftId: this.shiftId,
      targetDir: this.targetDir,
      startedAt: nowIso(),
      passCount: 0,
      lastPassAt: null,
      currentPass: null,
      lastCandidatesKey: "",
    };
    await this.checkpoint();
    await this.log("shift_started", { targetDir: this.targetDir });
  }

  async runPass() {
    const passNo = this.state.passCount + 1;
    if (!this.state.currentPass || this.state.currentPass.n !== passNo) {
      this.state.currentPass = { n: passNo };
    }
    const pass = this.state.currentPass;
    await this.log("pass_started", { pass: passNo, resumeStep: chooseResumeStep(pass) });

    if (chooseResumeStep(pass) === "collect") {
      pass.evidence = await collectEvidence(this.targetDir);
      await this.checkpoint();
      await this.log("evidence_collected", {
        pass: passNo,
        rows: pass.evidence.map((r) => `${r.name}:${r.kind}`),
      });
    }
    const fmt = (r) => `${r.name} ${r.declared} -> ${r.latest ?? "unreachable"} (${r.kind})`;
    const safe = safeCandidates(pass.evidence);
    const majors = pass.evidence.filter((r) => r.kind === "major");
    const rest = pass.evidence.filter((r) => r.kind !== "major" && !safe.includes(r));
    const evidenceText = [
      "SAFE updates (patch/minor):",
      ...(safe.length ? safe.map(fmt) : ["none"]),
      "RISKY major updates (human decision):",
      ...(majors.length ? majors.map(fmt) : ["none"]),
      "Other:",
      ...(rest.length ? rest.map(fmt) : ["none"]),
    ].join("\n");

    if (chooseResumeStep(pass) === "inspect") {
      try {
        pass.inspectorText = await runAgentTask(
          "inspector",
          INSPECTOR_INSTRUCTIONS,
          "Dependency evidence:\n{evidence}\nExplain safe vs risky updates and next actions.",
          { evidence: evidenceText },
        );
        await this.log("inspector_done", { pass: passNo, chars: pass.inspectorText.length });
      } catch (err) {
        pass.inspectorText = null;
        await this.log("inspector_failed", { pass: passNo, error: String(err?.message ?? err) });
      }
      await this.checkpoint();
      if (process.env.PAUSE_AFTER_INSPECT === "1") {
        await this.log("drill_pause", { pass: passNo, seconds: 60 });
        await sleep(60_000);
        await this.log("drill_pause_done", { pass: passNo });
      }
    }

    if (chooseResumeStep(pass) === "review") {
      try {
        pass.reviewerText = await runAgentTask(
          "reviewer",
          REVIEWER_INSTRUCTIONS,
          "Evidence:\n{evidence}\nInspector note:\n{inspector}\nFlag unsupported claims or confirm it matches.",
          { evidence: evidenceText, inspector: pass.inspectorText ?? "(inspector unavailable)" },
        );
        await this.log("reviewer_done", { pass: passNo, chars: pass.reviewerText.length });
      } catch (err) {
        pass.reviewerText = null;
        await this.log("reviewer_failed", { pass: passNo, error: String(err?.message ?? err) });
      }
      await this.checkpoint();
    }

    this.state.passCount = passNo;
    this.state.lastPassAt = nowIso();
    await writeFile(
      path.join(this.dir, "morning-report.md"),
      renderReport(this.state, pass.evidence, pass.inspectorText, pass.reviewerText),
    );
    const taskText = renderTirionTask(this.state, pass.evidence);
    await writeFile(path.join(this.dir, "tirion-task.md"), taskText);
    const candidatesKey = safeCandidates(pass.evidence)
      .map((r) => `${r.name}@${r.latest}`)
      .join(",");
    this.state.currentPass = null;
    await this.checkpoint();
    await this.log("pass_completed", { pass: passNo, candidates: candidatesKey || "none" });

    if (process.env.CALL_TIRION === "1" && candidatesKey && candidatesKey !== this.state.lastCandidatesKey) {
      this.state.lastCandidatesKey = candidatesKey;
      await this.checkpoint();
      await this.callTirion();
    }
  }

  callTirion() {
    const taskFile = path.join(this.dir, "tirion-task.md");
    return new Promise((resolve) => {
      // Absolute binary path + fixed PATH: never resolve via a writable PATH.
      const tirionBin = process.env.TIRION_BIN ?? path.join(homedir(), ".local", "bin", "tirion");
      execFile(
        tirionBin,
        ["--prompt", `@${taskFile}`, "--cd", this.targetDir, "--format", "result-json", "--prompt-permission-mode", "fail-on-ask"],
        { timeout: 600_000, env: { ...process.env, PATH: "/usr/local/bin:/usr/bin:/bin" } },
        async (err, stdout) => {
          await this.log("tirion_handoff_done", {
            exitCode: err?.code ?? 0,
            summary: String(stdout ?? "").slice(0, 300),
          });
          resolve();
        },
      );
    });
  }

  async runLoop() {
    const hours = Number(process.env.SHIFT_HOURS ?? 6);
    const passMinutes = Number(process.env.PASS_MINUTES ?? 15);
    const heartbeatSeconds = Number(process.env.HEARTBEAT_SECONDS ?? 60);
    const endAt = Date.parse(this.state.startedAt) + hours * 3600_000;
    await this.log("loop_started", { hours, passMinutes, endAt: new Date(endAt).toISOString() });
    while (Date.now() < endAt) {
      try {
        await this.runPass();
      } catch (err) {
        await this.log("pass_failed", { error: String(err?.message ?? err) });
        this.state.currentPass = null;
        await this.checkpoint().catch(() => {});
      }
      const waitMs = Math.min(passMinutes * 60_000, Math.max(0, endAt - Date.now()));
      let waited = 0;
      while (waited < waitMs) {
        const step = Math.min(heartbeatSeconds * 1000, waitMs - waited);
        await sleep(step);
        waited += step;
        if (waited < waitMs) {
          await this.log("heartbeat", { passCount: this.state.passCount });
        }
      }
    }
    await this.log("shift_completed", { passCount: this.state.passCount });
  }
}

async function main() {
  const [cmd, shiftId, targetArg] = process.argv.slice(2);
  if (!["start", "resume", "once"].includes(cmd) || !/^[a-zA-Z0-9_-]+$/.test(shiftId ?? "")) {
    console.error("Usage: node src/shift.mjs start|resume|once <shift-id> [target-dir]");
    process.exit(2);
  }
  const targetDir = path.resolve(targetArg ?? "sample-target");
  const shift = new Shift(shiftId, targetDir);
  const onSignal = async (sig) => {
    await shift.log("signal_received", { sig }).catch(() => {});
    await shift.checkpoint().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => void onSignal("SIGTERM"));
  process.on("SIGINT", () => void onSignal("SIGINT"));

  await shift.loadOrInit(cmd === "resume");
  if (cmd === "once") {
    await shift.runPass();
    await shift.log("once_completed", { passCount: shift.state.passCount });
  } else {
    await shift.runLoop();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
