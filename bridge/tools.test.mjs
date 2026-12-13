import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize, restore, ToolTranslationError } from './tools.mjs'

const fn = name => ({ type: 'function', name, parameters: { type: 'object' } })
const ns = (name, ...tools) => ({ type: 'namespace', name, tools })
const search = { type: 'tool_search', execution: 'client', description: 'Discover tools', parameters: { type: 'object' } }
const custom = { type: 'custom', name: 'apply_patch', format: { type: 'grammar', syntax: 'lark', definition: 'start: PATCH' } }
const call = (name, argumentsValue) => ({ name, arguments: JSON.stringify(argumentsValue) })

test('preserves plain names and uniquely maps namespace and custom calls', () => {
  const body = { input: 'hello', tools: [
    fn('exec_command'), fn('a__b__c'), ns('a', fn('b__c')), ns('a__b', fn('c')),
    ns('collaboration', fn('list_agents')), ns('functions', custom), ns('custom', custom)
  ] }
  const { input, tools } = normalize(body)
  assert.equal(input, 'hello')
  const names = tools.map(tool => tool.name)
  assert.deepEqual(names.slice(0, 2), ['exec_command', 'a__b__c'])
  assert.equal(new Set(names).size, 7)
  assert.ok(names.every(name => /^[\w-]{1,128}$/.test(name)))

  const restored = names.map(name => restore(call(name, name.endsWith('apply_patch') ? { input: 'a patch' } : {}), body))
  assert.deepEqual(restored.map(item => [item.type, item.namespace, item.name]), [
    ['function_call', undefined, 'exec_command'],
    ['function_call', undefined, 'a__b__c'],
    ['function_call', 'a', 'b__c'],
    ['function_call', 'a__b', 'c'],
    ['function_call', 'collaboration', 'list_agents'],
    ['custom_tool_call', 'functions', 'apply_patch'],
    ['custom_tool_call', 'custom', 'apply_patch']
  ])
  assert.equal(restored[5].input, 'a patch')
  assert.match(tools[5].description, /start: PATCH/)
  assert.deepEqual(tools[5].parameters.required, ['input'])

  const replayed = normalize({ ...body, input: restored.map((item, index) => ({ ...item, call_id: `call_${index}` })) })
  assert.deepEqual(replayed.input.map(item => item.name), names)
  assert.deepEqual(replayed.input.map(item => JSON.parse(item.arguments)).at(-1), { input: 'a patch' })
})

test('tool discovery stays in Codex and enables its returned functions on the next request', () => {
  const body = {
    input: [{ type: 'message', role: 'user', content: 'List agents' }],
    tools: [search, ns('collaboration', { ...fn('list_agents'), defer_loading: true })]
  }
  assert.deepEqual(normalize(body).tools.map(tool => tool.name), ['tool_search'])
  const requested = restore(call('tool_search', { query: 'list agents', limit: 1 }), body)
  assert.deepEqual(requested, { type: 'tool_search_call', execution: 'client', arguments: { query: 'list agents', limit: 1 } })
  const tools = [ns('collaboration', { ...fn('list_agents'), defer_loading: true })]
  body.input.push({ ...requested, call_id: 'call_1' },
    { type: 'tool_search_output', execution: 'client', status: 'completed', tools, call_id: 'call_1' })

  const normalized = normalize(body)
  assert.deepEqual(normalized.tools.map(tool => tool.name), ['tool_search', 'collaboration__list_agents'])
  assert.deepEqual(normalized.input[1], {
    type: 'function_call', name: 'tool_search', call_id: 'call_1', arguments: '{"query":"list agents","limit":1}'
  })
  assert.equal(JSON.parse(normalized.input[2].output)[0].name, 'collaboration__list_agents')
  assert.deepEqual(restore(call('collaboration__list_agents', {}), body), {
    type: 'function_call', namespace: 'collaboration', name: 'list_agents', arguments: '{}'
  })
  assert.deepEqual(normalize({ ...body, tools: [] }).tools, [])
})

