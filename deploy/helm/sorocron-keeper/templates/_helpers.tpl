{{/*
An environment variable value. Numbers in values.yaml are read as float64,
which `quote` prints in exponent form (3600000 becomes "3.6e+06"), so they
go through toJson, which prints them in full.
*/}}
{{- define "sorocron-keeper.envValue" -}}
{{- if kindIs "float64" . }}{{ toJson . | quote }}{{ else }}{{ . | quote }}{{ end }}
{{- end }}

{{/*
The keeper image. keeper.implementation=rust selects the Rust keeper image
unless image.repository was overridden from the TypeScript default.
*/}}
{{- define "sorocron-keeper.image" -}}
{{- $repository := .Values.image.repository -}}
{{- if and (eq .Values.keeper.implementation "rust") (eq $repository "ghcr.io/sorocon-labs/sorocron-keeper") -}}
{{- $repository = "ghcr.io/sorocon-labs/sorocron-keeper-rs" -}}
{{- end -}}
{{- printf "%s:%s" $repository .Values.image.tag -}}
{{- end }}
