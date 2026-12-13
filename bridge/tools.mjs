import { createHash } from 'node:crypto'

const isId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const defaultNamespace = namespace => namespace == null || namespace === '' || namespace === 'functions'
const identity = ({ type, namespace, name }) => JSON.stringify([type, defaultNamespace(namespace) ? null : namespace, name])

export class ToolTranslationError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const customParameters = {
  type: 'object',
  properties: { input: { type: 'string', description: 'The complete input to the tool.' } },
  required: ['input'],
  additionalProperties: false
}

function hasEncryptedArguments(schema) {
  return schema?.encrypted === true || (isObject(schema?.items) && hasEncryptedArguments(schema.items))
    || (isObject(schema?.properties) && Object.values(schema.properties).some(hasEncryptedArguments))
}

function declarations(tools, namespace, namespaceDescription) {
  if (!Array.isArray(tools)) return []
  return tools.flatMap(tool => {
    if (tool?.type === 'namespace' && namespace === undefined && isId(tool.name)) {
      return declarations(tool.tools, tool.name, tool.description)
    }
    const search = tool?.type === 'tool_search' && namespace === undefined && tool.execution === 'client'
    if (!search && tool?.type !== 'function' && tool?.type !== 'custom') return []
    const name = search ? 'tool_search' : tool.name
    if (!isId(name) || name === 'view_image' || hasEncryptedArguments(tool.parameters)
      || (tool.description !== undefined && typeof tool.description !== 'string')
      || (tool.parameters != null && !isObject(tool.parameters))) return []
    const description = [
      typeof namespaceDescription === 'string' ? namespaceDescription : undefined,
      tool.description,
      tool.type === 'custom' && typeof tool.format?.definition === 'string' ? tool.format.definition : undefined
    ].filter(Boolean).join('\n\n')
    return [{ type: tool.type, name, namespace, description, defer: tool.defer_loading === true,
      parameters: tool.type === 'custom' ? customParameters : tool.parameters }]
  })
}

function historicalTool(item) {
  switch (item?.type) {
    case 'function_call':
    case 'custom_tool_call':
      if (!isId(item.name) || (!defaultNamespace(item.namespace) && !isId(item.namespace))) {
        throw new ToolTranslationError('invalid tool name in history')
      }
      return { type: item.type === 'function_call' ? 'function' : 'custom', name: item.name, namespace: item.namespace }
    case 'tool_search_call':
      return { type: 'tool_search', name: 'tool_search' }
    case 'local_shell_call':
      return { type: 'local_shell', name: 'local_shell' }
  }
}

function aliasesFor(tools) {
  const aliases = new Map()
  const used = new Set()
  // A namespaced tool cannot take an unqualified tool's name, including a name
  // that already looks like one of our namespaced aliases.
  const ordered = [...tools.filter(t => defaultNamespace(t.namespace)), ...tools.filter(t => !defaultNamespace(t.namespace))]
  for (const tool of ordered) {
    const key = identity(tool)
    if (aliases.has(key)) continue
    const preferred = defaultNamespace(tool.namespace) ? tool.name : `${tool.namespace}__${tool.name}`
    let alias = preferred
    if (!isId(alias) || used.has(alias)) {
      const digest = createHash('sha256').update(key).digest('hex').slice(0, 20)
      const base = `${preferred.slice(0, 100)}__${digest}`
      alias = base
      for (let i = 2; used.has(alias); i++) alias = `${base}_${i}`
    }
    aliases.set(key, alias)
    used.add(alias)
  }
  return aliases
}

function modelTools(body) {
  if (!isObject(body)) throw new ToolTranslationError('invalid request body')
  const items = Array.isArray(body.input) ? body.input : []
  // Additional declarations supply the catalog on Responses Lite. Standard
  // Responses requests carry their current catalog in the top-level tools field.
  const additional = items.filter(item => item?.type === 'additional_tools' && item.role === 'developer')
  const declared = body.tools != null ? declarations(body.tools) : additional.flatMap(item => declarations(item.tools))
  const direct = declared.filter(tool => !tool.defer || body.tools == null)
  const results = items.filter(item => item?.type === 'tool_search_output' && item.execution === 'client')
  const discovered = results.flatMap(item => declarations(item.tools))
  const active = new Map()
  if (body.tool_choice !== 'none') {
    for (const tool of direct) active.set(identity(tool), tool)
    if (direct.some(tool => tool.type === 'tool_search')) {
      for (const tool of discovered) if (!active.has(identity(tool))) active.set(identity(tool), { ...tool, discovered: true })
    }
  }
  const aliases = aliasesFor([...active.values(), ...declared, ...discovered, ...items.map(historicalTool).filter(Boolean)])
  return { active, aliases }
}

function renderTool(tool, aliases) {
  return { type: 'function', name: aliases.get(identity(tool)), description: tool.description, parameters: tool.parameters, ...(tool.discovered && {discovered:true}) }
}

