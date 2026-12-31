This updates the existing DeepDive catalog entry in `data/plugins/jfxia__DeepDive.yml` for the **v1.2.2** release.

- Points `tarball` at the v1.2.2 release asset: https://github.com/jfxia/DeepDive/releases/download/v1.2.2/dsh-deepdive-1.2.2.tgz
- Keeps the clearer user-facing English and Chinese descriptions that explain what DeepDive does, the two execution modes, supported desktop interactions, and what each run returns.
- Leaves `url`, `name`, `category`, and `icon` unchanged. Only the single catalog entry file is modified.

Validation:

- The v1.2.2 release contains `dsh-deepdive-1.2.2.tgz`, built from the tagged source.
- `npm test` passes 47 tests, including injected hangs, deadline, heartbeat, cancellation, pilot-budget, and OCR cleanup regressions.
- `npm run check` validates the package manifest, bundled resources, locales, and marketplace release references.
- Release notes: https://github.com/jfxia/DeepDive/releases/tag/v1.2.2

Thanks for reviewing!
