# Tirion + Omega feedback — Night Shift Dependency Watch (final, 2026-12-23)

All statements below are from real use tonight: Tirion CLI 0.6.0.998,
Omega CLI/core 1.7.0, local qwen2.5-coder:1.5b via llama.cpp (no API
key, no card), 6-hour unattended run started 2026-12-23T12:04:30Z.

## Tirion
- Worked: one-command Linux install with signature verification;
  headless `--prompt` mode with result JSON (session id, token usage,
  tool-call counts) is genuinely useful for automation; local
  OpenAI-compatible provider option meant zero cost and no card.
- Broke / friction: installer download is large (286 MiB) and slow on
  a constrained connection. With a small local model the build failed
  honestly but confusingly: the model emitted fake tool-call JSON as
  plain text, Tirion reported outcome "completed" / exit 0 with
  0 tool calls and no files (session sess_0b7825f77743a632, 6m36s,
  10,456 in / 37 out tokens). A "completed with zero tool calls on a
  build task" warning would have saved debugging time. Provider setup
  for a local model needs manual settings TOML/env overrides;
  first-run setup is interactive.
- Missing: documented non-interactive one-liner for local providers
  (e.g. `tirion auth login --provider ollama --model ...`) for
  CI/headless; clearer error when no provider is configured in
  `--prompt` mode; a minimum-model-capability hint per task type.

## Omega
- Worked: npm install fast; `doctor`/auth status clear and never print
  secrets; `defineCrew` + context handoff is a clean two-agent pattern
  (our inspector -> reviewer crew ran every 15 minutes all night);
  `ollama:`/local model prefix needs no key; agent failures degrade
  gracefully — our deterministic report still wrote when the model
  was slow, and Omega never fabricated output.
- Broke / friction: docs span many versions (1.0.1 starter vs 1.7.0
  npm); cookbook numbering vs published package API needs checking
  against installed types; `google:` route reads only GEMINI_API_KEY
  env — stored CLI login does not feed omega-core, which is easy to
  misread as "already authenticated".
- Missing: one minimal crash-safe two-agent example pinned to the
  current npm version (checkpoint/resume is the night-shift pattern
  everyone needs); clearer distinction between CLI-stored credentials
  and omega-core env credentials.

## Together
- Strongest part: the handoff pattern — Omega crew writes a bounded
  task file (safe dependency bumps only, exact versions, do-not-merge),
  Tirion executes it headlessly, SonarQube quality gate decides merge.
  A first-party example of Omega invoking `tirion --prompt` and parsing
  its result JSON (including the zero-tool-call case above) would make
  this pattern copy-pasteable.
- Pull-the-plug result: killed our drill shift mid-pass (kill -9 after
  the inspector checkpoint); on resume Omega-side state skipped the
  completed inspector step (`resumeStep=review`) and finished cleanly.
  Checkpointing is ours, but the crew model made step boundaries obvious.
