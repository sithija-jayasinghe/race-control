# Releasing

Versions follow [Semantic Versioning](https://semver.org/). Before 1.0.0, a minor version (0.x.0) adds features or changes something people rely on, such as the hook settings; a patch version (0.x.y) only fixes bugs. 1.0.0 is for the public launch, once the [definition of done](SPEC.md#11-definition-of-done-for-the-mvp) is met.

A release marks a point worth telling people about. It doesn't deploy: the live site already runs the latest `main`.

## Steps

1. On a branch, in small commits:
   - move the `Unreleased` entries in [`CHANGELOG.md`](../CHANGELOG.md) under a new `## [X.Y.Z] - YYYY-MM-DD` heading, and update the links at the bottom
   - set `version` to `X.Y.Z` in the root `package.json` and in every package

   Open a pull request and merge it into `main`.
2. Update your local `main`, then create a **signed** tag on it and push it:

   ```sh
   git switch main && git pull --ff-only
   git tag -s vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

3. The [release workflow](../.github/workflows/release.yml) then:
   - refuses the tag if its commit isn't on `main`, if a package has another version, or if `CHANGELOG.md` has no entry for it
   - runs lint, type-check, the tests and the web build
   - publishes the GitHub Release, with the changelog entry as its notes
4. Check the [release page](https://github.com/sithija-jayasinghe/race-control/releases).

## Rules

- Never move or delete a version tag. Fix a bad release with a new patch version.
- Say in the changelog when a release needs action: a new environment variable, new hook settings to copy, or a new Claude Code version. Database migrations run by themselves when the server starts.
