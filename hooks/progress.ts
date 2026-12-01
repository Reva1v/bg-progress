import type { Sample } from '../types'

/** Последний счётчик вида `[5623/6016]` или процент `42%` / `42.5%` в тексте. */
export function parseProgress(text: string): { n?: number; m?: number; pct?: number } {
  let n: number | undefined
  let m: number | undefined
  let at = -1
  for (const x of text.matchAll(/\[\s*(\d+)\s*\/\s*(\d+)\s*\]/g)) {
    const a = Number(x[1])
    const b = Number(x[2])
    if (b > 0 && a <= b) { n = a; m = b; at = x.index ?? 0 }
  }
  let pct: number | undefined
  let pctAt = -1
  for (const x of text.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d+)?)\s?%/g)) {
    const p = Number(x[1])
    if (p <= 100) { pct = p; pctAt = x.index ?? 0 }
  }
  if (n !== undefined && m !== undefined && at >= pctAt) return { n, m, pct: (n / m) * 100 }
  if (pct !== undefined) return { pct }
  if (n !== undefined && m !== undefined) return { n, m, pct: (n / m) * 100 }
  return {}
}

/** Файл, куда команда перенаправила stdout (`> file`, `>> file`, `&> file`), если он есть. */
export function logPathFromCommand(command: string): string | undefined {
  let last: string | undefined
  for (const x of command.matchAll(/(?:^|[^\d>&])(?:&?>>?)\s*("([^"]+)"|'([^']+)'|([^\s;&|<>()]+))/g)) {
    const p = x[2] ?? x[3] ?? x[4]
    if (p && p !== '/dev/null' && !/^&\d$/.test(p)) last = p
  }
  return last === undefined ? undefined : expandVars(last, command)
}

/**
 * Подставляет в путь переменные, заданные в той же команде (`S=/tmp/x; … > $S/a.log`).
 * Неизвестная переменная — путь не годится: вернётся undefined.
 */
export function expandVars(path: string, command: string): string | undefined {
  const vars = new Map<string, string>()
  for (const x of command.matchAll(/(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("([^"]*)"|'([^']*)'|([^\s;&|]*))/g)) {
    vars.set(x[1] as string, x[3] ?? x[4] ?? x[5] ?? '')
  }
  let unknown = false
  const out = path.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, a: string | undefined, b: string | undefined) => {
    const v = vars.get((a ?? b) as string)
    if (v === undefined) { unknown = true; return '' }
    return v
  })
  return unknown ? undefined : out
}

/** Код выхода, который harness дописывает в конец вывода фоновой команды. */
export function exitCodeOf(text: string): number | undefined {
  const all = [...text.matchAll(/\[exited with code (-?\d+)\]/g)]
  const lastMatch = all[all.length - 1]
  return lastMatch ? Number(lastMatch[1]) : undefined
}

const RATE_WINDOW_MS = 10 * 60_000

/** Скорость (единиц в минуту) по окну последних 10 минут и ETA в секундах. */
export function rateEta(samples: Sample[], m: number | undefined): { perMin?: number; etaS?: number } {
  const last = samples[samples.length - 1]
  const first = last && samples.find((s) => last.t - s.t <= RATE_WINDOW_MS)
  if (samples.length < 2 || !last || !first) return {}
  const dt = last.t - first.t
  const dn = last.n - first.n
  if (dt <= 0 || dn <= 0) return {}
  const perMin = (dn / dt) * 60_000
  const etaS = m !== undefined && m > last.n ? ((m - last.n) / perMin) * 60 : undefined
  return { perMin, etaS }
}

/** Добавляет точку, если счётчик изменился; хранит не больше 200 точек. */
export function pushSample(samples: Sample[], t: number, n: number): Sample[] {
  const prev = samples[samples.length - 1]
  if (prev && prev.n === n) return samples
  const next = prev && n < prev.n ? [] : [...samples]
  next.push({ t, n })
  return next.length > 200 ? next.slice(-200) : next
}

