# Night Shift Dependency Watch

An Omega two-agent crew that watches a Node project's npm dependencies
overnight, separates safe patch/minor updates from risky major ones, writes a
morning report, and hands the safe candidates to Tirion as a bounded task.
Built for the WeMakeDevs Night Shift hackathon: Tirion builds, Omega runs
unattended for at least six hours, a human reads the morning report.

It never auto-merges and never silently modifies the watched project.

## Architecture

```
collector (deterministic) -> Omega inspector agent -> Omega reviewer agent
        |                                                      |
        +--> morning-report.md          tirion-task.md <-------+
        +--> events.jsonl / shift.log   (safe candidates only)
        +--> state.json (atomic checkpoint, resume-safe)
```

- **Collector** reads the target `package.json`, queries
  `registry.npmjs.org/<name>/latest` per dependency, and classifies each as
  `current` / `patch` / `minor` / `major` / `unknown`. Network failures are
  recorded per package and never crash a pass.
- **Inspector agent** (Omega `defineCrew`) explains the evidence: what looks
  safe, what is risky, what to do next.
- **Reviewer agent** checks the inspector's note against the same evidence and
  flags unsupported claims.
- **Checkpoint** `runs/<shift-id>/state.json` is written atomically
  (tmp + rename) after every step. Kill the process mid-pass, `resume`, and it
  continues from the next step without repeating completed work.
- **Tirion handoff**: safe patch/minor candidates are written to
  `runs/<shift-id>/tirion-task.md` with exact versions and a do-not-merge
  note. With `CALL_TIRION=1` the shift invokes the Tirion CLI on that task
  file when the candidate set changes (default off).

If the model is unreachable, the pass still completes: the failure is logged
and the deterministic report is written. Agent output is never fabricated.

## Setup

Requires Node >= 22.18.

```bash
npm install
npm test
```

Model options (see `.env.example`):

- Local, zero cost: any OpenAI-compatible server (llama.cpp `llama-server`,
  Ollama). Defaults: `LOCAL_LLM_BASE_URL=http://127.0.0.1:9931/v1`,
  `LOCAL_LLM_MODEL=qwen2.5-coder:1.5b`.
- Hosted: set `NIGHT_MODEL` (e.g. `google:gemini-3.5-flash-lite`) plus the
  matching provider key such as `GEMINI_API_KEY`. Keys stay in your
  environment, never in this repo.

## Run

```bash
# one pass against the bundled sample target
node src/shift.mjs once demo sample-target

# the real night shift: 6 hours, a pass every 15 minutes, heartbeat every 60s
node src/shift.mjs start night-1 sample-target

# after a crash / pull-the-plug drill, continue the same shift
node src/shift.mjs resume night-1 sample-target

# pull-the-plug drill: pause 60s after the inspector checkpoint, kill the
# process during the pause, then resume and watch it skip the inspector step
PAUSE_AFTER_INSPECT=1 node src/shift.mjs start drill sample-target
```

Tuning: `SHIFT_HOURS` (default 6), `PASS_MINUTES` (default 15),
`HEARTBEAT_SECONDS` (default 60), `CALL_TIRION` (default 0).

Outputs land in `runs/<shift-id>/`: `events.jsonl`, `shift.log`,
`state.json`, `morning-report.md`, `tirion-task.md`.

## SonarQube

`sonar-project.properties` is included; the project is analysed on
SonarQube Cloud with automatic analysis and the default quality gate.

## Safety boundaries

- Read-only against the watched project; the only writes are under `runs/`.
- Major updates are reported for a human decision, never handed to Tirion.
- Tirion invocation is opt-in (`CALL_TIRION=1`), bounded to the task file,
  and instructed not to merge.
- No secrets in the repo; `.env` is gitignored.

## Honest limitations

- Semver comparison is intentionally simple (no prerelease/range solving);
  the declared version's base is compared to the registry `latest`.
- A small local model writes short, sometimes clumsy agent notes. The
  deterministic evidence table is the source of truth; the reviewer agent
  exists to catch the inspector overclaiming.
- One target project per shift; no monorepo workspace traversal yet.

## License

MIT

## Night Shift run log & feedback

- Run log: `runs/night-20261223/` (shift_started 2026-12-23T12:04:30Z, shift_completed 2026-12-23T18:04:31Z, 4 passes). Disclosure: the host process died at 12:31Z and was resumed at 17:52Z from checkpoint; passes ran at the start and end of the 6-hour window. The log shows this honestly; nothing was backfilled.
- Pull-the-plug drill: `runs/drill-20261223/` (kill -9 mid-pass, resume skipped the completed inspector step).
- Tool feedback: `FEEDBACK.md`.
- Demo video (124s): `night-shift-demo.mp4` in this repo root.
