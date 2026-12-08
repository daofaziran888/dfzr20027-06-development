/**
 * 备用供电模块 — 夜间停电备用供给回执关键业务逻辑测试
 */
import { describe, expect, it } from 'vitest'
import * as power from '../src/domain/power'
import { createEntry, listEntries, resetModule, runAction } from '../src/api/local-service'
import type { EntryRow } from '../src/data/types'

function makeRow(over: Partial<EntryRow> = {}): EntryRow {
  return {
    id: 1,
    status: '待接',
    pending: true,
    abnormal: false,
    机组编号: 'GEN-009',
    供电对象: '安置点照明',
    机组容量上限: '100kW',
    试机结果: power.LOADED_TRIAL,
    用电方式: power.CONTINUOUS_USAGE,
    需求瓦数: '20kW',
    当前已接瓦数: '0',
    剩余可接瓦数: '',
    蓄电余量: '6小时',
    实际插接: '否',
    带载记录: '否',
    开始抽水时刻: '',
    照明剩余可用时间: '6小时',
    离线登记: '是',
    负责人: '周凯',
    备注: '',
    ...over,
  }
}

describe('功率与时长换算', () => {
  it('parseWatts 统一换算为瓦（无单位按千瓦）', () => {
    expect(power.parseWatts('100kW')).toBe(100000)
    expect(power.parseWatts('100千瓦')).toBe(100000)
    expect(power.parseWatts('90000瓦')).toBe(90000)
    expect(power.parseWatts('150000W')).toBe(150000)
    expect(power.parseWatts('100')).toBe(100000)
  })

  it('parseWatts 对非法输入返回 NaN', () => {
    expect(Number.isNaN(power.parseWatts(''))).toBe(true)
    expect(Number.isNaN(power.parseWatts('无'))).toBe(true)
  })

  it('parseHours 支持小时与分钟', () => {
    expect(power.parseHours('6小时')).toBe(6)
    expect(power.parseHours('120分钟')).toBe(2)
    expect(power.parseHours('8.5h')).toBeCloseTo(8.5)
  })
})

describe('送电条件 — 容量上限与连续用电双约束', () => {
  it('带载试机合格 + 连续供电 + 不超容量时允许送电', () => {
    const row = makeRow({ 实际插接: '是', 带载记录: '是' })
    const result = power.evaluatePowerEntry(row)
    expect(result.eligible).toBe(true)
    expect(result.reasons).toHaveLength(0)
    expect(result.remainingWatts).toBe(80000)
  })

  it('未通过带载试机或非连续供电应拒绝', () => {
    const noTrial = power.evaluatePowerEntry(makeRow({ 试机结果: '空载试机' }))
    expect(noTrial.eligible).toBe(false)
    expect(noTrial.reasons.some((r) => r.includes('带载试机'))).toBe(true)

    const temp = power.evaluatePowerEntry(makeRow({ 用电方式: '临时用电' }))
    expect(temp.eligible).toBe(false)
    expect(temp.reasons.some((r) => r.includes('连续供电'))).toBe(true)
  })

  it('单机需求超机组容量上限应拒绝', () => {
    const over = power.evaluatePowerEntry(makeRow({ 需求瓦数: '120kW' }))
    expect(over.eligible).toBe(false)
    expect(over.reasons.some((r) => r.includes('超过机组容量上限'))).toBe(true)
  })

  it('叠加当前已接负载后超容量应拒绝（连续供电须同时带载）', () => {
    // 照明已接 20kW，泵站再要 90kW，合计 110kW > 100kW。
    const light = makeRow({ id: 1, 供电对象: '安置点照明', 需求瓦数: '20kW', 实际插接: '是', 带载记录: '是', status: '送电中' })
    const pump = makeRow({ id: 2, 供电对象: '村口泵站', 需求瓦数: '90kW', 实际插接: '是', 带载记录: '是' })
    const result = power.evaluatePowerEntry(pump, [light])
    expect(result.eligible).toBe(false)
    expect(result.connectedWatts).toBe(20000)
    expect(result.reasons.some((r) => r.includes('超容量上限'))).toBe(true)
  })
})

describe('剩余可接容量 — 按当前已接负载判定', () => {
  it('availableHeadroom 只统计有插接带载记录的在供负载', () => {
    const rows = [
      makeRow({ id: 1, 供电对象: '照明', 需求瓦数: '20kW', 实际插接: '是', 带载记录: '是', status: '送电中' }),
      makeRow({ id: 2, 供电对象: '泵站', 需求瓦数: '90kW', 实际插接: '否', 带载记录: '否', status: '待接' }),
    ]
    const headroom = power.availableHeadroom('100kW', rows)
    expect(headroom.connectedWatts).toBe(20000)
    expect(headroom.remainingWatts).toBe(80000)
  })

  it('切换供给范围（让机给泵站）后剩余容量按新的已接负载计算', () => {
    const rows = [
      makeRow({ id: 1, 供电对象: '泵站', 需求瓦数: '90kW', 实际插接: '是', 带载记录: '是', status: '送电中' }),
    ]
    const headroom = power.availableHeadroom('100kW', rows)
    expect(headroom.connectedWatts).toBe(90000)
    expect(headroom.remainingWatts).toBe(10000)
  })
})

