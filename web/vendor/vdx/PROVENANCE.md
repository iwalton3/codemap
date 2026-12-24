# Vendored: vdx-web framework

`framework.js` is the self-contained built bundle from /working/vdx-web/dist/framework.js
(zero external imports). Update by re-copying that file. Source: https://github.com/iwalton/vdx-web

`router.js` — from /working/vdx-web/dist/router.js (interoperates with framework.js via the global customElements registry).
`../marked.min.js` — marked v12.0.2 (MIT), from cl-pprint/static/vendor/marked.min.js. Markdown renderer.

_2026-07-15 re-vendor: framework.js + router.js updated with fixes for dynamic-SVG namespace and router :param* binding (see BUG-REPORT-from-codemap.RESPONSE.md)._

_2026-12-10 re-vendor: framework.js + router.js and both `.d.ts` from vdx-web v1.3.0 (`d94f19df`, public main). sha256: framework.js `acc4d6c80055300a540725c577006dd385bd4197f5e4e9186a4c6c8741277f15`, router.js `81b67e6add80ab79d516a2e00605bd1d8893734873764076beea4801bb2f19bf`._

_2026-12-23 re-vendor: framework.js + router.js from vdx-web v1.3.1 (`cf91f3f8`), security fixes; the `.d.ts` files did not change. It replaces a build from before the 1.3.0 release. sha256: framework.js `f52c87c9d7881d53a95acb783ce2fbe144ce353630482624442ac08921364a43`, router.js `2d867be9f3a34d95090c215a8c7a60c23d576886fbed7977cbe16dde369b2320`._

## Type declarations

`framework.d.ts` / `router.d.ts` are copied from `/working/vdx-web/lib/` (the
same source tree the bundles are built from) and are what makes `checkJs` mean
anything for the app — see `web/tsconfig.json`.

They describe `lib/`, not the `dist/` bundle, so re-check the two after any
re-vendor. As of this copy nothing the `.d.ts` declares is missing from the
bundle (the failure that would matter: an import that compiles and is undefined
at runtime). Twelve bundle exports are untyped — `contain`, `createRoot`,
`flushEffects`, `setEffectErrorHandler`, `clearTemplateCache` and the `isX`
guards, all optimizer-facing, plus `boolProp` and `STATE_FIELD` — none imported
by this app.

The framework's own template lint covers the string-form bindings TypeScript
treats as opaque text. **It runs in the e2e suite** (`src/e2e/vdx-lint.e2e.ts`),
so it is no longer something to remember at re-vendoring time — that sentence is
what it replaced. It *skips* when the tool is absent, like the puppeteer and
real-repo suites, because the tool is not this project's to own:

```sh
CODEMAP_VDX_TOOLS=/path/to/vdx-web/tools npm run e2e
```

To run it by hand against a working tree:

```sh
cd /working/vdx-web/tools && node optimize.js -i <codemap>/web --templates-only
```
