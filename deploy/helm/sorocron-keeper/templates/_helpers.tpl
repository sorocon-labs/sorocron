{{/*
An environment variable value. Numbers in values.yaml are read as float64,
which `quote` prints in exponent form (3600000 becomes "3.6e+06"), so they
go through toJson, which prints them in full.
*/}}
{{- define "sorocron-keeper.envValue" -}}
{{- if kindIs "float64" . }}{{ toJson . | quote }}{{ else }}{{ . | quote }}{{ end }}
{{- end }}
