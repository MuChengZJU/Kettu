import { useTranslation } from 'react-i18next'
import { APPROVAL_ENGINE_FEATURE } from '@shared/remote/protocol'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { useHostsStore } from '@renderer/stores/hosts'
import { useHostInfo } from './host-info'

/** The host on the tray, shown and not chosen. */
export function HostChip({ hostId }: { hostId: string | null }) {
  const { t } = useTranslation('composer')
  const host = useHostInfo(hostId)
  const remoteHost = useHostsStore((s) =>
    hostId ? s.status?.hosts?.find((h) => h.id === hostId) : undefined,
  )
  const unupgradedRemote =
    hostId !== null &&
    remoteHost?.connection.state === 'online' &&
    (!remoteHost.connection.features?.includes(APPROVAL_ENGINE_FEATURE) ||
      (remoteHost.connection.approval !== undefined &&
        (!remoteHost.connection.approval.enabled ||
          remoteHost.connection.approval.managedHarnesses.length === 0)))
  if (!host.name) return null
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              className="ui-as-tray-link kettu-tray-link--host"
              data-static=""
              data-remote={hostId ? '' : undefined}
            />
          }
        >
          <HostIcon platform={host.platform} className="size-3.5" />
          <span className="kettu-tray-link__text">{host.name}</span>
        </TooltipTrigger>
        <TooltipContent>{host.name}</TooltipContent>
      </Tooltip>
      {unupgradedRemote ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex shrink-0 items-center rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning" />
            }
          >
            {t('place.unupgradedNode')}
          </TooltipTrigger>
          <TooltipContent>{t('place.unupgradedNodeHint')}</TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}
