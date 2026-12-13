import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const sdk = import.meta.resolve('@anthropic-ai/claude-agent-sdk')
const policy = join(import.meta.dirname, '..', 'quota.mjs')
const quota = existsSync(policy) ? await import(policy) : undefined
export const cli = join(process.env.HOME, '.local', 'bin', 'claude')
export const env = { HOME: process.env.HOME, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }
const run = (file, args, cwd = import.meta.dirname) =>
  execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 })
// Model and effort defaults live beside this script, never in user configuration.
export const prefs = join(import.meta.dirname, 'model.json')
const modelId = /^claude-[\w.-]+$/
// An alias is pinned only while the SDK still describes it as exactly this
// release, so an SDK upgrade can never silently repoint a saved model.
const pins = {
  fable: ['Fable 5.2', 'claude-fable-5-2'], opus: ['Opus 5.5', 'claude-opus-5-5'],
  sonnet: ['Sonnet 5.5', 'claude-sonnet-5-5'], haiku: ['Haiku 5.5', 'claude-haiku-5-5']
}

// supportedModels() rows -> selectable versioned ids. "default" and unknown
// aliases are skipped; literal claude-... values are kept, with or without efforts.
export function choices(rows) {
  const list = []
  for (const { value, displayName, supportedEffortLevels } of Array.isArray(rows) ? rows.filter(Boolean) : []) {
    const pin = Object.hasOwn(pins, value) && pins[value][0] === displayName ? pins[value][1] : null
    const id = pin ?? value
    if (typeof id !== 'string' || !modelId.test(id) || list.some(m => m.id === id)) continue
    const efforts = Array.isArray(supportedEffortLevels) ? supportedEffortLevels.filter(e => /^[a-z]+$/.test(e) && e !== 'none') : []
    list.push({ id, name: typeof displayName === 'string' ? displayName : id, ...(pin && { alias: value }), efforts })
  }
  return list
}

export function load(file = prefs) {
  try {
    const { model, effort, models } = JSON.parse(readFileSync(file, 'utf8'))
    return { model, effort, models: Array.isArray(models) ? models : [] }
  } catch { return { models: [] } }
}

// Ask the SDK which models and efforts exist. The prompt never yields, so no request is sent.
export async function supported(query, cwd = import.meta.dirname) {
  const stream = query({
    prompt: (async function* () { await new Promise(() => {}) })(),
    options: {
      cwd, env, pathToClaudeCodeExecutable: cli, model: 'claude-opus-5-5',
      settingSources: [], tools: [], skills: [], persistSession: false, strictMcpConfig: true, maxTurns: 1
    }
  })
  let timer
  try {
    return choices(await Promise.race([
      stream.supportedModels(),
      new Promise((_, fail) => { timer = setTimeout(fail, 30000, Error('timeout')) })
    ]))
  } finally {
    clearTimeout(timer)
    stream.close()
  }
}

// Provider checks shared with claude-provider.mjs.
// Before each inference: a refusal reason, or undefined when the subscription may be used.
export function refusal(weekly, five) {
  if (Object.keys(process.env).some(k => /^(ANTHROPIC_|CLAUDE_CODE_(OAUTH|USE_|API_KEY))/.test(k))) return 'authentication override'
  const reason = quota?.check(weekly, five)
  if (reason) return reason
  try {
    const auth = JSON.parse(run(cli, ['auth', 'status', '--json']))
    if (auth.loggedIn && auth.authMethod === 'claude.ai' && auth.apiProvider === 'firstParty' && auth.subscriptionType && !auth.apiKeySource) return
  } catch { /* reported below */ }
  return 'Claude subscription required'
}

// The SDK init event must describe exactly the session that was requested.
export const expected = (event, model, cwd) =>
  event.apiKeySource === 'none' && event.model === model && event.cwd === cwd && !event.mcp_servers.length

// Records rate limit events; true when the request was rejected or would use overage.
export function limited(event) {
  if (event.type !== 'rate_limit_event') return false
  const info = event.rate_limit_info
  quota?.record(info)
  return Boolean(info.status === 'rejected' || info.isUsingOverage || info.overageInUse)
}
