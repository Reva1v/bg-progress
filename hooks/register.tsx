import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Job, LogTarget } from '../types'
import {
  bar, CATEGORY, categoryOf, clip, doneSummary, estimatePct, exitCodeOf, fitFirst, fmtDuration, fmtEta, fmtRate, groupByProject, lastLines, lastSegment,
  logLines, logPathFromCommand, logPathFromPwsh, median, outputSig, projectOf, pushDuration, pushSample, rateEta, runKeyOf, stalledMinutes,
  agentModelOf, summarizeJobs, summaryLine, trackChange,
} from './progress'
import { analyze } from './analyze'

const jobs = atom({ plugin: 'bg-progress', key: 'jobs' } as const, [] as Job[])
const isHidden = atom({ plugin: 'bg-progress', key: 'isHidden' } as const, false)
const history = atom({ plugin: 'bg-progress', key: 'history' } as const, [] as Job[])
const openId = atom({ plugin: 'bg-progress', key: 'open' } as const, null as string | null)
/** Чей полный лог открыт во второй панели. */
const logJob = atom({ plugin: 'bg-progress', key: 'logJob' } as const, null as LogTarget | null)
/** Развёрнут ли список завершённых (по умолчанию свёрнут в одну строку). */
const doneOpen = atom({ plugin: 'bg-progress', key: 'doneOpen' } as const, false)

const PANE = 'bg-progress'
const LOG_PANE = 'bg-log'
/** Цвет «завис»: рамка и значок, когда вывод не менялся дольше порога. */
const AMBER = '#d19a66'
const LOG_BYTES = 256 * 1024
const LOG_LINES = 1500
const PANE_TITLE = 'Фоновые задачи'
const HISTORY_MAX = 20
const SPINNER = ['◐', '◓', '◑', '◒']

const POLL_MS = 2000
const TAIL_BYTES = 64 * 1024
const KEEP_DONE_MS = 15_000


let ticking = false
/** Каталог `tasks` этой сессии: найден один раз — дальше файл вывода проверяется только в нём. */
let tasksDir: string | undefined
/** Когда последний раз шёл полный поиск файла вывода задачи (раз в 20 с, не на каждом опросе). */
const searchedAt = new Map<string, number>()
/** Размер файла на прошлом опросе: не изменился — хвост не перечитывается и не разбирается. */
const sizeSeen = new Map<string, number>()
/** Список наблюдения перечитывается раз в 10 с. */
let watchReadAt = 0
const SEARCH_EVERY_MS = 20_000
const WATCH_EVERY_MS = 10_000
/** Модель и effort агента из вызова Agent: описание задачи → «opus-5.5-medium». */
const agentModels = new Map<string, string>()
/** Последние действия субагентов: id агента → строки «Инструмент: что». */
const agentActs = new Map<string, string[]>()
/** Когда агент в последний раз что-то делал: id → время; от него считается «завис». */
const agentActAt = new Map<string, number>()
/** Живые задачи на последнем опросе: журнал перерисовывается вместе с опросом, только пока задача идёт. */
let liveIds = new Set<string>()

function actOf(tool: string, input: Record<string, unknown>): string {
  const pick = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill']
    .map((k) => input[k]).find((v) => typeof v === 'string' && v.trim()) as string | undefined
  const short = tool.startsWith('mcp__') ? tool.split('__').slice(1).join(':') : tool
  return pick ? `${short}: ${pick.replace(/\s+/g, ' ').trim()}` : short
}

async function tail($: EngineInterface, path: string): Promise<string> {
  try {
    const { size } = await $.fs.stat(path)
    const offset = Math.max(0, size - TAIL_BYTES)
    return await $.fs.read(path, { offset, length: size - offset }) as string
  } catch {
    return ''
  }
}

/** Хвост файла до `LOG_BYTES`: текст и признак, что начало отрезано. */
async function readTail($: EngineInterface, path: string): Promise<{ text: string; cut: boolean; size: number }> {
  try {
    const { size } = await $.fs.stat(path)
    const offset = Math.max(0, size - LOG_BYTES)
    const text = await $.fs.read(path, { offset, length: size - offset }) as string
    return { text, cut: offset > 0, size }
  } catch {
    return { text: '', cut: false, size: 0 }
  }
}