function objectArguments(value) {
  if (typeof value !== 'string') return undefined
  try {
    const parsed = JSON.parse(value)
    if (isObject(parsed)) return parsed
  } catch { /* A historical call may have failed JSON validation. */ }
}

function clearEncryptedParts(content, historical = true) {
  if (!Array.isArray(content)) return content
  const readable = content.filter(part => part?.type !== 'encrypted_content')
    .map(part => historical && part?.type === 'input_image' ? {type:'input_text', text:'[Image omitted by text-only adapter]'} : part)
  return !readable.length && content.length ? '[Encrypted content unavailable]' : readable
}

function historyItem(item, index, aliases, lastUser) {
  if (!isObject(item)) throw new ToolTranslationError('invalid input item')
  const call_id = item.call_id ?? item.id ?? `history_${index}`
  const output = value => ({ type: 'function_call_output', call_id, output: value })
  const historical = historicalTool(item)
  if (historical) {
    let args
    switch (item.type) {
      case 'function_call':
        if (typeof item.arguments !== 'string') throw new ToolTranslationError('invalid function arguments in history')
        args = item.encrypted_function_args?.length ? { unavailable: 'Encrypted arguments unavailable' }
          : objectArguments(item.arguments) ?? { invalid_arguments: item.arguments }
        break
      case 'custom_tool_call':
        if (typeof item.input !== 'string') throw new ToolTranslationError('invalid custom tool input in history')
        args = { input: item.input }
        break
      case 'tool_search_call':
        args = isObject(item.arguments) ? item.arguments : { arguments: item.arguments }
        break
      case 'local_shell_call':
        args = isObject(item.action) ? item.action : {}
        break
    }
    return { type: 'function_call', call_id, name: aliases.get(identity(historical)), arguments: JSON.stringify(args) }
  }
  switch (item.type ?? (item.role && 'message')) {
    case 'message':
      return { type: 'message', role: item.role, content: clearEncryptedParts(item.content, index < lastUser) }
    case 'function_call_output':
    case 'custom_tool_call_output':
      return output(clearEncryptedParts(item.output))
    case 'tool_search_output':
      return output(JSON.stringify(declarations(item.tools).map(tool => {
        const alias = aliases.get(identity(tool))
        return alias ? renderTool(tool, aliases) : { name: tool.name, namespace: tool.namespace }
      })))
    case 'agent_message': {
      if (typeof item.author !== 'string' || typeof item.recipient !== 'string' || !Array.isArray(item.content)) {
        throw new ToolTranslationError('invalid agent message in history')
      }
      const text = item.content.filter(part => part?.type === 'input_text' && typeof part.text === 'string').map(part => part.text)
      return text.length ? output(JSON.stringify({ author: item.author, recipient: item.recipient, text: text.join('\n') })) : null
    }
    case 'web_search_call':
      return output(JSON.stringify({ type: item.type, status: item.status, action: item.action }))
    case 'image_generation_call':
      return output(JSON.stringify({ type: item.type, status: item.status, revised_prompt: item.revised_prompt }))
    case 'additional_tools':
    case 'reasoning':
    case 'compaction':
    case 'compaction_summary':
    case 'context_compaction':
    case 'compaction_trigger':
    case 'configuration_update':
    case 'other':
      return null
    default:
      throw new ToolTranslationError('unsupported input item')
  }
}

// Translate the request for the text transport. Codex remains the tool executor
// and retains its original request and history.
export function normalize(body) {
  const { active, aliases } = modelTools(body)
  const lastUser = Array.isArray(body.input) ? body.input.findLastIndex(item => item?.role === 'user') : -1
  return {
    ...body,
    tools: [...active.values()].map(tool => renderTool(tool, aliases)),
    input: Array.isArray(body.input) ? body.input.map((item, index) => historyItem(item, index, aliases, lastUser)).filter(Boolean) : body.input
  }
}

// Translate parse()'s call back to its Responses API shape. The caller assigns
// the item ID, call ID and completion status.
export function restore(call, originalBody) {
  const { active, aliases } = modelTools(originalBody)
  const tool = [...active.values()].find(tool => aliases.get(identity(tool)) === call?.name)
  const args = objectArguments(call?.arguments)
  const invalid = () => { throw new ToolTranslationError('the model produced an invalid function call', 502) }
  if (!tool || !args) invalid()
  if (tool.type === 'tool_search') {
    if (typeof args.query !== 'string' || !args.query.trim()
      || (args.limit != null && (!Number.isSafeInteger(args.limit) || args.limit < 1))) invalid()
    return { type: 'tool_search_call', execution: 'client', arguments: args }
  }
  const name = { name: tool.name, ...(tool.namespace && { namespace: tool.namespace }) }
  if (tool.type === 'custom') {
    if (Object.keys(args).length !== 1 || typeof args.input !== 'string') invalid()
    return { type: 'custom_tool_call', ...name, input: args.input }
  }
  return { type: 'function_call', ...name, arguments: call.arguments }
}
