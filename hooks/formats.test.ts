import { expect, test } from 'claude-code/testing'

import { analyze } from './analyze'

test('nextest: строка теста даёт n/m и имя, FAIL — ошибка', () => {
  const a = analyze('    Starting 2059 tests across 7 binaries (1521 tests skipped)\n        FAIL [   0.608s] ( 629/2059) omi-engines::tts_stream a_voice\n')
  expect(a.n).toBe(629)
  expect(a.m).toBe(2059)
  expect(a.phase).toBe('тест: omi-engines::tts_stream')
  expect(a.errors).toBe(1)
})

test('nextest: итог', () => {
  const a = analyze('     Summary [  60.169s] 2059 tests run: 2056 passed, 3 failed, 31 skipped')
  expect(a.phase).toBe('итог: ✓2056 ✗3 за 60.169с')
  expect(a.pct).toBe(100)
})

test('cargo: бар Building и Finished', () => {
  expect(analyze('   Building [=======================> ] 950/957: mixtape').n).toBe(950)
  expect(analyze('    Finished `test` profile [unoptimized + debuginfo] target(s) in 12m 24s').phase).toBe('собрано (test) за 12m 24s')
  expect(analyze('    Finished 1 bundle at:').phase).toBe('готово: 1 bundle')
})

test('cargo test result', () => {
  expect(analyze('test result: FAILED. 8 passed; 3 failed; 0 ignored').phase).toBe('test result: ✓8 ✗3')
})

test('vitest итог', () => {
  expect(analyze('      Tests  14 failed | 3224 passed | 20 skipped (3258)').phase).toBe('итог: ✓3224 ✗14 из 3258')
})

test('Playwright: всего и текущий тест', () => {
  const a = analyze('Running 65 tests using 3 workers\n  ok 12 [chromium] › e2e/task.spec.ts:10:1 › task opens (1.2s)\n')
  expect(a.n).toBe(12)
  expect(a.m).toBe(65)
})

test('Gradle', () => {
  expect(analyze('> Task :app:testDebugUnitTest FAILED').errors).toBe(1)
  expect(analyze('BUILD SUCCESSFUL in 1m 2s').phase).toBe('собрано за 1m 2s')
})

test('vite и Next', () => {
  expect(analyze('✓ 606 modules transformed.').phase).toBe('vite: модулей 606')
  expect(analyze('✓ built in 8.72s').phase).toBe('vite: собрано за 8.72s')
  expect(analyze('Generating static pages (12/40)').n).toBe(12)
})

test('git: Updating files и rebase', () => {
  const a = analyze('Updating files:  10% (904/9036)')
  expect(a.n).toBe(904)
  expect(a.m).toBe(9036)
  expect(analyze('Rebasing (1/79)Rebasing (2/79)').n).toBe(2)
})

test('tqdm, pytest, кадры', () => {
  expect(analyze('  1%|          | 1/160 [00:00<00:33,  4.69it/s]').m).toBe(160)
  expect(analyze('........ [ 92%]').pct).toBe(92)
  expect(analyze('frame 2400/2508  t=40.00s').n).toBe(2400)
})

test('pnpm, npm, killed, отказ классификатора', () => {
  expect(analyze('Progress: resolved 217, reused 26, downloaded 137, added 162, done').phase).toBe('pnpm: 217 пакетов, готово')
  expect(analyze('added 78 packages in 6s').phase).toBe('npm: added 78')
  expect(analyze('x\n[killed]\n').killed).toBe(true)
  expect(analyze('Permission for this action was denied by the Claude Code auto mode classifier').phase).toBe('не запустилась: отказ классификатора')
})

test('ложные срабатывания: CSS и diff не прогресс', () => {
  expect(analyze('  width: 100%;').pct).toBeUndefined()
  expect(analyze('+ opacity 50%').pct).toBeUndefined()
})
