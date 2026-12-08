import type { EntryRow } from '@/data/types'

/**
 * 夜间停电备用供电模块。
 *
 * 业务背景：村口泵站与安置点照明共用一台备用发电机。送电入口依据
 * 「发电机试机结果 + 负载需求」决定是否给照明/泵站送电，送电条件必须
 * 同时满足机组容量上限与连续用电标准；临时调整供给范围后，按当前已接
 * 负载计算机组还能再接多少瓦。没有实际插接与带载记录的一处只能记「待接」。
 */

export const MODULE = 'power'
export const ENTITY = '供电回执'
export const NAME = '备用供电'
export const OPERATION_TERM = '提交确认'
export const FIELDS = [
  '机组编号',
  '供电对象',
  '机组容量上限',
  '试机结果',
  '用电方式',
  '需求瓦数',
  '当前已接瓦数',
  '剩余可接瓦数',
  '蓄电余量',
  '实际插接',
  '带载记录',
  '开始抽水时刻',
  '照明剩余可用时间',
  '离线登记',
  '负责人',
  '备注',
]
export const REQUIRED_FIELDS = ['机组编号', '供电对象', '机组容量上限', '试机结果', '用电方式', '需求瓦数']
export const STATUS_ORDER = ['待接', '送电中', '已送电', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  确认送电: '送电中',
  登记送电回执: '已送电',
  撤回记录: '已撤回',
}

/** 只有带载试机合格的机组才能作为送电入口。 */
export const LOADED_TRIAL = '带载试机合格'
/** 本入口只受理连续供电需求（泵站刚签的连续供电需求）。 */
export const CONTINUOUS_USAGE = '连续供电'
export const TRIAL_OPTIONS = [LOADED_TRIAL, '空载试机', '未试机']
export const USAGE_OPTIONS = [CONTINUOUS_USAGE, '临时用电']
export const EVIDENCE_OPTIONS = ['是', '否']

