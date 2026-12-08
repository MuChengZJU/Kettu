// Human-readable Chinese approval explanation generator with safe template substitution.

import type { RedlineCode } from '@shared/approval'

export interface ExplanationInput {
  readonly kind:
    'redline' | 'ceiling_exceeded' | 'force_manual_override' | 'audit_unhealthy' | 'default_ask'
  readonly redlineCode?: RedlineCode
  readonly action?: string
  readonly target?: string
  readonly cwd?: string | null
  readonly rule?: string
  readonly detail?: string
  readonly template?: string
}

const MAX_EXPLANATION_LENGTH = 240
function sanitizePlainText(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out += code < 32 || code === 127 ? ' ' : text[i]!
  }
  return out.replace(/\s+/g, ' ').trim()
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(0, maxLen - 1))}…`
}

function defaultRedlineReason(code: RedlineCode | undefined, target: string): string {
  const t = target || '未知目标'
  switch (code) {
    case 'RECURSIVE_OR_MASS_DELETE':
      return `【红线拦截 · 仅限单次确认】检测到递归/强制删除或核心路径删除（${t}），涉及工作区及临时目录外的路径，可能造成不可逆数据丢失。`
    case 'CREDENTIAL_OR_KEY_PATH':
      return `【红线拦截 · 仅限单次确认】正在尝试访问高敏感私钥/凭据文件（${t}），已阻止自动放行。`
    case 'CRITICAL_CONFIG_OR_SYSTEM_TAMPER':
      return `【红线拦截 · 仅限单次确认】检测到修改关键系统或配置文件（${t}），已阻止自动放行。`
    case 'DESTRUCTIVE_GIT_OR_FORCE_PUSH':
      return `【红线拦截 · 仅限单次确认】检测到高危 Git 操作（${t}），可能覆盖远端分支历史或丢弃本地改动。`
    case 'PRIVILEGE_OR_SYSTEM_CONTROL':
      return `【红线拦截 · 仅限单次确认】检测到提权、系统控制或云元数据访问操作（${t}），已阻止自动放行。`
    case 'UPSTREAM_DESTRUCTIVE':
      return `【红线拦截 · 仅限单次确认】该工具被标记为破坏性操作（${t}），需要您亲自单次确认。`
    case 'INCOMPLETE_OR_OPAQUE_EXECUTION':
      return `【红线拦截 · 仅限单次确认】检测到参数不完整、路径不可解析或包含动态混淆链的操作（${t}），已阻止自动放行。`
    default:
      return `【红线拦截 · 仅限单次确认】检测到高危敏感操作（${t}），已阻止自动放行。`
  }
}

function defaultBaseReason(input: ExplanationInput, target: string): string {
  const t = target || '当前操作'
  switch (input.kind) {
    case 'redline':
      return defaultRedlineReason(input.redlineCode, t)
    case 'ceiling_exceeded':
      return `操作超出当前会话权限上限（${t}），请人工确认后继续。`
    case 'force_manual_override':
      return `已命中强制人工确认规则（${t}），请确认后继续。`
    case 'audit_unhealthy':
      return `审计日志写入异常，已自动暂停静默放行，请人工确认操作（${t}）。`
    case 'default_ask':
    default:
      return `操作超出当前自动放行范围（${t}），请确认后继续。`
  }
}

/** Formats a plain-text Chinese approval explanation, honoring an optional safe user template. */
export function formatApprovalExplanation(input: ExplanationInput): string {
  const target = sanitizePlainText(input.target ?? '')
  const action = sanitizePlainText(input.action ?? '')
  const cwd = sanitizePlainText(input.cwd ?? '')
  const rule = sanitizePlainText(input.rule ?? input.redlineCode ?? '')
  const reason = defaultBaseReason(input, target)

  const rawTemplate = input.template?.trim() ?? ''
  if (!rawTemplate) {
    return truncateText(sanitizePlainText(reason), MAX_EXPLANATION_LENGTH)
  }

  // Safe single-pass placeholder replacement (no regex backreference or eval).
  const tokens: Record<string, string> = {
    '{reason}': reason,
    '{action}': action || '工具调用',
    '{target}': target || '当前目标',
    '{cwd}': cwd || '-',
    '{rule}': rule || '-',
  }

  let rendered = rawTemplate
  for (const [placeholder, replacement] of Object.entries(tokens)) {
    if (rendered.includes(placeholder)) {
      rendered = rendered.split(placeholder).join(replacement)
    }
  }

  // Ensure redline explanations always retain the redline warning prefix even with custom templates.
  const cleaned = sanitizePlainText(rendered)
  if (input.kind === 'redline' && !cleaned.includes('红线') && !cleaned.includes('单次确认')) {
    return truncateText(`【红线拦截 · 仅限单次确认】${cleaned}`, MAX_EXPLANATION_LENGTH)
  }
  return truncateText(cleaned || reason, MAX_EXPLANATION_LENGTH)
}