/** Файл вывода фоновой команды: `<TEMP>/claude/<проект>/<сессия>/tasks/<id>.output`. */
async function findOutput($: EngineInterface, id: string, now: number): Promise<string | undefined> {
  if (tasksDir) {
    const p = `${tasksDir}/${id}.output`
    if (await $.fs.exists(p)) return p
  }
  // Полный обход сотен каталогов сессий — не чаще раза в 20 с на задачу.
  if (now - (searchedAt.get(id) ?? 0) < SEARCH_EVERY_MS) return undefined
  searchedAt.set(id, now)
  const tmp = (await $.env.get('TEMP')) ?? (await $.env.get('TMPDIR')) ?? '/tmp'
  const root = `${tmp.replace(/[\\/]+$/, '')}/claude`
  try {
    for (const proj of await $.fs.list(root)) {
      if (proj.kind !== 'dir') continue
      for (const sess of await $.fs.list(`${root}/${proj.name}`)) {
        if (sess.kind !== 'dir') continue
        const dir = `${root}/${proj.name}/${sess.name}/tasks`
        const p = `${dir}/${id}.output`
        if (await $.fs.exists(p)) { tasksDir = dir; searchedAt.delete(id); return p }
      }
    }
  } catch { /* нет каталога — вывода не найти */ }
  return undefined
}

/** Список логов под наблюдением: `~/.claude/bg-progress-watch.json`, `[{ path, label }]`. */
async function watchFile($: EngineInterface): Promise<string> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  return `${home.replace(/[\\/]+$/, '')}/.claude/bg-progress-watch.json`
}

async function readWatch($: EngineInterface): Promise<{ path: string; label?: string }[]> {
  try {
    const raw = JSON.parse((await $.fs.read(await watchFile($))) as string) as unknown
    return Array.isArray(raw) ? raw.filter((x): x is { path: string; label?: string } => !!x && typeof x.path === 'string') : []
  } catch {
    return []
  }
}

async function addWatch($: EngineInterface, path: string, label?: string): Promise<void> {
  const list = (await readWatch($)).filter((w) => w.path !== path)
  list.push({ path, label })
  await $.fs.write(await watchFile($), JSON.stringify(list, null, 2))
}

/** Новые задачи из списка наблюдения: ещё не идут и не завершались. */
async function sizeOf($: EngineInterface, path: string): Promise<number> {
  try { return (await $.fs.stat(path)).size } catch { return -1 }
}

async function watchedJobs($: EngineInterface, known: Set<string>, now: number): Promise<Job[]> {
  const out: Job[] = []
  if (now - watchReadAt < WATCH_EVERY_MS) return out
  watchReadAt = now
  for (const w of await readWatch($)) {
    const id = `w:${w.path}`
    if (known.has(id)) continue
    out.push({ id, kind: 'shell', label: w.label || w.path.split(/[\\/]/).pop() || w.path, startedAt: now, logPath: w.path, samples: [] })
  }
  return out
}

/** Добавляет длительность успешного запуска в память `durations` (последние 5 на команду). */
async function recordDuration($: EngineInterface, runKey: string, sec: number): Promise<void> {
  try {
    const all = ((await $.store.get('durations')) ?? {}) as Record<string, number[]>
    await $.store.set('durations', { ...all, [runKey]: pushDuration(all[runKey], sec) })
  } catch { /* память длительностей — приятное дополнение, не критично */ }
}

/** Карточка новой фоновой команды: ключ запуска, типичная длительность из прошлых запусков, проект. */
async function newShellJob(
  $: EngineInterface,
  e: { command: string; description?: string },
  id: string,
  logPath: string | undefined,
): Promise<Job> {
  const now = await $.clock.now()
  const cwd = await $.session.cwd()
  const runKey = runKeyOf(e.command, cwd)
  let typicalS: number | undefined
  try {
    const all = (await $.store.get('durations')) as Record<string, number[]> | undefined
    typicalS = median(all?.[runKey] ?? [])
  } catch { /* без памяти — без оценки */ }
  return {
    id,
    kind: 'shell',
    label: e.description || clip(e.command, 60),
    startedAt: now,
    logPath,
    category: categoryOf(e.command),
    samples: [],
    runKey,
    typicalS,
    project: projectOf(e.command, cwd),
  }
}

