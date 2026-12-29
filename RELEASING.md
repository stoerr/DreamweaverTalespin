# Releasing

For maintainers. Releases are built and deployed by GitHub Actions. Use **Squash and merge** for pull requests. Do not run `mvn release:*` locally.

## Release

1. Make sure `develop` is up to date and contains the changes for the release.
2. In GitHub, open Actions → **Release** → Run workflow on branch `develop`. Enter `releaseVersion` (bare number, e.g. `1.0.0`, no `-SNAPSHOT`) and optionally `developmentVersion`. The workflow refuses to run on any other branch.
3. The workflow:
   - creates branch `release/v<version>` and runs `release:prepare` (release commit and tag `v<version>`, pom versions set to the release version);
   - pushes the branch and the tag to origin in one atomic operation;
   - runs `release:perform`, which deploys the pom, the zip (`DreamweaverTalespin-<version>.zip`) and `maven-metadata.xml` to GitHub Packages (`https://maven.pkg.github.com/stoerr/DreamweaverTalespin`);
   - if publishing fails after the refs were pushed, deletes the remote tag and release branch;
   - after publishing succeeds, deploys the exact `v<version>` tag to IONOS and GitHub Pages. It opens a separate PR `release/v<version>` → `develop` for the version changes. Deployment can finish while this PR waits for checks. GitHub squash-merges the PR when its requirements are met.
4. Check the run log for the uploads of `.pom`, `.zip` and `maven-metadata.xml`, the IONOS upload and restart, and the Pages deployment.

Each failure point exits with its own code (30–33) so the failing step is identifiable from the log.

## Deploy to IONOS

1. In GitHub, create an environment named `ionos`. Set `IONOS_HOST` to the actual SSH hostname or IPv4 address. Set `IONOS_USER` to the SSH login name if it differs from `hps`. The workflow uses port 22.
2. Create a dedicated SSH key for the workflow that can be used without a passphrase. Append the public key to `~/.ssh/authorized_keys` for that user on IONOS. Save the private key as the environment secret `IONOS_SSH_PRIVATE_KEY`.
3. Save the verified IONOS host key as a complete `known_hosts` entry in the environment secret `IONOS_KNOWN_HOSTS`. The entry must match `IONOS_HOST`. Use the host key from a trusted source, such as a previously verified local `known_hosts` entry. SSH rejects a missing or changed host key.
4. Open Actions → **Deploy to IONOS** → **Run workflow**. Leave the Branch menu on `develop`, the repository default, or select another branch. The workflow checks out that branch's commit at dispatch time, syncs `bin/`, `docs/`, and `storyserver/` into `storyteller/` in the SSH user's home directory, and runs `bin/restartjobs.sh dreamweavertalespin` after the sync succeeds. The live `server.conf`, stories, and logs are preserved. No Maven build, version change, tag, or package publish is involved.

A successful GitHub Packages release calls the same deployment workflow with the release tag. Both paths use the `ionos` environment and share a concurrency group.

## Deploy the SPA to GitHub Pages

1. In GitHub, open **Settings → Pages** and set **Source** to **GitHub Actions**. Keep the existing custom domain in the Pages settings.
2. The `github-pages` environment currently allows `develop`. To publish from a different branch via the manual deploy, add that branch to the environment's deployment branch rules.
3. After the IONOS restart succeeds, the workflow publishes `docs/` from the same commit to the public Pages site. Pushes that change `docs/` on `develop` also publish Pages without deploying to IONOS.

## Testing a release

Smoke test the release both from the code and from the published package. Use a fresh `mktemp -d` directory for each step and never reuse a previous one. Export `OPENAI_API_KEY` in the shell first. Do not print its value.

### 1. From the code (tag `v<version>`)

1. Export the tag into a new directory and build it (needs Java 17 and Maven 3):

   ```sh
   SRC=$(mktemp -d) && git archive v<version> | tar -x -C "$SRC"
   (cd "$SRC" && mvn -B -DskipTests package)
   ```

2. Unpack the built zip into a new install directory:

   ```sh
   INST=$(mktemp -d) && unzip -q "$SRC/target/DreamweaverTalespin-<version>.zip" -d "$INST"
   ```

3. Start the server from a new working directory and run the checks in "Checks" below:

   ```sh
   WORK=$(mktemp -d) && cd "$WORK" && cp "$INST/server.conf.example" server.conf
   "$INST/bin/start.sh"
   ```

### 2. From the GitHub Packages zip

1. Download the zip into a new directory with the token from `gh` (the same path as INSTALLATION.md, option B):

   ```sh
   PKG=$(mktemp -d) && cd "$PKG"
   curl -fL -H "Authorization: Bearer $(gh auth token)" -o DreamweaverTalespin-<version>.zip \
     https://maven.pkg.github.com/stoerr/DreamweaverTalespin/net/stoerr/dreamweavertalespin/dreamweavertalespin/<version>/dreamweavertalespin-<version>.zip
   ```

   The file must be the same size as the `.zip` built in step 1 (it is the same artifact).

2. Unzip it into a new install directory and start from a new working directory, as above.

### Checks (run for each of the two installs)

1. `curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" http://localhost:<port>/` gives `302 http://localhost:<port>/storyindex.html`, and `curl -s -o /dev/null -w "%{http_code}\n" http://localhost:<port>/storyindex.html` gives `200`.
2. Create a small story. Use an export JSON with `"version": 1` and `storyState.outline` containing two chapters (`title`, `description`, `details`). Import it with `"$INST/bin/uploadstory.sh" <file> <slug>`, which prints `{"status":"created",...}`.
3. Fetch `http://localhost:<port>/stories/<slug>/chapters/001.md` (generation takes about 30 to 60 seconds). It must return 200 with non-empty text. Chapter 2 generates in the background.
4. `grep ' ERROR ' logs/dreamweaver.log` must show no lines. Cover image generation is a separate step; report its result separately.
5. Stop with `"$INST/bin/stop.sh"` from the working directory, then delete the temp directories with `rm -rf` on those exact paths.

Use a chat model in `server.conf` that the API key can access. The example uses `chatModel=gpt-6.2-sol`. Deprecated or unknown models fail with HTTP 500 for every generation request, and the log shows the model error.

## Next development version

Run Actions → **Set version** on `develop` with `version` (bare number, e.g. `1.1.0`). On `develop` this goes through a PR; on other branches it commits directly.

## Troubleshooting

- If the release PR step fails with "GitHub Actions is not permitted to create or approve pull requests", enable Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests".
- If GitHub shows **Approve workflows to run** on the automatically opened release PR, approve the checks there so GitHub can finish merging the version changes.
