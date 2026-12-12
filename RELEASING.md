# Releasing Freehand

The GitHub Actions workflow publishes stable `vX.Y.Z` tags from `main` to `@minttttt/dsh-freehand`. npm trusts the `release.yml` workflow in `MinTTT/dsh-freehand` through GitHub OIDC. Keep repository write access limited to trusted maintainers. The workflow needs no saved npm token.

1. Start on a clean, up-to-date `main`. Run `npm test` against the installed DSH runtime.
2. Run `npm version patch --no-git-tag-version` for a patch release. Use `minor` or `major` for a larger change. Update the tagged GitHub install examples in both READMEs. Keep `engines.dsh` within the tested range.
3. Commit the version and documentation, push `main`, and check the [compatibility run](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml).
4. Tag that commit and push the tag. These PowerShell commands read the version from the manifest.

   ```powershell
   $tag = 'v' + (node -p "require('./package.json').version")
   git tag -a $tag -m "Freehand $tag"
   git push origin "refs/tags/$tag"
   ```

5. Check the [release run](https://github.com/MinTTT/dsh-freehand/actions/workflows/release.yml). It reruns all six compatibility jobs on the tag, publishes the package with provenance, verifies the public tarball, updates the [Discover index](./index.json) on `main`, and creates the GitHub Release. Run `git pull --ff-only` to bring the index commit into the local checkout.

If npm accepts an upload but takes longer than the verification window to serve it, wait for the version to appear on the [registry](https://www.npmjs.com/package/@minttttt/dsh-freehand), then use **Re-run failed jobs**. A rerun accepts an already published version only when its SHA-512 digest matches the packed contents. For a release that needs a code change, make a new commit and release a new version. Leave published versions and tags intact.
