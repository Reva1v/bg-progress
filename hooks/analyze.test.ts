import { expect, test } from 'claude-code/testing'

import { analyze } from './analyze'
import { categoryOf, lastLines, logPathFromCommand, logPathFromPwsh, median, runKeyOf } from './progress'

test('cargo test: прогресс по строкам test … ok после running N tests', () => {
  const a = analyze('   Compiling foo v0.1.0\nrunning 4 tests\ntest a ... ok\ntest b ... FAILED\ntest c ... ignored\n')
  expect(a.n).toBe(3)
  expect(a.m).toBe(4)
  expect(a.phase).toBe('cargo test: 3/4')
  expect(a.errors).toBe(1)
})

test('фаза сборки cargo со счётчиком крейтов', () => {
  const a = analyze('   Compiling serde v1.0\n   Compiling tokio v1.38\n')
  expect(a.phase).toBe('сборка: tokio · крейтов 2')
  expect(a.pct).toBeUndefined()
})

test('git push: процент и (n/m)', () => {
  const a = analyze('Writing objects:  45% (9/20), 1.2 MiB')
  expect(a.pct).toBe(45)
  expect(a.n).toBe(9)
  expect(a.m).toBe(20)
})

test('несколько процентов в строке и Duration vitest не считаются прогрессом', () => {
  expect(analyze('Duration  1.22s (transform 48%, import 37%)').pct).toBeUndefined()
  expect(analyze('cpu 30% mem 20%').pct).toBeUndefined()
})

test('vitest: файлы пройденные и упавшие', () => {
  const a = analyze(' ✓ src/a.test.ts (12 tests) 20ms\n ❯ src/b.test.ts (3 tests | 1 failed) 5ms\n')
  expect(a.phase).toBe('vitest: файлов ✓1 ✗1')
})

test('dev-сервер: адрес и шаги деплоя', () => {
  expect(analyze('  - Local:        http://localhost:3000\n').url).toBe('http://localhost:3000')
  expect(analyze('ssh ok to http://localhost:3000 nothing').url).toBeUndefined()
  expect(analyze('==> Сборка\n==> Smoke-проверка\nok').phase).toBe('Smoke-проверка')
})

test('статус — последняя строка без отметки выхода', () => {
  expect(analyze('a\nb\n[exited with code 0]\n').status).toBe('b')
  expect(analyze('').status).toBeUndefined()
})

test('счётчик [N/M] позже cargo test побеждает', () => {
  const a = analyze('running 10 tests\ntest a ... ok\n[5/8] step')
  expect(a.n).toBe(5)
  expect(a.m).toBe(8)
})

test('lastLines: ANSI и \r', () => {
  expect(lastLines('\u001b[32mok\u001b[0m\nfoo\r50%\rbar\n\n')).toEqual(['ok', 'bar'])
})

test('PowerShell: куда ушёл вывод', () => {
  expect(logPathFromPwsh('npm test *> C:/tmp/t.log')).toBe('C:/tmp/t.log')
  expect(logPathFromPwsh('cargo build 2>&1 | Tee-Object -FilePath "D:/a b/b.log"')).toBe('D:/a b/b.log')
  expect(logPathFromPwsh('cargo build | Out-File out.txt')).toBe('out.txt')
  expect(logPathFromPwsh('cmd > $null')).toBeUndefined()
  expect(logPathFromPwsh('Get-Process')).toBeUndefined()
})

test('тип команды', () => {
  expect(categoryOf('cd x && cargo test --all')).toBe('test')
  expect(categoryOf('npx vitest run a.test.ts')).toBe('test')
  expect(categoryOf('cargo clippy -- -D warnings')).toBe('build')
  expect(categoryOf('git push -q origin main')).toBe('git')
  expect(categoryOf('npm run dev')).toBe('dev')
  expect(categoryOf('DEPLOY_SERVER=x bash scripts/deploy.sh > l.log')).toBe('deploy')
  expect(categoryOf('ssh -o BatchMode=yes router uptime')).toBe('net')
  expect(categoryOf('npx tsx tools/skip-prewarm/prewarm.ts 21')).toBe('script')
})

test('ключ команды для памяти длительностей', () => {
  expect(runKeyOf('cd /d/x && FOO=1 cargo test --workspace > /c/Temp/a.log 2>&1', 'D:/X')).toBe('d:/x::cargo test --workspace')
  expect(runKeyOf('npx vitest run', 'D:/X')).toBe('d:/x::npx vitest run')
  expect(runKeyOf('npx tsx a.ts 21 --dry-run | tail -5', 'D:/X')).toBe('d:/x::npx tsx a.ts 21 --dry-run')
  expect(runKeyOf('npx tsx p.ts --top 50 > x.log', 'D:/X')).not.toBe(runKeyOf('npx tsx p.ts 21 > x.log', 'D:/X'))
})

test('лог через переменную той же команды', () => {
  expect(logPathFromCommand('cd /d/p && S=/c/tmp/sp; npx tsx a.ts > $S/top.log 2>&1')).toBe('/c/tmp/sp/top.log')
  expect(logPathFromCommand('L="/c/a b"; cmd > "${L}/x.log"')).toBe('/c/a b/x.log')
  expect(logPathFromCommand('cmd > $UNKNOWN/x.log')).toBeUndefined()
  expect(logPathFromCommand('cmd > /c/plain.log')).toBe('/c/plain.log')
})

test('медиана', () => {
  expect(median([])).toBeUndefined()
  expect(median([5, 1, 3])).toBe(3)
  expect(median([4, 2, 8, 6])).toBe(5)
})