test('switching providers replays text, custom outputs and visible agent messages', () => {
  const body = { input: [
    { type: 'additional_tools', role: 'developer', tools: [fn('retired_tool')] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Edit a file' }] },
    { type: 'reasoning', summary: [{ type: 'summary_text', text: 'private reasoning' }], encrypted_content: 'opaque blob' },
    { type: 'context_compaction', encrypted_content: 'opaque blob' },
    { type: 'custom_tool_call', name: 'apply_patch', input: 'a patch', call_id: 'call_2' },
    { type: 'custom_tool_call_output', call_id: 'call_2', output: [{ type: 'input_text', text: 'Success' },
      { type: 'encrypted_content', encrypted_content: 'opaque blob' }] },
    { type: 'agent_message', author: 'agent-a', recipient: 'root', id: 'msg_1', content: [
      { type: 'input_text', text: 'Review complete' }, { type: 'encrypted_content', encrypted_content: 'opaque blob' }
    ] },
    { type: 'agent_message', author: 'agent-b', recipient: 'root', content: [
      { type: 'encrypted_content', encrypted_content: 'opaque blob' }
    ] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] }
  ], tools: [custom] }

  const normalized = normalize(body)
  assert.deepEqual(normalized.tools.map(tool => tool.name), ['apply_patch'])
  assert.deepEqual(normalized.input.map(item => item.type), [
    'message', 'function_call', 'function_call_output', 'function_call_output', 'message'
  ])
  assert.equal(normalized.input[1].arguments, '{"input":"a patch"}')
  assert.equal(normalized.input[1].call_id, normalized.input[2].call_id)
  assert.deepEqual(JSON.parse(normalized.input[3].output), { author: 'agent-a', recipient: 'root', text: 'Review complete' })
  assert.doesNotMatch(JSON.stringify(normalized), /opaque blob|private reasoning/)
  assert.match(JSON.stringify(body), /opaque blob/)
  assert.equal(normalize({ input: body.input }).tools[0].name, 'retired_tool')
})

test('withholds unsupported declarations and rejects unrecognized or malformed model calls', () => {
  const body = { input: 'hi', tools: [
    search, custom, fn('view_image'), { type: 'web_search' }, { ...search, execution: 'server' },
    { ...fn('encrypted'), parameters: { properties: { key: { encrypted: true } } } }
  ] }
  assert.deepEqual(normalize(body).tools.map(tool => tool.name), ['tool_search', 'apply_patch'])
  assert.deepEqual(normalize({ ...body, tool_choice: 'none' }).tools, [])
  for (const invalid of [
    call('unknown', {}), call('apply_patch', { input: 1 }), call('apply_patch', { input: 'a patch', extra: true }),
    call('tool_search', { query: '' }), call('tool_search', { query: 'tools', limit: 0 }),
    { name: 'apply_patch', arguments: 'not JSON' }
  ]) assert.throws(() => restore(invalid, body), error => error instanceof ToolTranslationError && error.status === 502)
  assert.throws(() => restore(call('apply_patch', { input: 'a patch' }), { ...body, tool_choice: 'none' }), ToolTranslationError)
})

test('tool discovery keeps the original system prompt and makes new tools callable', async () => {
  const { prepare } = await import('./claude-provider.mjs')
  const model = 'claude-fable-5-2'
  const job = input => prepare(normalize({model,stream:true,tools:[search],input}), [{id:model}], 'test')
  const input = [{role:'user',content:'find a tool'}]
  const before = job(input)
  input.push({type:'tool_search_call',call_id:'testid',execution:'client',arguments:{query:'list'}},
    {type:'tool_search_output',call_id:'testid',execution:'client',tools:[fn('list_agents')]})
  const after = job(input)
  assert.equal(after.system,before.system)
  assert.ok(after.names.includes('list_agents'))
  assert.match(after.prompt.at(-1).text,/list_agents/)
})

test('a historical image has an explicit omission marker in text mode', () => {
  const old = {role:'user',content:[{type:'input_image',image_url:'data:image/png;base64,AA=='},{type:'input_text',text:'caption'}]}
  const result = normalize({input:[old,{role:'user',content:'continue'}]})
  assert.match(result.input[0].content[0].text,/Image omitted/)
  assert.equal(result.input[0].content[1].text,'caption')
})