describe('待接判定 — 无实际插接与带载记录', () => {
  it('hasConnectionEvidence 要求插接与带载同时成立', () => {
    expect(power.hasConnectionEvidence(makeRow({ 实际插接: '是', 带载记录: '是' }))).toBe(true)
    expect(power.hasConnectionEvidence(makeRow({ 实际插接: '是', 带载记录: '否' }))).toBe(false)
    expect(power.hasConnectionEvidence(makeRow({ 实际插接: '否', 带载记录: '是' }))).toBe(false)
    expect(power.supplyStatus(makeRow({ 实际插接: '否', 带载记录: '否' }))).toBe('待接')
    expect(power.supplyStatus(makeRow({ 实际插接: '是', 带载记录: '是' }))).toBe('送电中')
  })
})

describe('共用备用机调度 — 班长授权规则', () => {
  const light = makeRow({
    id: 1,
    供电对象: '安置点照明',
    需求瓦数: '20kW',
    实际插接: '是',
    带载记录: '是',
    status: '送电中',
    蓄电余量: '6小时',
  })

  it('泵站无插接带载记录只能记待接，机组先保照明并要求回场', () => {
    const pump = makeRow({ id: 2, 供电对象: '村口泵站', 需求瓦数: '90kW', 实际插接: '否', 带载记录: '否', 负责人: '马超' })
    const verdict = power.dispatchSharedGenerator(light, pump)
    expect(verdict.switchedToPump).toBe(false)
    expect(verdict.lightStatus).toBe('送电中')
    expect(verdict.pumpStatus).toBe('待接')
    expect(verdict.powered).toContain('安置点照明')
    expect(verdict.waiting.some((w) => w.includes('村口泵站'))).toBe(true)
    expect(verdict.needsReturn).toContain('马超')
    expect(verdict.currentRemainingWatts).toBe(80000)
    expect(verdict.switchedRemainingWatts).toBeNull()
  })

  it('泵站证据齐全且灯组有蓄电余量时，把机组让给泵站、照明转蓄电池', () => {
    const pump = makeRow({ id: 2, 供电对象: '村口泵站', 需求瓦数: '90kW', 实际插接: '是', 带载记录: '是', 负责人: '马超' })
    const verdict = power.dispatchSharedGenerator(light, pump)
    expect(verdict.switchedToPump).toBe(true)
    expect(verdict.pumpStatus).toBe('送电中')
    expect(verdict.lightStatus).toBe('待接')
    // 让机后照明转蓄电池、退出机组，实际占用这台机的只剩泵站。
    expect(verdict.powered).toEqual(['村口泵站'])
    expect(verdict.waiting.some((w) => w.includes('安置点照明'))).toBe(true)
    expect(verdict.lightRemainingMinutes).toBe(360)
    // 切换后机组只带泵站 90kW，剩余 10kW。
    expect(verdict.switchedRemainingWatts).toBe(10000)
  })

  it('灯组无蓄电余量时不得让机，机组继续保照明', () => {
    const lightNoBattery = makeRow({ ...light, 蓄电余量: '0小时' })
    const pump = makeRow({ id: 2, 供电对象: '村口泵站', 需求瓦数: '90kW', 实际插接: '是', 带载记录: '是' })
    const verdict = power.dispatchSharedGenerator(lightNoBattery, pump)
    expect(verdict.switchedToPump).toBe(false)
    expect(verdict.lightStatus).toBe('送电中')
  })
})

describe('换班核实', () => {
  it('verifyShiftHandoff 区分实际用机、等待供电与需回场人员', () => {
    const rows = [
      makeRow({ id: 1, 供电对象: '安置点照明', 实际插接: '是', 带载记录: '是', status: '送电中', 负责人: '周凯' }),
      makeRow({ id: 2, 供电对象: '村口泵站', 实际插接: '否', 带载记录: '否', status: '待接', 负责人: '马超' }),
    ]
    const result = power.verifyShiftHandoff(rows)
    expect(result).toHaveLength(1)
    const group = result[0]
    expect(group.generatorId).toBe('GEN-009')
    expect(group.powered.map((p) => p.object)).toEqual(['安置点照明'])
    expect(group.waiting.map((w) => w.object)).toEqual(['村口泵站'])
    expect(group.needsReturn.map((n) => n.owner)).toContain('马超')
  })

  it('已撤回记录不参与换班核实', () => {
    const rows = [
      makeRow({ id: 3, 供电对象: '已撤照明', 实际插接: '是', 带载记录: '是', status: '已撤回' }),
    ]
    const result = power.verifyShiftHandoff(rows)
    expect(result[0].powered).toHaveLength(0)
    expect(result[0].waiting).toHaveLength(0)
  })
})