const POWERED_STATUSES = ['送电中', '已送电']

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  if (!missing.includes('机组容量上限') && !Number.isFinite(parseWatts(values['机组容量上限']))) {
    missing.push('机组容量上限须填写有效功率（如 100kW）')
  }
  if (!missing.includes('需求瓦数') && !Number.isFinite(parseWatts(values['需求瓦数']))) {
    missing.push('需求瓦数须填写有效功率（如 150000瓦）')
  }
  if (values['试机结果']?.trim() && !TRIAL_OPTIONS.includes(values['试机结果'].trim())) {
    missing.push(`试机结果只能是：${TRIAL_OPTIONS.join('、')}`)
  }
  if (values['用电方式']?.trim() && !USAGE_OPTIONS.includes(values['用电方式'].trim())) {
    missing.push(`用电方式只能是：${USAGE_OPTIONS.join('、')}`)
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/**
 * 动作守卫（local-service 统一调用，其它模块未导出即不受影响）：
 * 「确认送电 / 登记送电回执」必须同时具备插接带载记录并满足送电条件，
 * 否则只能停在「待接」。
 */
export function guardAction(action: string, row: EntryRow, allRows: EntryRow[] = []): string | undefined {
  if (action !== '确认送电' && action !== '登记送电回执') return undefined
  if (!hasConnectionEvidence(row)) {
    return '无实际插接和带载记录的一处只能记待接，不能确认送电'
  }
  const sameGenerator = allRows.filter(
    (other) => other.id !== row.id && String(other['机组编号'] ?? '') === String(row['机组编号'] ?? ''),
  )
  const verdict = evaluatePowerEntry(row, sameGenerator)
  if (!verdict.eligible) return `不满足送电条件：${verdict.reasons.join('；')}`
  return undefined
}

/** 把「100kW / 100千瓦 / 150000瓦 / 150000W / 100」统一换算成瓦；无单位按千瓦处理。 */
export function parseWatts(text: unknown): number {
  const raw = String(text ?? '').trim()
  const num = parseFloat(raw.replace(/[^\d.]/g, ''))
  if (!Number.isFinite(num) || num < 0) return NaN
  if (/千瓦|kw/i.test(raw)) return num * 1000
  if (/瓦|w/i.test(raw)) return num
  return num * 1000
}

/** 把「8小时 / 8.5h / 120分钟」统一换算成小时。 */
export function parseHours(text: unknown): number {
  const raw = String(text ?? '').trim()
  const num = parseFloat(raw.replace(/[^\d.]/g, ''))
  if (!Number.isFinite(num) || num < 0) return NaN
  if (/分钟|min/i.test(raw)) return num / 60
  return num
}

export function generatorCapacityWatts(row: EntryRow): number {
  return parseWatts(row['机组容量上限'])
}

export function demandWatts(row: EntryRow): number {
  return parseWatts(row['需求瓦数'])
}

/** 带载试机合格：照明已通过带载试机，泵站机组也要满足这一条。 */
export function isTrialPassed(row: EntryRow): boolean {
  return String(row['试机结果'] ?? '') === LOADED_TRIAL
}

/** 是否连续用电标准（连续供电需求）。 */
export function isContinuous(row: EntryRow): boolean {
  return String(row['用电方式'] ?? '') === CONTINUOUS_USAGE
}

/** 现场是否同时具备实际插接与带载记录；缺一只能记「待接」。 */
export function hasConnectionEvidence(row: EntryRow): boolean {
  return String(row['实际插接'] ?? '') === '是' && String(row['带载记录'] ?? '') === '是'
}

/** 没有实际插接和带载记录的一处只能记待接，有记录才进入送电态。 */
export function supplyStatus(row: EntryRow): string {
  return hasConnectionEvidence(row) ? '送电中' : '待接'
}

/** 当前已接负载：同机组下、有插接带载记录且不在待接/已撤回的负载之和（瓦）。 */
export function connectedLoadWatts(rows: EntryRow[], generatorId?: string): number {
  return rows
    .filter((row) => (generatorId === undefined || String(row['机组编号'] ?? '') === generatorId))
    .filter((row) => hasConnectionEvidence(row) && !['待接', '已撤回'].includes(String(row.status)))
    .reduce((sum, row) => sum + (Number.isFinite(demandWatts(row)) ? demandWatts(row) : 0), 0)
}

export type CapacityHeadroom = {
  capacityWatts: number
  connectedWatts: number
  remainingWatts: number
}

/** 临时更换供给范围后，按当前已接负载判定机组还能接多少瓦。 */
export function availableHeadroom(capacityInput: unknown, connectedRows: EntryRow[]): CapacityHeadroom {
  const capacityWatts = parseWatts(capacityInput)
  const connectedWatts = connectedLoadWatts(connectedRows)
  const safeCapacity = Number.isFinite(capacityWatts) ? capacityWatts : 0
  return {
    capacityWatts: safeCapacity,
    connectedWatts,
    remainingWatts: Math.max(0, safeCapacity - connectedWatts),
  }
}

export type Eligibility = {
  eligible: boolean
  reasons: string[]
  capacityWatts: number
  demandWatts: number
  connectedWatts: number
  remainingWatts: number
}

/**
 * 送电条件：须同时满足
 * 1) 机组带载试机合格；2) 连续用电标准；3) 单机需求不超机组容量上限；
 * 4) 叠加当前已接负载后仍不超容量上限（连续供电要能长期同时带载）。
 *
 * 让机场景（照明转蓄电池、退出机组）可传 `connectedRows = []`，仅按本负载单机判定。
 */
export function evaluatePowerEntry(entry: EntryRow, connectedRows: EntryRow[] = []): Eligibility {
  const reasons: string[] = []
  const capacityWatts = generatorCapacityWatts(entry)
  const demand = demandWatts(entry)
  const generatorId = String(entry['机组编号'] ?? '')
  const connectedWatts = connectedLoadWatts(connectedRows, generatorId)

  if (!isTrialPassed(entry)) reasons.push('机组未通过带载试机，不具备送电入口条件')
  if (!isContinuous(entry)) reasons.push('只受理连续供电需求，临时用电不能按此入口送电')
  if (!Number.isFinite(capacityWatts) || capacityWatts <= 0) reasons.push('机组容量上限无效')
  if (!Number.isFinite(demand) || demand <= 0) reasons.push('需求瓦数无效')
  if (Number.isFinite(capacityWatts) && Number.isFinite(demand) && demand > capacityWatts) {
    reasons.push(`需求 ${formatWatts(demand)} 超过机组容量上限 ${formatWatts(capacityWatts)}`)
  }
  if (
    Number.isFinite(capacityWatts) &&
    Number.isFinite(demand) &&
    connectedWatts + demand > capacityWatts
  ) {
    reasons.push(
      `叠加当前已接 ${formatWatts(connectedWatts)} 后总载 ${formatWatts(connectedWatts + demand)} 超容量上限`,
    )
  }

  const safeCapacity = Number.isFinite(capacityWatts) ? capacityWatts : 0
  return {
    eligible: reasons.length === 0,
    reasons,
    capacityWatts: safeCapacity,
    demandWatts: Number.isFinite(demand) ? demand : 0,
    connectedWatts,
    remainingWatts: Math.max(0, safeCapacity - connectedWatts - (Number.isFinite(demand) ? demand : 0)),
  }
}

export type DispatchVerdict = {
  ok: boolean
  switchedToPump: boolean
  lightStatus: string
  pumpStatus: string
  capacityWatts: number
  lightDemandWatts: number
  pumpDemandWatts: number
  currentRemainingWatts: number
  switchedRemainingWatts: number | null
  lightRemainingMinutes: number | null
  powered: string[]
  waiting: string[]
  needsReturn: string[]
  message: string
}

/**
 * 共用一台备用机的调度（班长授权规则）：
 * - 默认先保住已接电的一处（照明已带载试机且有插接带载记录）；
 * - 泵站没有实际插接和带载记录只能记「待接」，需要泵站回场接线；
 * - 仅当泵机证据齐全、满足送电条件，且灯组有蓄电余量时，才把机组让给泵站，
 *   照明切换到蓄电池继续供电。
 */
export function dispatchSharedGenerator(lightRow: EntryRow, pumpRow: EntryRow): DispatchVerdict {
  const capacityInput = lightRow['机组容量上限'] ?? pumpRow['机组容量上限']
  const capacityWatts = parseWatts(capacityInput)
  const safeCapacity = Number.isFinite(capacityWatts) ? capacityWatts : 0
  const lightDemand = demandWatts(lightRow)
  const pumpDemand = demandWatts(pumpRow)
  const batteryHours = parseHours(lightRow['蓄电余量'])
  const lightRemainingMinutes = Number.isFinite(batteryHours) ? Math.round(batteryHours * 60) : null

  const lightName = String(lightRow['供电对象'] ?? '安置点照明')
  const pumpName = String(pumpRow['供电对象'] ?? '村口泵站')

  const lightConnected = isTrialPassed(lightRow) && hasConnectionEvidence(lightRow)
  // 让机后照明转蓄电池、退出机组，按泵单机判定；不让机时照明仍占着机组，按同时带载判定。
  const pumpStandaloneEligible = evaluatePowerEntry(pumpRow, []).eligible
  const pumpCombinedEligible = evaluatePowerEntry(pumpRow, [lightRow]).eligible
  const pumpHasEvidence = hasConnectionEvidence(pumpRow)
  const hasBattery = lightRemainingMinutes !== null && lightRemainingMinutes > 0

  const powered: string[] = []
  const waiting: string[] = []
  const needsReturn: string[] = []

  let switchedToPump = false
  let lightStatus = '待接'
  let pumpStatus = '待接'
  let message = ''

  if (lightConnected) {
    lightStatus = '送电中'
    powered.push(lightName)
  } else {
    waiting.push(lightName)
  }

  if (!pumpHasEvidence) {
    // 没有实际插接和带载记录的一处只能记待接。
    pumpStatus = '待接'
    waiting.push(pumpName)
    if (pumpRow['负责人']) needsReturn.push(String(pumpRow['负责人']))
    message = `泵站无实际插接与带载记录，只能记待接；机组先保「${lightName}」，待泵站回场接线`
  } else if (pumpStandaloneEligible && hasBattery) {
    // 灯组有蓄电余量，可把机组让给泵站，照明转蓄电池、退出机组。
    switchedToPump = true
    lightStatus = '待接'
    pumpStatus = '送电中'
    // 照明已退出机组、转蓄电池，实际占用这台机的只剩泵站。
    powered.length = 0
    powered.push(pumpName)
    waiting.push(`${lightName}（转蓄电池，剩余 ${formatDuration(lightRemainingMinutes ?? 0)}）`)
    message = `机组已让给「${pumpName}」，照明靠蓄电余量维持 ${formatDuration(lightRemainingMinutes ?? 0)}`
  } else if (pumpCombinedEligible) {
    // 无蓄电余量但两负载同时带载不超容量：机组同时带载，照明继续由机组供电。
    lightStatus = lightConnected ? '送电中' : '待接'
    pumpStatus = '送电中'
    powered.push(pumpName)
    message = hasBattery
      ? `照明与泵站均满足送电条件，机组同时带载`
      : `灯组无蓄电余量，机组同时带载照明与泵站`
  } else {
    pumpStatus = '待接'
    waiting.push(pumpName)
    if (pumpRow['负责人']) needsReturn.push(String(pumpRow['负责人']))
    message = `泵站暂不满足送电条件，机组继续保「${lightName}」`
  }

  const currentRemainingWatts = Math.max(
    0,
    safeCapacity - (lightConnected && Number.isFinite(lightDemand) ? lightDemand : 0),
  )
  const switchedRemainingWatts = switchedToPump
    ? Math.max(0, safeCapacity - (Number.isFinite(pumpDemand) ? pumpDemand : 0))
    : null

  return {
    ok: true,
    switchedToPump,
    lightStatus,
    pumpStatus,
    capacityWatts: safeCapacity,
    lightDemandWatts: Number.isFinite(lightDemand) ? lightDemand : 0,
    pumpDemandWatts: Number.isFinite(pumpDemand) ? pumpDemand : 0,
    currentRemainingWatts,
    switchedRemainingWatts,
    lightRemainingMinutes,
    powered,
    waiting,
    needsReturn,
    message,
  }
}

/** 照明剩余可用时间（分钟），取灯组蓄电余量。 */
export function lightingRemainingMinutes(lightRow: EntryRow): number | null {
  const hours = parseHours(lightRow['照明剩余可用时间'] ?? lightRow['蓄电余量'])
  return Number.isFinite(hours) ? Math.round(hours * 60) : null
}

export type ShiftVerification = {
  generatorId: string
  powered: { object: string; since: string; owner: string }[]
  waiting: { object: string; reason: string; owner: string }[]
  needsReturn: { object: string; owner: string }[]
}

/** 换班后核实：谁实际用了这台机、谁还等供电、需要谁回场。 */
export function verifyShiftHandoff(rows: EntryRow[]): ShiftVerification[] {
  const generatorIds = Array.from(new Set(rows.map((row) => String(row['机组编号'] ?? ''))))
  return generatorIds
    .filter((id) => id !== '')
    .map((generatorId) => {
      const group = rows.filter((row) => String(row['机组编号'] ?? '') === generatorId)
      const powered: ShiftVerification['powered'] = []
      const waiting: ShiftVerification['waiting'] = []
      const needsReturn: ShiftVerification['needsReturn'] = []

      for (const row of group) {
        if (String(row.status) === '已撤回') continue
        const object = String(row['供电对象'] ?? '')
        const owner = String(row['负责人'] ?? '')
        const since = String(row['开始抽水时刻'] ?? row['登记时间'] ?? '')
        if (hasConnectionEvidence(row) && POWERED_STATUSES.includes(String(row.status))) {
          powered.push({ object, since, owner })
        } else {
          waiting.push({ object, reason: '无实际插接与带载记录，只能记待接', owner })
          if (owner) needsReturn.push({ object, owner })
        }
      }
      return { generatorId, powered, waiting, needsReturn }
    })
}

export function formatWatts(watts: number): string {
  if (!Number.isFinite(watts)) return '—'
  if (watts >= 1000 && watts % 1000 === 0) return `${watts / 1000}kW`
  return `${Math.round(watts)}瓦`
}

export function formatDuration(totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return '—'
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${minutes}分钟`
  if (minutes === 0) return `${hours}小时`
  return `${hours}小时${minutes}分钟`
}

export function domainSnapshot(rows: EntryRow[]) {
  const connected = rows.filter((row) => hasConnectionEvidence(row) && POWERED_STATUSES.includes(String(row.status)))
  const waiting = rows.filter((row) => String(row.status) === '待接')
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    powered: connected.length,
    waiting: waiting.length,
    totalDemandWatts: rows.reduce((sum, row) => sum + (Number.isFinite(demandWatts(row)) ? demandWatts(row) : 0), 0),
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
