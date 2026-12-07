export const PROVIDER_PROTOCOLS = ['jev_decisions', 'openai_chat', 'anthropic_messages'] as const
export type ApprovalProtocol = (typeof PROVIDER_PROTOCOLS)[number]

export interface CredentialInput {
  id?: string
  label: string
  endpoint: string
  protocol: ApprovalProtocol
  key: string
}
export interface CredentialMeta {
  id: string
  label: string
  endpoint: string
  protocol: ApprovalProtocol
  keyHint: string
}
export interface ApprovalSecretsPush {
  version: number
  byId: Record<string, { endpoint: string; protocol: ApprovalProtocol; key: string }>
}
