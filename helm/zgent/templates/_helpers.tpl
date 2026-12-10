{{- define "zgent.name" -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "zgent.labels" -}}
app.kubernetes.io/name: zgent
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "zgent.secretName" -}}
{{ include "zgent.name" . }}-secret
{{- end }}

{{/*
Return the secret name that the deployment should reference.
If the active provider has existingSecret set, use that; otherwise use the
chart-managed secret.
*/}}
{{- define "zgent.secretRef" -}}
{{- if and .Values.provider.openaiCompatible.enabled .Values.provider.openaiCompatible.existingSecret -}}
  {{- .Values.provider.openaiCompatible.existingSecret -}}
{{- else if and .Values.provider.anthropic.enabled .Values.provider.anthropic.existingSecret -}}
  {{- .Values.provider.anthropic.existingSecret -}}
{{- else if and .Values.provider.bedrock.enabled .Values.provider.bedrock.existingSecret -}}
  {{- .Values.provider.bedrock.existingSecret -}}
{{- else -}}
  {{- include "zgent.secretName" . -}}
{{- end -}}
{{- end }}

{{- define "zgent.workspacePvcName" -}}
{{- if .Values.workspace.existingClaim -}}
{{- .Values.workspace.existingClaim -}}
{{- else -}}
{{- include "zgent.name" . -}}-workspace
{{- end -}}
{{- end }}

{{- define "zgent.configPvcName" -}}
{{- if .Values.config.existingClaim -}}
{{- .Values.config.existingClaim -}}
{{- else -}}
{{- include "zgent.name" . -}}-config
{{- end -}}
{{- end }}
