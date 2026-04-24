{{- define "free-code.name" -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "free-code.labels" -}}
app.kubernetes.io/name: free-code
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "free-code.secretName" -}}
{{ include "free-code.name" . }}-secret
{{- end }}

{{/*
Return the secret name that the deployment should reference.
If the active provider has existingSecret set, use that; otherwise use the
chart-managed secret.
*/}}
{{- define "free-code.secretRef" -}}
{{- if and .Values.provider.openaiCompatible.enabled .Values.provider.openaiCompatible.existingSecret -}}
  {{- .Values.provider.openaiCompatible.existingSecret -}}
{{- else if and .Values.provider.anthropic.enabled .Values.provider.anthropic.existingSecret -}}
  {{- .Values.provider.anthropic.existingSecret -}}
{{- else if and .Values.provider.bedrock.enabled .Values.provider.bedrock.existingSecret -}}
  {{- .Values.provider.bedrock.existingSecret -}}
{{- else -}}
  {{- include "free-code.secretName" . -}}
{{- end -}}
{{- end }}

{{- define "free-code.workspacePvcName" -}}
{{- if .Values.workspace.existingClaim -}}
{{- .Values.workspace.existingClaim -}}
{{- else -}}
{{- include "free-code.name" . -}}-workspace
{{- end -}}
{{- end }}

{{- define "free-code.configPvcName" -}}
{{- if .Values.config.existingClaim -}}
{{- .Values.config.existingClaim -}}
{{- else -}}
{{- include "free-code.name" . -}}-config
{{- end -}}
{{- end }}
