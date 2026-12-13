// node --test wire-cache.test.mjs (installed Claude SDK and CLI, loopback only)
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { serve } from './claude-provider.mjs'
import { sdk } from './dispatch.mjs'

const model = 'claude-fable-5-2'
const thought = { type: 'thinking', thinking: 'synthetic private reasoning', signature: 'c3ludGhldGljLXNpZ25hdHVyZQ==' }

function streamReply(res, { text, thinking, cached = 0 }) {
  const usage = { input_tokens: 3, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: cached }
  const at = thinking ? 1 : 0
  const events = [
    { type: 'message_start', message: { id: 'msg_stub', model, type: 'message', role: 'assistant', content: [], stop_reason: null, usage } },
    ...(thinking ? [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: thought.thinking } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: thought.signature } },
      { type: 'content_block_stop', index: 0 }
    ] : []),
    { type: 'content_block_start', index: at, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: at, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: at },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' }
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
}

// Real SDK and CLI against a loopback Messages stub. `answer(count, mark)` describes each stub reply.
async function wire(answer, run) {
  const { query } = await import(sdk)
  const home = await mkdtemp(join(tmpdir(), 'claude-wire-cache-'))
  await writeFile(join(home,'CLAUDE.md'), 'unexpected-workspace-injection-123')
  const requests = []
  const endpoint = createServer(async (req, res) => {
    if (req.method !== 'POST' || new URL(req.url, 'http://127.0.0.1').pathname !== '/v1/messages') {
      req.resume()
      res.writeHead(404).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push(request)
    const mark = request.system?.map(block => block.text).join('\n').match(/<<[0-9a-f]+:call>>/)?.[0]
    streamReply(res, answer(requests.length, mark))
  })
  await new Promise((resolve, reject) => endpoint.once('error', reject).listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${endpoint.address().port}`
  const env = {
    HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8',
    ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: 'loopback-only-placeholder',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
  }
  async function* localQuery({ prompt, options }) {
    for await (const event of query({ prompt, options: { ...options, env } })) {
      if (event.type === 'system' && event.subtype === 'init') {
        assert.equal(event.apiKeySource, 'ANTHROPIC_API_KEY')
        // Only the stub uses an API key. The production bridge requires subscription auth.
        yield { ...event, apiKeySource: 'none' }
      } else yield event
    }
  }

  let door
  try {
    door = await serve({
      query: localQuery, cwd: home, token: 'test', models: [{ id: model, efforts: [] }],
      check: () => {}, deadline: 5_000
    })
    const tools = [{ type: 'function', name: 'lookup', parameters: { type: 'object' } }]
    async function post(input, session) {
      const res = await fetch(`http://127.0.0.1:${door.port}/v1/responses`, {
        method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json', ...(session && { session_id: session }) },
        body: JSON.stringify({ model, stream: true, input, tools }), signal: AbortSignal.timeout(10_000)
      })
      assert.equal(res.status, 200)
      const raw = await res.text()
      const events = raw.trim().split('\n\n').map(block => JSON.parse(block.split('\ndata: ')[1]))
      assert.equal(events.at(-1).type, 'response.completed', JSON.stringify(events.at(-1)))
      return Object.assign(events.at(-1).response.output, { usage: events.at(-1).response.usage, raw })
    }
    await run(post, requests)
    assert.ok(!JSON.stringify(requests).includes('unexpected-workspace-injection-123'))
  } finally {
    await door?.close()
    await new Promise(resolve => { endpoint.close(resolve); endpoint.closeAllConnections() })
    await rm(home, { recursive: true, force: true })
  }
}

const input = [
  { type: 'message', role: 'developer', content: 'Synthetic test context' },
  { type: 'message', role: 'user', content: 'Look up example' }
]
const lookup = mark => `${mark}{"name":"lookup","arguments":{"query":"example"}}`
const marked = request => [...request.system, ...request.messages.flatMap(message => message.content)].filter(block => block.cache_control)

