export type Sample = { t: number; n: number }

export type Job = {
  id: string
  kind: 'shell' | 'agent'
  label: string
  startedAt: number
  outPath?: string
  logPath?: string
  n?: number
  m?: number
  pct?: number
  samples: Sample[]
  doneAt?: number
  exitCode?: number
  lines?: string[]
  phase?: string
  status?: string
  url?: string
  errors?: number
  lastSig?: string
  lastChangeAt?: number
  runKey?: string
  typicalS?: number
  project?: string
  model?: string
  category?: 'test' | 'build' | 'git' | 'dev' | 'deploy' | 'net' | 'script'
}

/** Задача, чей полный лог открыт во второй панели. */
export type LogTarget = { id: string; label: string; kind: 'shell' | 'agent'; path?: string; alt?: string }

declare module 'claude-code' {
  interface PluginState {
    'bg-progress': { jobs: Job[]; isHidden: boolean; history: Job[]; open: string | null; logJob: LogTarget | null; doneOpen: boolean }
  }
}
