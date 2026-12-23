# Tirion task — safe dependency updates (shift night-20261223)

Update only these dependencies, one commit each, then run the test suite.
Do not merge. Do not touch major-version updates; a human decides those.

- debug: 4.3.4 -> 4.4.3 (minor)
- lodash: 4.17.20 -> 4.18.1 (minor)
- semver: 7.5.4 -> 7.8.6 (minor)

Verify: install, run `npm test`, report pass/fail per package.
