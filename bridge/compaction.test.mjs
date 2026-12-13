// Exercise Codex's own tool loop and local compaction with synthetic provider counts.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {promisify} from 'node:util'
import {catalog,serve} from './claude-provider.mjs'
import {load} from './dispatch.mjs'

test('Codex owns the 500k context boundary, the summary and the resumed loop', {timeout:30000},async()=>{
  const cwd=await mkdtemp(join(homedir(),'.cache/codex-threshold-'))
  const token=randomBytes(32).toString('hex')
  const {list,json}=catalog(load().models)
  const model=list[0].id
  const rounds=[]
  async function* query({prompt, options}){
    assert.equal(options.settings.autoCompactEnabled,false)
    assert.equal(options.env.DISABLE_COMPACT,'1')
    assert.deepEqual(options.tools,[])
    const mark=options.systemPrompt.match(/<<[a-f0-9]+:call>>/)[0]
    yield {type:'system',subtype:'init',apiKeySource:'none',model,cwd,mcp_servers:[]}
    for await(const input of prompt){
      const body=input.message.content.map(block=>block.text).join('')
      const step=rounds.length
      const hasTools=options.systemPrompt.includes('"name":"exec_command"')
      rounds.push({hasTools,summary:body.includes('summary-marker-54321'),result:body.includes('verified-result-377')})
      const text=step<2 && hasTools ? mark+JSON.stringify({name:'exec_command',arguments:{cmd:'printf verified-result-377'}}) :
        !hasTools?'summary-marker-54321':'resumed'
      yield {type:'assistant',message:{content:[{type:'text',text}]}}
      // Most of the context is cached. Only the second full window crosses the limit.
      yield {type:'result',subtype:'success',usage:{input_tokens:100,cache_read_input_tokens:[498000,500000,0,0][step]??0,output_tokens:10}}
    }
  }
  const door=await serve({cwd,token,models:list,query,check:()=>{}})
  try {
    const env={HOME:cwd,CODEX_HOME:cwd,PATH:process.env.PATH,CODEX_LOCAL_CLAUDE_MODELS:JSON.stringify(json),
      CODEX_LOCAL_CLAUDE_PORT:String(door.port),CODEX_LOCAL_CLAUDE_TOKEN:token}
    const task=promisify(execFile)(join(import.meta.dirname,'../bin/codex'),['--no-daemon','exec','--ephemeral','--skip-git-repo-check','-c','openai_base_url="http://127.0.0.1:1/v1"','-m',model,'test the threshold'],{env,cwd,timeout:20000})
    task.child.stdin.end()
    const {stdout}=await task
    assert.deepEqual(rounds.map(r=>r.hasTools),[true,true,false,true])
    assert.ok(rounds[1].result)
    assert.ok(rounds[3].summary)
    assert.equal(stdout.trim(),'resumed')
  }finally{
    await door.close()
    await rm(cwd,{recursive:true,force:true})
  }
})