/** ■ Остановить: TaskStop по id фоновой команды или агента, итог — тостом. */
async function stopJob($: EngineInterface, j: Job): Promise<void> {
  try {
    const r = await $.tool.call({ tool: 'TaskStop', task_id: j.id })
    if (r.deny) $.ui.toast(`Не остановлено: ${clip(r.deny, 90)}`)
    else if (r.isError) $.ui.toast(`Не остановлено: ${clip(r.text ?? 'ошибка', 90)}`)
    else $.ui.toast(`Остановлено: ${clip(j.label, 50)}`)
  } catch (err) {
    $.ui.toast(`Не удалось остановить: ${clip(String(err), 90)}`)
  }
}

/** «Весь лог»: запоминает задачу и открывает вторую панель, прокрутив журнал к концу. */
async function openLog($: EngineInterface, j: Job): Promise<void> {
  const target: LogTarget = { id: j.id, label: j.label, kind: j.kind, path: j.logPath ?? j.outPath, alt: j.logPath ? j.outPath : undefined }
  await update($, logJob, () => target)
  try {
    const r = await $.ui.open({ id: LOG_PANE, title: clip(j.label, 40), backgroundColor: 'transparent' })
    if (!r.isPlaced) { $.ui.toast('Панель журнала ждёт места: расширьте окно'); return }
    $.clock.after(400, () => { void $.ui.scroll({ in: LOG_PANE, to: 'end' }).catch(() => undefined) })
  } catch (err) {
    $.ui.toast(`Журнал не открылся: ${clip(String(err), 90)}`)
  }
}

async function poll($: EngineInterface) {
  if (ticking) return
  ticking = true
  try {
    const now = await $.clock.now()
    const current = await read($, jobs)
    const known = new Set([...current, ...(await read($, history))].map((j) => j.id))
    const list = [...current, ...(await watchedJobs($, known, now))]
    const next: Job[] = []
    for (const j of list) {
      if (j.doneAt !== undefined) {
        if (now - j.doneAt < KEEP_DONE_MS) next.push(j)
        continue
      }
      if (j.kind === 'agent') {
        const acts = agentActs.get(j.id)
        const active = { ...j, lastChangeAt: agentActAt.get(j.id) ?? j.lastChangeAt ?? j.startedAt }
        next.push(acts?.length ? { ...active, lines: acts.slice(-40), status: acts[acts.length - 1] } : active)
        continue
      }
      const job: Job = { ...j }
      const isWatched = job.id.startsWith('w:')
      if (!job.outPath && !isWatched) job.outPath = await findOutput($, job.id, now)
      // Файлы не выросли с прошлого опроса — разбор прежний, читать нечего.
      const outSize = job.outPath ? await sizeOf($, job.outPath) : -1
      const logSize = job.logPath ? await sizeOf($, job.logPath) : -1
      const sizeKey = `${job.id}|`
      const unchanged = job.lastSig !== undefined && sizeSeen.get(`${sizeKey}o`) === outSize && sizeSeen.get(`${sizeKey}l`) === logSize
      sizeSeen.set(`${sizeKey}o`, outSize)
      sizeSeen.set(`${sizeKey}l`, logSize)
      if (unchanged) { next.push(job); continue }
      const out = job.outPath ? await tail($, job.outPath) : ''
      const log = job.logPath ? await tail($, job.logPath) : ''
      const src = log.trim() ? log : out
      const a = analyze(src)
      if (a.pct !== undefined) {
        job.pct = a.pct
        job.n = a.n
        job.m = a.m
        job.samples = pushSample(job.samples, now, a.n ?? a.pct)
      }
      // Движение вывода: подпись текста изменилась — отсчёт «нет вывода» заново.
      Object.assign(job, trackChange(job, outputSig(src), now, job.startedAt))
      job.phase = a.phase
      job.status = a.status
      job.url = a.url
      job.errors = a.errors
      const shown = lastLines(src)
      if (shown.length) job.lines = shown
      const code = exitCodeOf(out) ?? (isWatched ? exitCodeOf(log) : undefined)
      if (code !== undefined) { job.exitCode = code; job.doneAt = now }
      else if (a.killed) { job.exitCode = -9; job.doneAt = now }
      // Лог без отметки выхода: готов, когда скрипт напечатал итоговую сводку.
      else if (isWatched && /^=== (Сводка|Итог|Summary)/m.test(log)) job.doneAt = now
      // Законченный лог уходит из списка наблюдения, чтобы не вернуться после чистки истории.
      if (isWatched && job.doneAt !== undefined && job.logPath) {
        const rest = (await readWatch($)).filter((w) => w.path !== job.logPath)
        try { await $.fs.write(await watchFile($), JSON.stringify(rest, null, 2)) } catch { /* не критично */ }
      }
      next.push(job)
    }
    // Агенты: запущенные — строкой без полосы; закончившиеся уходят через 15 с.
    try {
      const agents = await $.agent.list()
      const live = new Set<string>()
      const cwd = agents.length ? await $.session.cwd() : ''
      for (const a of agents) {
        if (a.status !== 'running' && a.status !== 'pending' && a.status !== 'waiting') continue
        live.add(a.id)
        if (!next.some((j) => j.id === a.id)) {
          next.push({ id: a.id, kind: 'agent', label: a.name ?? a.description ?? a.type, model: agentModels.get(a.description) ?? agentModelOf(a.type), startedAt: now, samples: [], project: lastSegment(cwd) || cwd })
        }
      }
      for (const j of next) if (j.kind === 'agent' && j.doneAt === undefined && !live.has(j.id)) j.doneAt = now
    } catch { /* список агентов недоступен — показываем только команды */ }
    const finished = next.filter((j) => j.doneAt !== undefined && list.find((o) => o.id === j.id)?.doneAt === undefined)
    // Успешные запуски копят длительности: по ним в следующий раз видно «обычно ~X».
    for (const j of finished) {
      if (j.kind === 'shell' && j.runKey && j.exitCode === 0 && j.doneAt !== undefined) await recordDuration($, j.runKey, (j.doneAt - j.startedAt) / 1000)
    }
    liveIds = new Set(next.filter((j) => j.doneAt === undefined).map((j) => j.id))
    if (finished.length) await update($, history, (h) => [...finished, ...h.filter((x) => !finished.some((f) => f.id === x.id))].slice(0, HISTORY_MAX))
    await update($, jobs, () => next)
  } finally {
    ticking = false
  }
}


