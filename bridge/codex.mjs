#!/usr/bin/env node
// The stock npm installation remains the updater and fallback. Only the terminal
// and its embedded app server use the local build. No changes to CODEX_HOME.
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync, readFileSync, realpathSync} from 'node:fs'
import {constants} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {catalog, serve} from './claude-provider.mjs'
import {load, refusal, sdk} from './dispatch.mjs'

const argv = process.argv.slice(2)
const binary = resolve(import.meta.dirname, '../bin/codex')
const npm = resolve(dirname(process.execPath), '../lib/node_modules/@openai/codex')
const version = JSON.parse(readFileSync(join(npm, 'package.json'), 'utf8')).version
if (['update','remote-control','app-server','login','logout','doctor'].includes(argv[0]) ||
    argv.some(arg => arg === '--remote' || arg.startsWith('--remote=') || arg === '--cloud') ||
    process.env.CODEX_STOCK === '1') {
  process.execve(process.execPath, [process.execPath, join(npm,'bin/codex.js'), ...argv], process.env)
}
if (!existsSync(binary)) throw Error('Local Codex build missing. Use CODEX_STOCK=1 codex.')
if (version !== '0.177.4') console.error('Claude integration is pinned to Codex 0.177.4. Run CODEX_STOCK=1 codex for npm '+version+'.')
const {list,json} = catalog(load().models)
// Keep the SDK's built-in environment note consistent with the Codex launch.
const flags = argv.slice(0, argv.indexOf('--') < 0 ? argv.length : argv.indexOf('--'))
const cd = flags.findIndex(arg => arg === '-C' || arg === '--cd' || arg.startsWith('--cd='))
const cwd = cd < 0 ? process.cwd() : realpathSync(flags[cd].startsWith('--cd=') ? flags[cd].slice(5) : flags[cd+1])
const tools = resolve(import.meta.dirname, '../codex-path')
const token = randomBytes(32).toString('base64url')
let door
try {
  // No Claude auth lookup, process or network request until a Claude inference.
  async function* query(args) { yield* (await import(sdk)).query(args) }
  door = await serve({query, models:list, cwd, token, check:()=>refusal(1,8)})
  const env = {...process.env, CODEX_MANAGED_BY_NPM:'1',
    CODEX_LOCAL_CLAUDE_MODELS:JSON.stringify(json), CODEX_LOCAL_CLAUDE_PORT:String(door.port),
    CODEX_LOCAL_CLAUDE_TOKEN:token}
  if (existsSync(join(tools, 'rg'))) env.PATH = tools + ':' + env.PATH
  const child = spawn(binary, argv.includes('--no-daemon') ? argv : ['--no-daemon', ...argv], {stdio:'inherit',env})
  process.on('SIGINT',()=>{}) // Foreground process group receives terminal signals directly.
  for (const name of ['SIGHUP','SIGTERM']) process.on(name,()=>child.kill(name))
  process.exitCode = await new Promise((ok,fail)=>child.once('error',fail)
    .once('exit',(code,signal)=>ok(code ?? 128+(constants.signals[signal]??0))))
} finally {
  await door?.close()
}
