import { expect, test } from 'claude-code/testing'

import { bar, exitCodeOf, fmtDuration, logPathFromCommand, parseProgress, pushSample, rateEta } from './progress'

test('последний счётчик [N/M]', () => {
  expect(parseProgress('[1/10] a\n[5623/6016] kodik e1099 → ok\n')).toEqual({ n: 5623, m: 6016, pct: (5623 / 6016) * 100 })
})

test('счётчик больше знаменателя и нулевой знаменатель пропускаются', () => {
  expect(parseProgress('[3/5] ok [9/4] bad [1/0]')).toEqual({ n: 3, m: 5, pct: 60 })
})

test('процент после счётчика берётся последним', () => {
  expect(parseProgress('[1/10]\nDownloading 42.5%')).toEqual({ pct: 42.5 })
  expect(parseProgress('42%\n[2/4]')).toEqual({ n: 2, m: 4, pct: 50 })
})

test('процент больше 100 и пустой текст', () => {
  expect(parseProgress('cpu 250%')).toEqual({})
  expect(parseProgress('')).toEqual({})
})

test('лог из перенаправления', () => {
  expect(logPathFromCommand('npx tsx a.ts > /c/tmp/x.log 2>&1; echo exit=$?')).toBe('/c/tmp/x.log')
  expect(logPathFromCommand('cmd >> "C:/a b/log.txt"')).toBe('C:/a b/log.txt')
  expect(logPathFromCommand('cmd 2>&1 > /dev/null')).toBeUndefined()
  expect(logPathFromCommand('cmd 2>err.txt')).toBeUndefined()
  expect(logPathFromCommand('echo hi')).toBeUndefined()
})

test('код выхода — последний', () => {
  expect(exitCodeOf('x\n[exited with code 0]\n')).toBe(0)
  expect(exitCodeOf('[exited with code 1]\n[exited with code 3]')).toBe(3)
  expect(exitCodeOf('running')).toBeUndefined()
})

test('скорость и ETA', () => {
  const s = [{ t: 0, n: 0 }, { t: 60_000, n: 100 }]
  expect(rateEta(s, 400)).toEqual({ perMin: 100, etaS: 180 })
  expect(rateEta([{ t: 0, n: 5 }], 10)).toEqual({})
  expect(rateEta([{ t: 0, n: 5 }, { t: 1000, n: 5 }], 10)).toEqual({})
})

test('окно скорости — последние 10 минут', () => {
  const s = [{ t: 0, n: 0 }, { t: 20 * 60_000, n: 1000 }, { t: 25 * 60_000, n: 1100 }]
  expect(rateEta(s, undefined).perMin).toBe(20)
  const r = rateEta([{ t: 0, n: 0 }, { t: 15 * 60_000, n: 10 }, { t: 20 * 60_000, n: 60 }], undefined)
  expect(r.perMin).toBe(10)
})

test('точки: без повторов, сброс при откате счётчика, не больше 200', () => {
  expect(pushSample([{ t: 0, n: 1 }], 5, 1)).toEqual([{ t: 0, n: 1 }])
  expect(pushSample([{ t: 0, n: 9 }], 5, 2)).toEqual([{ t: 5, n: 2 }])
  let s: { t: number; n: number }[] = []
  for (let i = 0; i < 250; i++) s = pushSample(s, i, i)
  expect(s.length).toBe(200)
})

test('полоса и длительность', () => {
  expect(bar(50, 10)).toBe('█████░░░░░')
  expect(bar(150, 4)).toBe('████')
  expect(bar(-5, 4)).toBe('░░░░')
  expect(fmtDuration(45)).toBe('45с')
  expect(fmtDuration(125)).toBe('2м 5с')
  expect(fmtDuration(7800)).toBe('2ч 10м')
})
