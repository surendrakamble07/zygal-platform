import { useQuery } from '@tanstack/react-query'
import { supabase } from './supabase'
import type { Device } from './device-types'

export function useDevicesForSite(siteId: string | undefined) {
  return useQuery({
    queryKey: ['devices', 'by-site', siteId],
    enabled: !!siteId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('devices')
        .select(
          'id, site_id, sim_name, sim_number, link_ip, link_mac_id, vault_tam, cash_counter_tam, main_door_tam, ngl_main_door_tam, device_status, notes, sim_photo_path',
        )
        .eq('site_id', siteId)
        .is('deleted_at', null)
        .order('device_status')
      if (error) throw error
      return (data ?? []) as Device[]
    },
  })
}

export async function findActiveDeviceIdentifierConflict(
  simNumber: string,
  linkMacId: string,
  excludedDeviceId: string | null,
): Promise<{ field: 'SIM number' | 'Link MAC ID'; value: string } | null> {
  const identifiers = [
    { column: 'sim_number' as const, field: 'SIM number' as const, value: simNumber },
    { column: 'link_mac_id' as const, field: 'Link MAC ID' as const, value: linkMacId },
  ]

  for (const identifier of identifiers) {
    if (!identifier.value) continue

    let query = supabase
      .from('devices')
      .select('id')
      .eq('device_status', 'Active')
      .is('deleted_at', null)
      .eq(identifier.column, identifier.value)
    if (excludedDeviceId) query = query.neq('id', excludedDeviceId)

    const { data, error } = await query.limit(1).maybeSingle()
    if (error) throw error
    if (data) return { field: identifier.field, value: identifier.value }
  }

  return null
}