export function bar(pct: number, width = 20): string {
  const p = Math.max(0, Math.min(100, pct))
  const full = Math.round((p / 100) * width)
  return '█'.repeat(full) + '░'.repeat(width - full)
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s}с`
  const mnt = Math.floor(s / 60)
  if (mnt < 60) return `${mnt}м ${s % 60}с`
  return `${Math.floor(mnt / 60)}ч ${mnt % 60}м`
}

export function fmtRate(perMin: number): string {
  return perMin >= 10 ? `${Math.round(perMin)}/мин` : `${perMin.toFixed(1)}/мин`
}

export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Последние `max` непустых строк вывода без ANSI-кодов и возвратов каретки. */
export function lastLines(text: string, max = 40): string[] {
  const clean = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
  const out: string[] = []
  for (const raw of clean.split('\n')) {
    const line = (raw.split('\r').pop() ?? '').trimEnd()
    if (line.trim()) out.push(line)
  }
  return out.slice(-max)
}


/** Файл вывода в PowerShell: `> f`, `*> f`, `| Out-File f`, `| Tee-Object f`. */
export function logPathFromPwsh(command: string): string | undefined {
  const tee = [...command.matchAll(/\|\s*(?:Out-File|Tee-Object)(?:\s+-(?:FilePath|Path))?\s+("([^"]+)"|'([^']+)'|(\S+))/gi)].pop()
  if (tee) return tee[2] ?? tee[3] ?? tee[4]
  const r = [...command.matchAll(/(?:^|[^\d>])\*?>>?\s*("([^"]+)"|'([^']+)'|([^\s;|]+))/g)].pop()
  const p = r ? r[2] ?? r[3] ?? r[4] : undefined
  return p && !/^\$null$/i.test(p) && p !== '/dev/null' ? p : undefined
}

export type Category = 'test' | 'build' | 'git' | 'dev' | 'deploy' | 'net' | 'script'

export const CATEGORY: Record<Category | 'agent', { color: string; tag: string }> = {
  test: { color: '#e5c07b', tag: 'тесты' },
  build: { color: '#61afef', tag: 'сборка' },
  git: { color: '#f0883e', tag: 'git' },
  dev: { color: '#98c379', tag: 'сервер' },
  deploy: { color: '#ff79c6', tag: 'деплой' },
  net: { color: '#abb2bf', tag: 'сеть' },
  script: { color: 'cyan', tag: 'команда' },
  agent: { color: 'magenta', tag: 'агент' },
}

/** Тип команды по её тексту: от него цвет карточки и подпись. */
export function categoryOf(command: string): Category {
  const c = command.toLowerCase()
  if (/deploy\.sh|\bdeploy\b|railway up|wrangler (deploy|publish)|vercel --prod/.test(c)) return 'deploy'
  if (/cargo (test|nextest)|\bvitest\b|npm (run )?test|pnpm (run )?test|playwright|pytest|\bjest\b|flutter test|dotnet test|go test|test:int|test:shell/.test(c)) return 'test'
  if (/npm run dev|pnpm (tauri )?dev|next dev|vite\b|tauri dev|serve\b|uvicorn|flask run/.test(c)) return 'dev'
  if (/cargo (build|clippy|check|run)|tauri build|npm run build|pnpm (run )?build|\btsc\b|gradlew? |flutter build|dotnet build|docker (build|compose)/.test(c)) return 'build'
  if (/\bgit (push|pull|fetch|clone|merge|rebase)\b|\bgh /.test(c)) return 'git'
  if (/\b(ssh|scp|rsync|curl|wget)\b/.test(c)) return 'net'
  return 'script'
}

/** Оставшееся время короче: от 10 минут без секунд. */
export function fmtEta(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 600) return fmtDuration(s)
  const mnt = Math.round(s / 60)
  return mnt < 60 ? `${mnt}м` : `${Math.floor(mnt / 60)}ч ${mnt % 60}м`
}

/**
 * Ключ «та же команда» для памяти длительностей: без `cd … &&`, переменных окружения,
 * перенаправлений и временных путей; первые 4 слова в каталоге проекта.
 */
export function runKeyOf(command: string, cwd: string): string {
  let c = command.trim()
  c = c.replace(/^(cd\s+("[^"]+"|'[^']+'|\S+)\s*(&&|;)\s*)+/, '')
  c = c.replace(/^((export\s+)?[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\S*)\s+)+/, '')
  c = c.split(/\s(?:\d?>>?|&>|\*>|\|)\s?/)[0] ?? c
  // Аргументы и числа значимы: `prewarm.ts 21` и `prewarm.ts --top 50` — разные запуски.
  const words = c.split(/\s+/).filter((w) => w && !/[\\/]Temp[\\/]|scratchpad/i.test(w)).slice(0, 6)
  return `${cwd.toLowerCase()}::${words.join(' ')}`
}

/** Медиана последних длительностей (секунды) или undefined. */
export function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

/** Сколько длительностей прошлых запусков помним на команду. */
export const DURATIONS_KEEP = 5

/** Тишина дольше этого считается зависанием. */
export const STALL_MS = 5 * 60_000

/** Добавляет длительность (секунды) в конец списка; хранит последние `DURATIONS_KEEP`, мусор отбрасывает. */
export function pushDuration(list: number[] | undefined, sec: number, keep = DURATIONS_KEEP): number[] {
  const base = (list ?? []).filter((x) => Number.isFinite(x) && x >= 0)
  if (!Number.isFinite(sec) || sec < 0) return base.slice(-keep)
  return [...base, sec].slice(-keep)
}

/**
 * Оценка прогресса по типичной длительности: доля прошедшего времени, но не выше 99%
 * (до конца не дотягиваем, пока команда не завершилась). `over` — уже дольше обычного.
 */
export function estimatePct(elapsedS: number, typicalS: number | undefined): { pct: number; over: boolean } | undefined {
  if (typicalS === undefined || !Number.isFinite(typicalS) || typicalS <= 0 || !Number.isFinite(elapsedS)) return undefined
  const e = Math.max(0, elapsedS)
  return { pct: Math.min(99, (e / typicalS) * 100), over: e > typicalS }
}

/** Целых минут тишины, если она длится не меньше порога; иначе undefined. */
export function stalledMinutes(now: number, lastChangeAt: number | undefined, thresholdMs = STALL_MS): number | undefined {
  if (lastChangeAt === undefined) return undefined
  const quiet = now - lastChangeAt
  return quiet >= thresholdMs ? Math.floor(quiet / 60_000) : undefined
}

/** Подпись вывода для обнаружения движения: длина текста и его последняя строка. */
export function outputSig(text: string): string {
  const lines = text.trimEnd().split('\n')
  return `${text.length}:${(lines[lines.length - 1] ?? '').slice(-200)}`
}

/** Обновляет «когда вывод менялся в последний раз»: подпись изменилась — отсчёт заново. */
export function trackChange(
  prev: { lastSig?: string; lastChangeAt?: number },
  sig: string,
  now: number,
  startedAt: number,
): { lastSig: string; lastChangeAt: number } {
  // Первый взгляд: тишина считается с запуска задачи.
  if (prev.lastSig === undefined) return { lastSig: sig, lastChangeAt: prev.lastChangeAt ?? startedAt }
  return sig === prev.lastSig ? { lastSig: sig, lastChangeAt: prev.lastChangeAt ?? startedAt } : { lastSig: sig, lastChangeAt: now }
}

/** Последний сегмент пути: `C:\a\proj\`, `/a/proj`, `"a b/proj/"` → `proj`. */
export function lastSegment(path: string): string {
  const parts = path.trim().replace(/^["']|["']$/g, '').split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

/** Проект команды: каталог из ведущего `cd X &&` (или `;`), иначе рабочий каталог сессии; его последний сегмент. */
export function projectOf(command: string, cwd: string): string {
  const m = command.trim().match(/^cd\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s&;]+)\s*(?:&&|;)/)
  const target = m?.[1] ? lastSegment(m[1]) : ''
  if (target && target !== '.' && target !== '..' && target !== '~' && target !== '-' && !/^[A-Za-z]:$/.test(target)) return target
  return lastSegment(cwd) || cwd
}

/** Группы по проекту в порядке появления; заголовки нужны, только когда проектов больше одного. */
export function groupByProject<T extends { project?: string }>(items: T[]): { project: string; items: T[]; showHeader: boolean }[] {
  const groups: { project: string; items: T[]; showHeader: boolean }[] = []
  for (const it of items) {
    const p = it.project ?? ''
    const g = groups.find((x) => x.project === p)
    if (g) g.items.push(it)
    else groups.push({ project: p, items: [it], showHeader: false })
  }
  if (groups.length > 1) for (const g of groups) g.showHeader = true
  return groups
}

/** Склонение по числу: plural(3, ['задача', 'задачи', 'задач']). */
export function plural(n: number, forms: [string, string, string]): string {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return forms[2]
  if (b === 1) return forms[0]
  if (b >= 2 && b <= 4) return forms[1]
  return forms[2]
}

/** Сводка по живым задачам: средний процент тех, у кого он есть, и самый долгий ETA. */
export function summarizeJobs(items: { pct?: number; etaS?: number }[]): { count: number; pct?: number; etaS?: number } {
  const pcts = items.map((x) => x.pct).filter((x): x is number => x !== undefined && Number.isFinite(x))
  const etas = items.map((x) => x.etaS).filter((x): x is number => x !== undefined && Number.isFinite(x))
  return {
    count: items.length,
    pct: pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : undefined,
    etaS: etas.length ? Math.max(...etas) : undefined,
  }
}

/** Строка сводки для полосы над промптом: «▶ 3 задачи · 62% · ~5м». */
export function summaryLine(s: { count: number; pct?: number; etaS?: number }): string {
  const parts = [`${s.count} ${plural(s.count, ['задача', 'задачи', 'задач'])}`, s.pct !== undefined ? `${Math.round(s.pct)}%` : '', s.etaS !== undefined ? `~${fmtEta(s.etaS)}` : '']
  return `▶ ${parts.filter(Boolean).join(' · ')}`
}

/** Подпись свёрнутого блока завершённых: «✓ 4 готово · ✗ 1 упала». Пустой список — пустая строка. */
export function doneSummary(items: { exitCode?: number }[]): { ok: string; fail: string } {
  const bad = items.filter((j) => j.exitCode !== undefined && j.exitCode !== 0).length
  const good = items.length - bad
  return {
    ok: good ? `✓ ${good} готово` : '',
    fail: bad ? `✗ ${bad} ${plural(bad, ['упала', 'упали', 'упало'])}` : '',
  }
}

/** Текст лога для панели: без ANSI и возвратов каретки, у хвоста без обрезанной первой строки; не больше `maxLines` строк. */
export function logLines(text: string, truncatedHead: boolean, maxLines = 2000): string[] {
  const clean = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
  const raw = clean.split('\n')
  if (truncatedHead) raw.shift()
  const out = raw.map((l) => (l.split('\r').pop() ?? '').trimEnd())
  while (out.length && !out[out.length - 1]) out.pop()
  return out.slice(-maxLines)
}

/** Первый вариант подписи, влезающий в `room` символов; ни один не влез — пустая строка. */
export function fitFirst(candidates: string[], room: number): string {
  return candidates.find((c) => c.length <= room) ?? ''
}

/**
 * Подпись модели агента: тип вида `opus-5.5-medium` уже несёт модель и effort; иначе
 * переопределения из вызова (`opus` + `high` → `opus-high`); обычный тип без них — undefined.
 */
export function agentModelOf(type: string, model?: string, effort?: string): string | undefined {
  if (/^[a-z]+-\d+(\.\d+)?-(low|medium|high|xhigh|max)$/i.test(type) && !model && !effort) return type
  const parts = [model, effort].filter((x): x is string => typeof x === 'string' && x.length > 0)
  if (parts.length) return parts.join('-')
  return undefined
}
