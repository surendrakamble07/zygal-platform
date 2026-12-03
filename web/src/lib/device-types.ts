export interface Device {
  id: string
  site_id: string
  sim_name: string | null
  sim_number: string | null
  link_ip: string | null
  link_mac_id: string | null
  vault_tam: string | null
  cash_counter_tam: string | null
  main_door_tam: string | null
  ngl_main_door_tam: string | null
  device_status: 'Active' | 'Replaced'
  notes: string | null
  sim_photo_path: string | null
}

export const SIM_NUMBER_FORMAT_ERROR =
  'SIM number must be 18 to 22 digits, with no spaces or symbols.'

export function simNumberFormatError(value: string): string | null {
  const simNumber = value.trim()
  return simNumber && !/^[0-9]{18,22}$/.test(simNumber)
    ? SIM_NUMBER_FORMAT_ERROR
    : null
}
