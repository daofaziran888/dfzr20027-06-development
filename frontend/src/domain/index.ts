import * as warehouse from './warehouse'
import * as sandbag from './sandbag'
import * as pump from './pump'
import * as lifejacket from './lifejacket'
import * as generator from './generator'
import * as light from './light'
import * as tent from './tent'
import * as point from './point'
import * as patrol from './patrol'
import * as damage from './damage'
import * as apply from './apply'
import * as giveback from './giveback'
import * as warn from './warn'
import * as drill from './drill'
import * as contact from './contact'
import * as vehicle from './vehicle'
import * as medicine from './medicine'
import * as duty from './duty'
import * as draft from './draft'
import * as exportMod from './export'
import * as power from './power'

const DOMAINS = {
  warehouse,
  sandbag,
  pump,
  lifejacket,
  generator,
  light,
  tent,
  point,
  patrol,
  damage,
  apply,
  giveback,
  warn,
  drill,
  contact,
  vehicle,
  medicine,
  duty,
  draft,
  exportMod,
  power,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
