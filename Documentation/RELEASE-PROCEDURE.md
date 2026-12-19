# Release and rollback procedure

The release model is one permanent userscript on `main` plus four verified bundles and a manifest served from the same pinned commit.

## Before merging

1. Start from the latest `main` and work on a feature branch (for example `update-resilience`).
2. For every stage: edit sources, update tests, run `npm run build:bundles`, run `npm test`, inspect the full diff, update `PROGRESS.md`/`AI_STATE.txt` when architecture or state changes, commit and push the branch.
3. Confirm the working tree is clean except intended changes.
4. Confirm the single userscript location: only `Puppet-Client.user.js` at the repository root.
5. Confirm `Puppet-Client.user.js` `@version` matches `package.json`; `LOADER_VERSION` is independent and only changes when the bootstrap changes.
6. Confirm `minLoaderVersion` in `scripts/build-config.js` is still compatible with existing installations unless a loader update is genuinely required.

## Verification commands

```bash
npm run build:bundles
git diff --exit-code -- dist
npm test
node --check Puppet-Client.user.js
git diff --stat main...HEAD
git log --oneline main..HEAD
```

The CI workflow `.github/workflows/bond-engine.yml` performs the same build, `git diff --exit-code -- dist`, and full test run.

## Release checklist

- [ ] All stage commits pushed to the working branch.
- [ ] Full test suite passes (current expectation: 209 tests).
- [ ] Build succeeds and `dist/` matches source exactly.
- [ ] `dist/manifest.json` has the intended version, build ID, `minLoaderVersion`, `runtimeContract`, `protocolVersion`, four ordered bundles, byte sizes and SHA-256 hashes.
- [ ] No stale extra file exists in `dist/` (the build refuses to run if one is present).
- [ ] Build configuration validation passes (`Tests/Build.test.js`).
- [ ] Loader tests include invalid/incompatible manifest, missing/extra/duplicate/wrong-order bundle, HTML, size/hash, retry exhaustion, CSP/execution failure and newer-build auto-update.
- [ ] No overwrite of existing account data without a tested additive migration.
- [ ] No protocol version change unless intentionally designed and tested.
- [ ] QA review completed and recorded in `Documentation/QA-REVIEW.md`.
- [ ] Live Bondage Club checks recorded if performed; otherwise explicitly marked NOT TESTED.

## Merge and publish

1. Fetch latest `main` and merge or rebase the working branch; resolve conflicts carefully.
2. Re-run build, `git diff --exit-code -- dist`, and full tests after conflict resolution.
3. Merge into `main` and push.
4. Record the final `main` commit SHA.
5. Verify published files from that exact commit, not from a branch or older cache:
   - `https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`
   - `https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/dist/manifest.json`
   - all four `dist/Puppet-Client.*.js` bundles.
6. Download each published file and compare SHA-256/bytes with the committed files and with the manifest.
7. Confirm the manifest build ID equals the SHA-256 of the `path:sha256` lines, truncated to 16 hex characters.
8. Confirm the manifest version matches `package.json` and the userscript `@version`/`LOADER_VERSION` values are as intended.
9. Confirm the userscript `@downloadURL` and `@updateURL` still point to the permanent `main` loader and no second loader exists.
10. Record the verification result in the final report. Mark live-game checks as NOT TESTED unless actually observed.

## Failure and rollback

If a published release fails validation, startup health or a live check:

1. Stop further promotion.
2. Preserve the failing commit and record the failure category and exact error.
3. Keep account data: do not change storage schema or delete data as part of rollback.
4. Restore a known-good commit by reverting the bad commit on `main` (safe auditable history) or publish a corrective release with a new version and rebuilt `dist/`.
5. Re-run build/tests and the published-file verification above.
6. Users receive the corrected release on their next page load. The loader has no automatic stale-cache fallback and never runs an unverified older build.
7. If the defect is in the loader itself, userscript managers deliver the corrected userscript through `@updateURL`; normal application releases do not require this.

Do not force users onto an incompatible release and do not merge merely to finish a task when a critical check fails.
