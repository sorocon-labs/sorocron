# SoroCron keeper in Rust (issue #239). Build context is the repository root,
# so the image can bundle deployments/<network>.json:
#
#   docker build -f keeper-rs/Dockerfile -t sorocron-keeper-rs .
#   docker run --env-file keeper-bot/.env sorocron-keeper-rs
#
# Same environment variables as the TypeScript keeper image (see
# docs/configuration.md); the two images are interchangeable in the
# Kubernetes manifest and the Helm chart (`image.repository`).

# ---- build ------------------------------------------------------------------
# keeper-rs needs Rust 1.93 or newer (rust-version in Cargo.toml).
FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY keeper-rs/Cargo.toml keeper-rs/Cargo.lock ./
# Build the dependencies on their own first, so source edits don't rebuild them.
RUN mkdir src && echo "fn main() {}" > src/main.rs \
    && cargo build --release --locked \
    && rm -rf src target/release/deps/sorocron_keeper* target/release/sorocron-keeper* \
              target/release/.fingerprint/sorocron-keeper-*
COPY keeper-rs/src src
# COPY keeps the sources' original timestamps, which can be older than the
# placeholder build above; touch them so cargo rebuilds the real keeper.
RUN find src -name '*.rs' -exec touch {} + \
    && cargo build --release --locked && strip target/release/sorocron-keeper

# ---- runtime ----------------------------------------------------------------
# distroless/cc: glibc, libgcc and CA certificates (for RPC and webhook TLS),
# no shell or package manager. The :nonroot tag runs as uid 65532.
FROM gcr.io/distroless/cc-debian12:nonroot AS runtime
WORKDIR /app
COPY --from=build /src/target/release/sorocron-keeper /usr/local/bin/sorocron-keeper
# The keeper finds the registry id in deployments/<network>.json when
# SOROCRON_CONTRACT_ID is unset, searching up from the working directory.
COPY deployments deployments
USER nonroot:nonroot
# /metrics and /healthz, as in the TypeScript image. The image has no shell
# for a HEALTHCHECK; Kubernetes and Helm probe /healthz over HTTP instead.
ENV METRICS_PORT=9464 LOG_FORMAT=json
EXPOSE 9464
ENTRYPOINT ["/usr/local/bin/sorocron-keeper"]
