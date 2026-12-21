/** Plain data handed to the 3D scenes. Kept free of three.js so pages can build it without loading the 3D chunk. */
export type NodeStatus = 'AVAILABLE' | 'IN_PROGRESS' | 'COOLDOWN' | 'FAILED' | 'INACTIVE'
/** status key used for colours: AWAITING = swap running, result not yet recorded */
export type StatusKey = NodeStatus | 'AWAITING'

export interface FleetNode {
  vin: string
  label: string | null
  status: NodeStatus
  awaiting: boolean
  mode: 'ONLINE' | 'OFFLINE'
  type: 'FLEET' | 'RETAIL'
  bp: number
  /** step progress of the running swap (0 when none) */
  stepsDone: number
  stepsTotal: number
  /** batteries placed in / received back from the station so far */
  bpIn: number
  bpOut: number
  /** epoch ms; cooldown ring is drawn while server time is before this */
  cooldownUntil: number | null
  /** station of the current swap, else of the latest swap (null when none recorded) */
  station: string | null
  attempts: number
  failures: number
}

/** A VIN as mapped to one station (from its swap records there). */
export interface StationVin {
  vin: string
  /** BP configuration of its latest swap at this station → vehicle model (1 scooter · 2 bike · 3 auto) */
  bp: number
  swaps: number
  successes: number
  failures: number
  /** the vehicle's live state is happening at this station (running here, or cooling down from a swap here) */
  here: boolean
}

export interface StationNode {
  id: string
  /** aggregated live status of the vehicles active at this station */
  status: StatusKey
  /** swap mode of the latest activity at this station */
  online: boolean
  vins: StationVin[]
  running: number
  /** latest cooldown end (epoch ms) among vehicles that last swapped here */
  cooldownUntil: number | null
  swaps: number
}

export interface FleetData {
  stations: StationNode[]
  /** live state of every vehicle (by VIN) */
  vehicles: Record<string, FleetNode>
  selStation: string | null
  selVin: string | null
  /** the featured VIN's swap, for the human-operated simulation (null when none to show) */
  sim?: SimInput | null
  /** visual-only controls of the simulation (they never touch a real swap) */
  simCtl?: SimCtl
  /** camera toolbar: chosen view (a new nonce re-fits it), zoom button presses as counters */
  cam?: CamCtl
}

export type CamView = 'auto' | 'front' | 'rear' | 'left' | 'right' | 'top' | 'iso'
export interface CamCtl { view: CamView; nonce: number; zoomIn: number; zoomOut: number }

export interface SimStep { key: string; label: string; done: boolean; ts: string | null; kind: string }
export interface SimInput {
  vin: string
  txn: string
  station: string
  bp: number
  /** backend status of the swap */
  status: 'IN_PROGRESS' | 'AWAITING_RESULT' | 'SUCCESS' | 'FAILED' | 'VOIDED'
  steps: SimStep[]
  failure: string | null
}
export interface SimCtl { paused: boolean; follow: boolean; resetNonce: number; liveNonce: number }
/** what the scene reports back about the simulation */
export interface SimStatus { txn: string; step: string; detail: string; tone: string; sync: string; playing: boolean }

export interface EnergyData {
  success: number
  failed: number
  /** success rate in % (null when no finished swaps) */
  rate: number | null
  /** finished swaps per BP configuration: 1, 2, 3 */
  bp: [number, number, number]
  active: number
  cooling: number
  available: number
  registered: number
}

/** Vehicle model by BP configuration (shared by the 3D deck and its panel). */
export const VEHICLE_NAME: Record<number, string> = { 1: 'Electric Scooter', 2: 'Electric Bike', 3: 'Electric Auto' }
export const vehicleName = (bp: number) => VEHICLE_NAME[bp] ?? `${bp} BP vehicle`

/** Window event a vehicle card sends to feature its VIN in the fleet deck (detail = VIN). */
export const FEATURE_EVENT = 'sixds:feature-vin'
export const featureVin = (vin: string) => window.dispatchEvent(new CustomEvent(FEATURE_EVENT, { detail: vin }))
