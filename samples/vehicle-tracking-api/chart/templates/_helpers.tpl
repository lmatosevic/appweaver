{{/* The labels of every resource of the release */}}
{{- define "app.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | quote }}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/* The labels selecting the instances of the release */}}
{{- define "app.selectorLabels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* The image of the application */}}
{{- define "app.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag }}
{{- end }}

{{/* The Secret holding the secret environment variables */}}
{{- define "app.secretName" -}}
{{ .Values.existingSecret | default (printf "%s-env" .Release.Name) }}
{{- end }}

{{/* The port the probes reach: the one of the server, or of the health listener without one */}}
{{- define "app.port" -}}
{{- if .Values.server }}{{ .Values.server.port }}{{- else }}{{ .Values.health.port }}{{- end }}
{{- end }}

{{/* Whether the worker instances run the background work, a non-empty text when they do */}}
{{- define "app.worker" -}}
{{- if .Values.worker }}{{- if .Values.worker.enabled }}true{{- end }}{{- end }}
{{- end }}

{{/* Whether an init container of the instance applies the migrations instead of the job, a non-empty text when it does */}}
{{- define "app.migrateOnStart" -}}
{{- if .Values.migrations }}{{- if .Values.migrations.enabled }}{{- if eq (.Values.migrations.runIn | default "job") "initContainer" }}true{{- end }}{{- end }}{{- end }}
{{- end }}
