#!/usr/bin/env bash
# Issue #238: deploy/kubernetes/keeper.yaml's ConfigMap and the Helm chart's
# default render must set the same environment variables with the same values.
# Needs helm and yq (mikefarah, preinstalled on GitHub's Ubuntu runners).
set -euo pipefail
cd "$(dirname "$0")/.."

chart=$(helm template keeper deploy/helm/sorocron-keeper \
  | yq -r 'select(.kind == "Deployment") | .spec.template.spec.containers[0].env[] | .name + "=" + (.value // "")' \
  | sort)
manifest=$(yq -r 'select(.kind == "ConfigMap") | .data | to_entries[] | .key + "=" + (.value | tostring)' \
  deploy/kubernetes/keeper.yaml | sort)

if [ "$chart" != "$manifest" ]; then
  echo "::error::deploy/kubernetes/keeper.yaml and the Helm chart defaults differ (< chart, > keeper.yaml):"
  diff <(echo "$chart") <(echo "$manifest") || true
  exit 1
fi
echo "keeper.yaml and the Helm chart set the same $(echo "$chart" | wc -l | tr -d ' ') variables"
