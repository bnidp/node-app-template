# node-app-template

A template repository for a TypeScript service on Node.js for the bnidp platform: Fastify, JSON logs,
`/healthz`, `/readyz`, Prometheus metrics on a port of their own, one example route, a distroless non-root
image for linux/amd64 and linux/arm64, Helm values for the platform chart and thin CI callers.

It is built and tested against LearnKube's
[Kubernetes production readiness checklist](https://learnkube.com/production-best-practices) of 40 items:
[what the template does, what the platform does and what is left to you](https://github.com/bnidp/platform/blob/main/docs/production-readiness.md).

## What is in it

| Path                                                       | What                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`                                                     | The service. `config.ts`: every setting is a required environment variable. `app.ts`: `/healthz`, `/readyz`, `/v1/hello`, with metrics, log line and request ID around all of them. `metrics.ts`: `/metrics` on `METRICS_PORT` only. `main.ts`: start and shutdown. |
| `Containerfile`                                            | Multi-stage: Node.js build stage, `gcr.io/distroless/nodejs26-debian13:nonroot`, both pinned by digest, user 65532, compiled output and production packages only.                                                                                                   |
| `.npmrc`                                                   | No package runs code when it is installed.                                                                                                                                                                                                                          |
| `deploy/values.yaml`, `values-{preview,staging,prod}.yaml` | Values of `charts/app`. No image tag, host or platform label: the platform provides them.                                                                                                                                                                           |
| `mise.toml`                                                | Tools and the tasks `dev`, `test`, `lint`, `fmt`, `image`, `conformance`.                                                                                                                                                                                           |
| `.github/workflows/`                                       | `ci`, `preview`, `release` call the reusable workflows of `bnidp/.github`; `release-please` makes release PRs and starts `release`.                                                                                                                                 |

Every setting `<NAME>` can come from a file that `<NAME>_FILE` names. Use that for secrets.

## Development

```sh
mise install && lefthook install
mise run dev          # PORT 8080, metrics on 9090; Node.js runs the TypeScript as it is
mise run test
mise run lint         # prettier, tsc, eslint, npm audit, signatures, licences, toolchain match
mise run fmt
mise run image        # linux/arm64 image <directory>:dev
mise run conformance  # the image, run as the platform runs it; needs docker
```

## A new app

Nothing in here has to be renamed. The platform creates the repository from this template when an app
enters its [catalog](https://github.com/bnidp/platform/blob/main/docs/onboarding.md): it sets the settings,
the label `preview` and `.github/CODEOWNERS`, which this template therefore does not have. The name of the
app is the name of the repository. The package is called `service` in every app; rename it if you like.

Replace this README with your own. When `/v1/hello` goes, give the task `conformance` in `mise.toml` another
request of the app.

## A database

`database: {postgres: {}}` in `deploy/values.yaml` makes one. What the code needs is a diff in
[docs/database.md](docs/database.md): `git apply docs/database.md`.

## Traces

Every request but the probes has a span, and its lines in the log have the `trace_id`. The platform says where spans go
(`OTEL_EXPORTER_OTLP_ENDPOINT`); without that, as on a laptop, there are none. `src/traces.ts` makes them.
When the app calls another one, hand the trace on, as
[`tracedFetch`](https://github.com/bnidp/demo-apps/blob/main/apps/storefront/src/traces.ts) of a demo app does.
[Traces on the platform](https://github.com/bnidp/platform/blob/main/docs/contracts.md#traces).

## Resources

The requests and the limit fit this template, not your app: measure, then set them. The JavaScript heap may
take 60% of the memory limit (`Containerfile`); without that flag it may grow to 256 MiB whatever the limit
is. One process uses one CPU for JavaScript: more replicas, not more CPU, make it faster.

## Delivery

- **Pull request**: `ci.yaml` runs `app-ci` (lint, tests, a render of `deploy/`, conformance) and
  `lint-workflows`. With the label `preview` (branches of this repository only), `preview.yaml` builds and
  signs `ghcr.io/bnidp/<app>:pr-<n>-<head sha>`.
- **main**: release-please opens a release PR. Merging it creates the tag `v<version>` and starts
  `release.yaml`.
- **Tag `v*`**: `app-release` builds both platforms, scans, signs and attests the image and only
  then publishes the tag. Kargo discovers the tag and promotes it; nothing here writes to `gitops`.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/).