test('Claude SDK cache prefix survives a Codex tool continuation', { timeout: 30_000 }, () => wire(
  (count, mark) => ({ text: count === 1 && mark ? lookup(mark) : 'synthetic answer' }),
  async (post, requests) => {
    const [call] = await post(input)
    assert.equal(call.type, 'function_call')
    assert.equal(call.name, 'lookup')

    const [answer] = await post([...input, call, { type: 'function_call_output', call_id: call.call_id, output: 'example found' }])
    assert.equal(answer.content[0].text, 'synthetic answer')

    assert.equal(requests.length, 2)
    const [first, second] = requests
    assert.deepEqual(second.system, first.system)
    assert.deepEqual(first.tools, [])
    assert.deepEqual(second.tools, first.tools)
    const [before, after] = requests.map(request => request.messages.find(message => message.role === 'user').content)
    assert.equal(before.length, 2)
    assert.equal(after.length, 4)
    assert.match(before[0].text, /:developer>>\nSynthetic test context$/)
    assert.match(before[1].text, /:user>>\nLook up example$/)
    assert.match(after[2].text, /:call>>\{"name":"lookup",/)
    assert.ok(after[3].text.endsWith(`output ${call.call_id}>>\nexample found`))
    const { cache_control, ...previousEndpoint } = before.at(-1)
    assert.deepEqual(after.slice(0, before.length), [before[0], previousEndpoint])
    assert.equal(cache_control, undefined) // The CLI sets TTL. A manual 5m marker breaks 1h sessions.
    assert.deepEqual(after.at(-1).cache_control, cache_control)
    for (const request of requests) assert.ok(marked(request).length <= 4)
  }
))

test('a Codex session keeps signed thinking and its cached prefix across a tool call and a user turn', { timeout: 30_000 }, () => wire(
  (count, mark) => ({ thinking: true, text: count === 1 ? lookup(mark) : `synthetic answer ${count}`, cached: count === 1 ? 0 : 4000 }),
  async (post, requests) => {
    const session = 'synthetic-session-1'
    const first = await post(input, session)
    const [call] = first
    assert.equal(call.type, 'function_call')

    // A foreign opaque reasoning item in the history is ignored, not forwarded.
    const foreign = { type: 'reasoning', id: 'rs_other', summary: [], encrypted_content: 'opaque-foreign-reasoning' }
    const afterTool = [...input, foreign, call, { type: 'function_call_output', call_id: call.call_id, output: 'example found' }]
    const second = await post(afterTool, session)
    assert.equal(second[0].content[0].text, 'synthetic answer 2')
    assert.equal(second.usage.input_tokens_details.cached_tokens, 4000)

    const third = await post([...afterTool, second[0], { type: 'message', role: 'user', content: 'And once more' }], session)
    assert.equal(third[0].content[0].text, 'synthetic answer 3')

    // Thinking stays between the SDK and the API: never in anything Codex receives.
    for (const reply of [first, second, third]) assert.ok(!reply.raw.includes(thought.thinking) && !reply.raw.includes(thought.signature))

    assert.equal(requests.length, 3)
    const texts = message => message.content.filter(block => block.type === 'text').map(block => block.text)
    const prefix = texts(requests[0].messages.find(message => message.role === 'user'))
    assert.equal(prefix.length, 2)
    for (const [index, request] of requests.entries()) {
      assert.deepEqual(request.system, requests[0].system)
      assert.ok(marked(request).length <= 4)
      assert.ok(!JSON.stringify(request).includes('opaque-foreign-reasoning'))
      if (!index) continue
      // The first user message is byte-stable before the SDK-controlled breakpoint.
      const start = request.messages.find(message => message.role === 'user')
      assert.deepEqual(texts(start), prefix)
      assert.equal(start.content.at(-1).cache_control, undefined)
      // Every earlier assistant turn returns with its signed thinking block untouched.
      const said = request.messages.filter(message => message.role === 'assistant')
      assert.equal(said.length, index)
      for (const message of said) assert.deepEqual(message.content.find(block => block.type === 'thinking'), thought)
      // Earlier turns are an exact prefix of this request, apart from moving cache markers.
      // The SDK serializes one unmarked text block as a bare string.
      const bare = messages => JSON.parse(JSON.stringify(messages, (name, value) => {
        if (name === 'cache_control') return undefined
        if (name === 'content' && typeof value === 'string') return [{type:'text',text:value}]
        return value
      }))
      const earlier = requests[index - 1].messages
      assert.deepEqual(bare(request.messages.slice(0, earlier.length)), bare(earlier))
      assert.ok(request.messages.at(-1).content.some(block => block.cache_control), 'the newest turn ends in a cache breakpoint')
    }
    // Only the new items were appended, each exactly once.
    const added = request => texts(request.messages.at(-1)).join('')
    assert.match(added(requests[1]), new RegExp(`:call>>\\{"name":"lookup".*"call_id":"${call.call_id}"\\}\\n<<[0-9a-f]+:output ${call.call_id}>>\\nexample found`))
    assert.ok(!added(requests[1]).includes('Look up example'))
    assert.match(added(requests[2]), /:user>>\nAnd once more/)
    assert.ok(!added(requests[2]).includes('example found') && !added(requests[2]).includes('synthetic answer 2'))
  }
))
