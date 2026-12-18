# Releasing

For maintainers. Releases are built and deployed by GitHub Actions. Do not run `mvn release:*` locally.

## Release

1. Make sure `develop` is up to date and contains the changes for the release.
2. In GitHub, open Actions → **Release** → Run workflow on branch `develop`. Enter `releaseVersion` (bare number, e.g. `1.0.0`, no `-SNAPSHOT`) and optionally `developmentVersion`. The workflow refuses to run on any other branch.
3. The workflow:
   - creates branch `release/v<version>` and runs `release:prepare` (release commit and tag `v<version>`, pom versions set to the release version);
   - pushes the branch and the tag to origin;
   - runs `release:perform`, which deploys the pom, the zip (`DreamweaverTalespin-<version>.zip`) and `maven-metadata.xml` to GitHub Packages (`https://maven.pkg.github.com/stoerr/DreamweaverTalespin`);
   - if the deploy fails, deletes the remote tag and release branch;
   - opens a PR `release/v<version>` → `develop` and merges it (with `--delete-branch`), since `develop` is protected.
4. Check the run log for the uploads of `.pom`, `.zip` and `maven-metadata.xml`.

Each failure point exits with its own code (30–33) so the failing step is identifiable from the log.

## Next development version

Run Actions → **Set version** on `develop` with `version` (bare number, e.g. `1.1.0`). On `develop` this goes through a PR; on other branches it commits directly.

## Troubleshooting

- If the release PR step fails with "GitHub Actions is not permitted to create or approve pull requests", enable Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests".
