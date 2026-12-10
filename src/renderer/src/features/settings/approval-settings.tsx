// Settings > Agents > Unified approval interceptor configuration rows.

import { useTranslation } from 'react-i18next'
import { ApprovalRulesEditor, SmartApprovalEditor } from './approval-smart-rows'
import { APPROVAL_ENGINE_FEATURE, APPROVAL_V3_FEATURE } from '@shared/approval'
import { useHostScope } from '@renderer/stores/host-scope'
import { isWeb } from '@renderer/lib/platform'
import { useWebHostStore } from '@renderer/stores/web-host'
import { useHostsStore } from '@renderer/stores/hosts'
import {
  ApprovalEnabledSwitch,
  ApprovalForceManualSwitch,
  ApprovalHarnessesRow,
  ApprovalListField,
  ApprovalTemplateField,
} from './approval-settings-rows'
import type { GroupDef, RowDef } from './model'
import { GroupNote } from './rows'

/** Unified approval interceptor settings group under Settings > Agents. */
export function useApprovalSettingsRows(): RowDef[] {
  const { t } = useTranslation('settings')
  const { hostId } = useHostScope()
  const remoteHost = useHostsStore((s) =>
    hostId ? s.status?.hosts?.find((h) => h.id === hostId) : undefined,
  )
  const webConnection = useWebHostStore((s) => s.host?.connection)
  const connection = hostId === null ? webConnection : remoteHost?.connection
  const supports = (feature: string) =>
    (hostId === null && !isWeb) ||
    (connection?.state === 'online' && connection.features?.includes(feature) === true)
  const hostSupportsApproval = supports(APPROVAL_ENGINE_FEATURE)

  const group: GroupDef = {
    id: 'approval',
    label: t('agents.approval.group'),
    note: (
      <GroupNote>
        {hostId === null && !isWeb
          ? t('agents.approval.configurationOnly')
          : hostSupportsApproval
            ? t('agents.approval.note')
            : t('agents.approval.unupgradedHost')}
      </GroupNote>
    ),
  }

  const v3 = supports(APPROVAL_V3_FEATURE)
  const disabled = !hostSupportsApproval

  return [
    {
      id: 'approval-enabled',
      setting: 'agents.approval-enabled',
      group,
      render: () => (
        <ApprovalEnabledSwitch label={t('agents.approval.enabled.name')} disabled={disabled} />
      ),
    },
    {
      id: 'approval-force-manual',
      setting: 'agents.approval-force-manual',
      group,
      render: () => (
        <ApprovalForceManualSwitch
          label={t('agents.approval.forceManualAll.name')}
          disabled={disabled}
        />
      ),
    },
    {
      id: 'approval-harnesses',
      setting: 'agents.approval-harnesses',
      group,
      layout: 'block',
      render: (text) => <ApprovalHarnessesRow text={text} disabled={disabled} />,
    },
    ...(v3
      ? ([
          {
            id: 'approval-rules',
            setting: 'agents.approval-rules',
            group,
            layout: 'block',
            render: (text) => (
              <div className="grid min-w-0 gap-3">
                {text}
                <ApprovalRulesEditor key={hostId ?? 'local'} />
              </div>
            ),
          },
          {
            id: 'approval-smart',
            setting: 'agents.approval-smart',
            group,
            layout: 'block',
            render: (text) => (
              <div className="grid min-w-0 gap-3">
                {text}
                <SmartApprovalEditor key={hostId ?? 'local'} />
              </div>
            ),
          },
        ] satisfies RowDef[])
      : []),
    {
      id: 'approval-trusted-mcp',
      setting: 'agents.approval-trusted-mcp',
      group,
      layout: 'block',
      render: (text) => (
        <ApprovalListField
          text={text}
          field="trustedMcpServers"
          placeholder={t('agents.approval.trustedMcp.placeholder')}
          disabled={disabled}
        />
      ),
    },
    {
      id: 'approval-command-prefixes',
      setting: 'agents.approval-command-prefixes',
      group,
      layout: 'block',
      render: (text) => (
        <ApprovalListField
          text={text}
          field="allowedCommandPrefixes"
          placeholder={t('agents.approval.commandPrefixes.placeholder')}
          disabled={disabled}
        />
      ),
    },
    {
      id: 'approval-force-ask',
      setting: 'agents.approval-force-ask',
      group,
      layout: 'block',
      render: (text) => (
        <ApprovalListField
          text={text}
          field="forceAskPatterns"
          placeholder={t('agents.approval.forceAsk.placeholder')}
          disabled={disabled}
        />
      ),
    },
    {
      id: 'approval-explanation-template',
      setting: 'agents.approval-explanation-template',
      group,
      layout: 'block',
      render: (text) => (
        <ApprovalTemplateField
          text={text}
          placeholder={t('agents.approval.explanationTemplate.placeholder')}
          disabled={disabled}
        />
      ),
    },
  ]
}