export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    $.clock.every(POLL_MS, () => poll($))
    await $.command.register({ name: 'bg-progress', description: 'Показать или скрыть полосы прогресса фоновых задач' })
    await $.command.register({ name: 'bg-pane', description: 'Открыть панель фоновых задач справа' })
    await $.command.register({ name: 'bg-watch', description: 'Следить за любым логом в панели: /bg-watch <путь> [название]' })
    void $.ui.open({ id: PANE, title: PANE_TITLE, backgroundColor: 'transparent' }).then((r) => {
      $.ui.toast(r.isPlaced ? 'bg-progress: панель открыта' : `bg-progress: панель ждёт: ${'reason' in r ? String(r.reason) : '?'}`)
    }, (err: unknown) => $.ui.toast(`bg-progress: панель не открылась: ${String(err)}`))
    return next(e)
  })

  on('command.run', { command: 'bg-watch' }, async ($, e) => {
    const m = e.args.trim().match(/^(?:"([^"]+)"|(\S+))\s*(.*)$/)
    const path = m?.[1] ?? m?.[2]
    if (!path) return { text: 'Использование: /bg-watch <путь к логу> [название]' }
    if (!(await $.fs.exists(path))) return { text: `Файла нет: ${path}` }
    await addWatch($, path, m?.[3]?.trim() || undefined)
    void $.ui.open({ id: PANE, title: PANE_TITLE, backgroundColor: 'transparent' })
    return { text: `Слежу за ${path}` }
  })

  on('command.run', { command: 'bg-pane' }, async ($) => {
    const r = await $.ui.open({ id: PANE, title: PANE_TITLE, backgroundColor: 'transparent' })
    return { text: r.isPlaced ? 'Панель фоновых задач открыта' : `Панель не открылась: ${'reason' in r ? String(r.reason) : 'причина неизвестна'}` }
  })

  on('command.run', { command: 'bg-progress' }, async ($) => {
    const hidden = await update($, isHidden, (v) => !v)
    return { text: hidden ? 'Полосы прогресса скрыты' : 'Полосы прогресса показаны' }
  })

  on('tool.call', async ($, e, next) => {
    // Запуск агента: модель и effort из вызова — по описанию, пока агент не появился в списке.
    if (e.tool === 'Agent' && !e.agentId) {
      const input = ('input' in e && e.input && typeof e.input === 'object' ? e.input : e) as Record<string, unknown>
      const desc = typeof input.description === 'string' ? input.description : ''
      const label = agentModelOf(String(input.subagent_type ?? ''), input.model as string | undefined, input.effort as string | undefined)
      if (desc && label) agentModels.set(desc, label)
    }
    if (e.agentId) {
      const input = ('input' in e && e.input && typeof e.input === 'object' ? e.input : e) as Record<string, unknown>
      const list = agentActs.get(e.agentId) ?? []
      list.push(actOf(e.tool, input))
      agentActs.set(e.agentId, list.slice(-200))
      agentActAt.set(e.agentId, await $.clock.now())
    }
    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const r = await next(e)
    const id = r.result && !r.isError ? (r.result as { backgroundTaskId?: string }).backgroundTaskId : undefined
    if (id) {
      const job = await newShellJob($, e, id, logPathFromCommand(e.command))
      await update($, jobs, (list) => [...list.filter((j) => j.id !== id), job])
      void $.ui.open({ id: PANE, title: PANE_TITLE, backgroundColor: 'transparent' })
    }
    return r
  })

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const r = await next(e)
    const id = r.result && !r.isError ? (r.result as { backgroundTaskId?: string }).backgroundTaskId : undefined
    if (id) {
      const job = await newShellJob($, e, id, logPathFromPwsh(e.command))
      await update($, jobs, (list) => [...list.filter((j) => j.id !== id), job])
      void $.ui.open({ id: PANE, title: PANE_TITLE, backgroundColor: 'transparent' })
    }
    return r
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, jobs)
    if (e.props.hasSurvey || list.length === 0 || (await read($, isHidden))) return next(e)
    const panes = await $.ui.panes()
    if (panes.some((p) => p.id === PANE && p.isShown && p.isPlaced)) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const live = list.filter((j) => j.doneAt === undefined)
    // Больше двух живых задач — одна сводная строка вместо строки на каждую.
    const summary = live.length > 2
      ? summaryLine(summarizeJobs(live.map((j) => ({ pct: j.pct, etaS: rateEta(j.samples, j.m ?? (j.n === undefined ? 100 : undefined)).etaS }))))
      : undefined
    return (
      <Box flexDirection="column">
        {summary !== undefined && (
          <Text key="summary" color={live.some((j) => stalledMinutes(now, j.lastChangeAt) !== undefined) ? AMBER : undefined}>{summary}</Text>
        )}
        {list.map((j) => {
          const label = clip(j.label, 42).padEnd(42)
          if (j.doneAt !== undefined) {
            const ok = j.exitCode === undefined || j.exitCode === 0
            return (
              <Text key={j.id} color={ok ? 'green' : 'red'}>
                {ok ? '✓' : '✗'} {label} {ok ? 'готово' : `код ${j.exitCode}`} за {fmtDuration((j.doneAt - j.startedAt) / 1000)}
              </Text>
            )
          }
          if (summary !== undefined) return null
          const stallMin = stalledMinutes(now, j.lastChangeAt)
          if (j.pct === undefined) {
            return (
              <Text key={j.id} dimColor={stallMin === undefined} color={stallMin === undefined ? undefined : AMBER}>
                {stallMin !== undefined ? '⏸' : j.kind === 'agent' ? '◆' : '▶'} {label} идёт {fmtDuration((now - j.startedAt) / 1000)}{stallMin !== undefined ? ` · нет вывода ${stallMin}м` : ''}
              </Text>
            )
          }
          const { perMin, etaS } = rateEta(j.samples, j.m ?? (j.n === undefined ? 100 : undefined))
          const count = j.n !== undefined && j.m !== undefined ? ` ${j.n}/${j.m}` : ''
          const tailText = [stallMin !== undefined ? `нет вывода ${stallMin}м` : '', perMin !== undefined ? fmtRate(perMin) : '', etaS !== undefined ? `~${fmtDuration(etaS)}` : '']
            .filter(Boolean).join(' · ')
          return (
            <Text key={j.id}>
              {stallMin !== undefined ? '⏸' : '▶'} {label} <Text color={stallMin !== undefined ? AMBER : CATEGORY[j.kind === 'agent' ? 'agent' : (j.category ?? 'script')].color}>{bar(j.pct)}</Text> {j.pct.toFixed(j.pct < 10 ? 1 : 0)}%{count}
              {tailText ? <Text dimColor> · {tailText}</Text> : null}
            </Text>
          )
        })}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, jobs)
    const opened = await read($, openId)
    const isDoneOpen = await read($, doneOpen)
    const toggle = (id: string) => update($, openId, (v) => (v === id ? null : id))
    const past = (await read($, history)).filter((h) => !list.some((j) => j.id === h.id))
    const now = await $.clock.now()
    const cols = Math.max(24, e.props.bodyColumns ?? 40)
    const inner = Math.max(10, cols - 8)
    const live = list.filter((j) => j.doneAt === undefined)
    const spin = SPINNER[Math.floor(now / POLL_MS) % SPINNER.length]
    const rows = e.viewport?.rows ?? 24
    const bodyRows = e.props.scroll?.bodyRows ?? rows
    const groups = groupByProject(live)
    const headerRows = groups.filter((g) => g.showHeader).length
    const detailRows = Math.max(5, Math.min(40, (e.props.scroll?.bodyRows ?? rows) - 12 - live.length * 6 - headerRows))
    const Lines = ({ lines, max, width }: { lines?: string[]; max: number; width: number }) => (
      <Box flexDirection="column" marginTop={1}>
        {!lines?.length && <Text dimColor>Вывода пока нет.</Text>}
        {(lines ?? []).slice(-max).map((l, i) => <Text key={`l${i}`} dimColor={i < Math.min(max, lines?.length ?? 0) - 1}>{clip(l, width)}</Text>)}
      </Box>
    )
    const logAvailable = (j: Job) => j.kind === 'agent' || !!(j.logPath ?? j.outPath)
    const shown = past.slice(0, 5)
    const ds = doneSummary(shown)

    const renderCard = (j: Job) => {
      const cat = CATEGORY[j.kind === 'agent' ? 'agent' : (j.category ?? 'script')]
      const elapsedS = (now - j.startedAt) / 1000
      const elapsed = fmtDuration(elapsedS)
      const stallMin = stalledMinutes(now, j.lastChangeAt)
      const stalled = stallMin !== undefined
      const stallText = stalled ? `нет вывода ${stallMin}м` : ''
      const accent = stalled ? AMBER : cat.color
      const isOpen = opened === j.id
      const arrow = isOpen ? '▾' : '▸'
      // Нет настоящего прогресса, но есть память о прошлых запусках — оценочная полоса.
      const est = j.pct === undefined && j.kind === 'shell' ? estimatePct(elapsedS, j.typicalS) : undefined
      const pctValue = j.pct ?? est?.pct
      const pctText = j.pct !== undefined ? `${j.pct.toFixed(j.pct < 10 ? 1 : 0)}%` : est ? `~${Math.round(est.pct)}%` : ''
      const right = `${pctText ? `${pctText} ` : ''}${arrow}`
      const title = clip(j.label, Math.max(4, inner - 4 - right.length)).padEnd(Math.max(4, inner - 4 - right.length))
      const head = (
        <Button key={`t-${j.id}`} plain onPress={() => toggle(j.id)}>
          <Text color={accent}>{stalled ? '⏸' : spin}</Text> <Text bold>{title}</Text> <Text bold color={accent} dimColor={!!est}>{pctText}</Text>{pctText ? ' ' : ''}<Text dimColor>{arrow}</Text>
        </Button>
      )
      const canStop = !j.id.startsWith('w:')
      const actions = isOpen && (canStop || logAvailable(j)) ? (
        <Box gap={2} marginTop={1}>
          {canStop && (
            <Button key={`s-${j.id}`} plain onPress={() => stopJob($, j)}><Text color="red">■ Остановить</Text></Button>
          )}
          {logAvailable(j) && (
            <Button key={`g-${j.id}`} plain onPress={() => openLog($, j)}><Text>Весь лог</Text></Button>
          )}
        </Box>
      ) : null
      if (pctValue === undefined) {
        const modelW = j.model ? j.model.length + 1 : 0
        const info = clip([`идёт ${elapsed}`, stallText, j.url ? `готов: ${j.url}` : '', (j.errors ?? 0) > 0 ? `ошибок ${j.errors}` : ''].filter(Boolean).join(' · '), inner - cat.tag.length - modelW - 3)
        return (
          <Box key={j.id} flexDirection="column" borderStyle="round" borderColor={accent} paddingX={1}>
            {head}
            <Text><Text color={accent}>{cat.tag}</Text>{j.model ? <Text color={accent} dimColor> {j.model}</Text> : null}<Text dimColor> · {info}</Text></Text>
            {(j.phase || j.status) && <Text color={j.url ? 'green' : undefined} dimColor={!j.url}>{clip(j.phase ?? j.status ?? '', inner)}</Text>}
            {actions}
            {isOpen && <Lines lines={j.lines} max={detailRows} width={inner} />}
          </Box>
        )
      }
      const { perMin, etaS } = est ? { perMin: undefined, etaS: undefined } : rateEta(j.samples, j.m ?? (j.n === undefined ? 100 : undefined))
      const filled = Math.round((Math.max(0, Math.min(100, pctValue)) / 100) * inner)
      const leftParts = [j.n !== undefined && j.m !== undefined ? `${j.n}/${j.m}` : '', (j.errors ?? 0) > 0 ? `ошибок ${j.errors}` : ''].filter(Boolean)
      const leftText = leftParts.length ? ` · ${leftParts.join(' · ')}` : ''
      const room = inner - cat.tag.length - leftText.length - 1
      const cands = est && j.typicalS !== undefined
        ? [
          [stallText, est.over ? 'дольше обычного' : `обычно ~${fmtEta(j.typicalS)}`, `идёт ${elapsed}`],
          [est.over ? 'дольше обычного' : `обычно ~${fmtEta(j.typicalS)}`, `идёт ${elapsed}`],
          [est.over ? 'дольше обычного' : '', `идёт ${elapsed}`],
          [stallText],
          [`идёт ${elapsed}`],
        ]
        : [
          [stallText, perMin !== undefined ? fmtRate(perMin) : '', etaS !== undefined ? `~${fmtEta(etaS)}` : `идёт ${elapsed}`],
          [perMin !== undefined ? fmtRate(perMin) : '', etaS !== undefined ? `~${fmtEta(etaS)}` : `идёт ${elapsed}`],
          [stallText, etaS !== undefined ? `~${fmtEta(etaS)}` : ''],
          [etaS !== undefined ? `~${fmtEta(etaS)}` : ''],
        ]
      const rightText = fitFirst(cands.map((c) => c.filter(Boolean).join(' · ')), room)
      return (
        <Box key={j.id} flexDirection="column" borderStyle="round" borderColor={accent} paddingX={1}>
          {head}
          <Text>
            <Text color={accent} dimColor={!!est}>{'━'.repeat(filled)}</Text>
            <Text dimColor>{'─'.repeat(inner - filled)}</Text>
          </Text>
          <Box justifyContent="space-between">
            <Text><Text color={accent}>{cat.tag}</Text><Text dimColor>{leftText}</Text></Text>
            <Text dimColor>{rightText}</Text>
          </Box>
          {j.phase && <Text dimColor>{clip(j.phase, inner)}</Text>}
          {actions}
          {isOpen && <Lines lines={j.lines} max={detailRows} width={inner} />}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" paddingX={1} height={bodyRows}>
        <Box justifyContent="space-between" marginBottom={1}>
          <Text bold>Фоновые задачи</Text>
          <Text dimColor>{live.length ? `${live.length} идёт` : 'всё тихо'}{past.length ? ` · ${past.length} готово` : ''}</Text>
        </Box>

        <Box flexDirection="column" flexGrow={1}>
        {live.length === 0 && (
          <Box borderStyle="round" borderDimColor paddingX={1} marginBottom={1}>
            <Text dimColor>Ничего не идёт. Новая фоновая команда появится здесь сама.</Text>
          </Box>
        )}

        {groups.map((g) => (
          <Box key={`g-${g.project}`} flexDirection="column">
            {g.showHeader && <Text dimColor>{clip(`── ${g.project || 'без проекта'} `, inner + 2).padEnd(inner + 2, '─')}</Text>}
            {g.items.map(renderCard)}
          </Box>
        ))}

        </Box>

        {past.length > 0 && (
          <Button key="done-toggle" plain onPress={() => update($, doneOpen, (v) => !v)}>
            <Text>
              {ds.ok ? <Text color="green">{ds.ok}</Text> : ''}{ds.ok && ds.fail ? <Text dimColor> · </Text> : ''}{ds.fail ? <Text color="red">{ds.fail}</Text> : ''} <Text dimColor>{isDoneOpen ? '▾' : '▸'}</Text>
            </Text>
          </Button>
        )}
        {isDoneOpen && shown.map((j) => {
          const ok = j.exitCode === undefined || j.exitCode === 0
          const took = j.doneAt !== undefined ? fmtDuration((j.doneAt - j.startedAt) / 1000) : ''
          return (
            <Box key={j.id} flexDirection="column">
              <Box justifyContent="space-between">
                <Button key={`h-${j.id}`} plain dimColor={opened !== j.id} onPress={() => toggle(j.id)}><Text color={ok ? 'green' : 'red'}>{ok ? '✓' : '✗'}</Text> {clip(j.label, inner - 12)}</Button>
                <Text dimColor>{ok ? took : j.exitCode === -9 ? 'остановлена' : `код ${j.exitCode}`}</Text>
              </Box>
              {opened === j.id && logAvailable(j) && (
                <Button key={`hg-${j.id}`} plain onPress={() => openLog($, j)}><Text>Весь лог</Text></Button>
              )}
              {opened === j.id && <Lines lines={j.lines} max={detailRows} width={inner} />}
            </Box>
          )
        })}
      </Box>
    )
  })

  // Вторая панель: весь лог выбранной задачи; тело длиннее окна прокручивает сам движок.
  on('ui.render', { component: 'Pane', requestId: LOG_PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const target = await read($, logJob)
    if (!target) return <Box paddingX={1}><Text dimColor>Выберите задачу и нажмите «Весь лог».</Text></Box>
    // Перерисовка вместе с опросом — только пока задача идёт, чтобы не гонять длинное дерево зря.
    if (liveIds.has(target.id)) await read($, jobs)
    const width = Math.max(20, (e.props.bodyColumns ?? 60) - 2)
    let lines: string[] = []
    let note = ''
    if (target.kind === 'agent') {
      const known = agentActs.get(target.id)
        ?? [...(await read($, jobs)), ...(await read($, history))].find((j) => j.id === target.id)?.lines
        ?? []
      lines = [...known]
      note = `действий: ${lines.length}`
    } else {
      let r = target.path ? await readTail($, target.path) : { text: '', cut: false, size: 0 }
      if (!r.text.trim() && target.alt) r = await readTail($, target.alt)
      lines = logLines(r.text, r.cut, LOG_LINES)
      note = r.cut ? `хвост ${Math.round(LOG_BYTES / 1024)} КБ из ${Math.round(r.size / 1024)} КБ · ${lines.length} строк` : `${lines.length} строк`
    }
    return (
      <Box flexDirection="column" paddingX={1}>
        <Box gap={2}>
          <Button key="log-top" plain onPress={() => $.ui.scroll({ in: LOG_PANE, to: 'start' })}><Text>▲ В начало</Text></Button>
          <Button key="log-end" plain onPress={() => $.ui.scroll({ in: LOG_PANE, to: 'end' })}><Text>▼ В конец</Text></Button>
          <Button key="log-close" plain onPress={() => $.ui.close({ id: LOG_PANE })}><Text>✕ Закрыть</Text></Button>
        </Box>
        <Text dimColor>{clip(`${target.label} · ${liveIds.has(target.id) ? 'идёт' : 'завершена'} · ${note}`, width)}</Text>
        {lines.length === 0 && <Text dimColor>Вывода пока нет.</Text>}
        {lines.map((l, i) => <Text key={`L${i}`}>{clip(l, width)}</Text>)}
      </Box>
    )
  })
}
