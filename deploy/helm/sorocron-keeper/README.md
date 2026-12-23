# sorocron-keeper Helm chart

Runs a SoroCron keeper on Kubernetes. The chart can run either keeper
implementation; both read the same environment variables, so switching does
not change the rest of the configuration.

| `keeper.implementation` | Image |
| --- | --- |
| `typescript` (default) | `ghcr.io/sorocon-labs/sorocron-keeper` |
| `rust` | `ghcr.io/sorocon-labs/sorocron-keeper-rs` |

## Usage

TypeScript keeper (default):

```sh
helm install keeper deploy/helm/sorocron-keeper
```

Rust keeper:

```sh
helm install keeper deploy/helm/sorocron-keeper --set keeper.implementation=rust
```

Setting `image.repository` to anything other than the default
`ghcr.io/sorocon-labs/sorocron-keeper` overrides the image selected by
`keeper.implementation`; `image.tag` applies to either implementation.

## Verifying the render

```sh
helm lint deploy/helm/sorocron-keeper
helm template keeper deploy/helm/sorocron-keeper
helm lint deploy/helm/sorocron-keeper --set keeper.implementation=rust
helm template keeper deploy/helm/sorocron-keeper --set keeper.implementation=rust
```