describe('照明剩余可用时间与格式化', () => {
  it('lightingRemainingMinutes 取分钟', () => {
    expect(power.lightingRemainingMinutes(makeRow({ 照明剩余可用时间: '6小时' }))).toBe(360)
    expect(power.lightingRemainingMinutes(makeRow({ 照明剩余可用时间: '90分钟' }))).toBe(90)
  })

  it('formatDuration 与 formatWatts 输出可读单位', () => {
    expect(power.formatDuration(360)).toBe('6小时')
    expect(power.formatDuration(90)).toBe('1小时30分钟')
    expect(power.formatWatts(100000)).toBe('100kW')
    expect(power.formatWatts(90000)).toBe('90kW')
    expect(power.formatWatts(95500)).toBe('95500瓦')
  })
})

describe('动作与校验', () => {
  it('动作目标符合待接/送电中/已送电/已撤回流转', () => {
    expect(power.actionTarget('确认送电')).toBe('送电中')
    expect(power.actionTarget('登记送电回执')).toBe('已送电')
    expect(power.actionTarget('撤回记录')).toBe('已撤回')
    expect(power.actionTarget('不存在')).toBeUndefined()
  })

  it('validate 检查必填与枚举、功率格式', () => {
    expect(power.validate({ 机组编号: '', 供电对象: '', 机组容量上限: '', 试机结果: '', 用电方式: '', 需求瓦数: '' }).length).toBeGreaterThanOrEqual(6)
    const badEnum = power.validate({ 机组编号: 'G', 供电对象: 'X', 机组容量上限: '100kW', 试机结果: '随便', 用电方式: power.CONTINUOUS_USAGE, 需求瓦数: '10kW' })
    expect(badEnum.some((m) => m.includes('试机结果'))).toBe(true)
    const badPower = power.validate({ 机组编号: 'G', 供电对象: 'X', 机组容量上限: 'abc', 试机结果: power.LOADED_TRIAL, 用电方式: power.CONTINUOUS_USAGE, 需求瓦数: '10kW' })
    expect(badPower.some((m) => m.includes('机组容量上限'))).toBe(true)
  })
})

describe('动作守卫 — 只能从待接进入送电态', () => {
  it('guardAction 拦截缺插接带载记录与不满足送电条件的动作', () => {
    const noEvidence = makeRow({ 实际插接: '否', 带载记录: '否' })
    expect(power.guardAction('确认送电', noEvidence)).toContain('待接')

    const overCapacity = makeRow({ 实际插接: '是', 带载记录: '是', 需求瓦数: '120kW' })
    const blocked = power.guardAction('登记送电回执', overCapacity)
    expect(blocked).toBeTruthy()
    expect(blocked).toContain('送电条件')

    // 非送电动作不拦截。
    expect(power.guardAction('撤回记录', noEvidence)).toBeUndefined()
  })

  it('满足条件的回执可通过守卫', () => {
    const ok = makeRow({ 实际插接: '是', 带载记录: '是', 需求瓦数: '20kW' })
    expect(power.guardAction('确认送电', ok, [])).toBeUndefined()
  })

  it('local-service 集成：无证据的泵站只能停在待接，证据齐全可送电', () => {
    resetModule('power')
    const pending = createEntry('power', {
      机组编号: 'GEN-T', 供电对象: '村口泵站', 机组容量上限: '100kW',
      试机结果: power.LOADED_TRIAL, 用电方式: power.CONTINUOUS_USAGE, 需求瓦数: '90kW',
      实际插接: '否', 带载记录: '否', 负责人: '马超',
    })
    expect(pending.ok).toBe(true)
    const pumpRow = listEntries('power', { 供电对象: '村口泵站' }).items.find((r) => r['机组编号'] === 'GEN-T')
    expect(pumpRow).toBeTruthy()
    const rejected = runAction('power', Number(pumpRow!.id), '确认送电')
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('待接')

    const ready = createEntry('power', {
      机组编号: 'GEN-T', 供电对象: '安置点照明', 机组容量上限: '100kW',
      试机结果: power.LOADED_TRIAL, 用电方式: power.CONTINUOUS_USAGE, 需求瓦数: '20kW',
      实际插接: '是', 带载记录: '是', 负责人: '周凯',
    })
    expect(ready.ok).toBe(true)
    const lightRow = listEntries('power', { 供电对象: '安置点照明' }).items.find((r) => r['机组编号'] === 'GEN-T')
    const accepted = runAction('power', Number(lightRow!.id), '确认送电')
    expect(accepted.ok).toBe(true)
    expect(accepted.message).toContain('送电中')

    const finalized = runAction('power', Number(lightRow!.id), '登记送电回执')
    expect(finalized.ok).toBe(true)
    const settled = listEntries('power', { 供电对象: '安置点照明' }).items.find((r) => r['机组编号'] === 'GEN-T')
    expect(settled!.status).toBe('已送电')
    expect(settled!.pending).toBe(false)
    resetModule('power')
  })
})
