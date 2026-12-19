import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { capabilities, members, roles, root, teamFlags } from '../lib/local-team.mjs'

test('only configured members get team tools, with a read-only coordinator', t => {
  const base = mkdtempSync(join(tmpdir(), 'team-launch-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  assert.equal(teamFlags('marveen', base), '')
  mkdirSync(join(base, 'store'))
  writeFileSync(join(base, 'store/local-team.json'), JSON.stringify({ enabled: true, main: 'marveen' }))
  assert.equal(teamFlags('other', base), '')
  assert.match(teamFlags('marveen', base), /--tools 'Read,Glob,Grep,ToolSearch'/)
  assert.doesNotMatch(teamFlags('marveen', base), /Bash|Write|Edit|WebFetch/)
  for (const name of members) assert.ok(teamFlags(name, base).includes(roles[name].tools.join(',')))
})

test('the roster can display every specialist capability', () => {
  for (const name of members) {
    assert.ok(capabilities[name].length > 0)
    for (const tag of capabilities[name]) assert.match(tag, /^[a-z0-9][a-z0-9-]{0,31}$/)
  }
})

test('delegation, signed readback, scoped close, no receipt loop and role separation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'team-test-'))
  const token = join(dir, '.dashboard-token')
  writeFileSync(token, 'test-only')
  const writes = []
  const row = { id: 8, from_agent: 'marveen', to_agent: 'tesztelo', content: 'check', sig_ok: true, status: 'delivered' }
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (raw) writes.push(JSON.parse(raw))
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(row))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }) })
  async function connect(agent) {
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(root, 'scripts/local-team-mcp.mjs'), agent, 'marveen'],
      env: { MARVEEN_API_BASE: 'http://127.0.0.1:' + server.address().port, MARVEEN_TOKEN_FILE: token },
    }))
    t.after(() => client.close())
    return client
  }
  const chief = await connect('marveen')
  const qa = await connect('tesztelo')
  const audio = (await (await connect('hangtar')).listTools()).tools.map(t => t.name)
  const media = (await (await connect('media-magus')).listTools()).tools.map(t => t.name)
  for (const name of ['audio_build', 'audio_search', 'audio_status']) assert.ok(audio.includes(name) && !media.includes(name))
  for (const name of ['comfy_start', 'comfy_release']) assert.ok(media.includes(name) && !audio.includes(name))
  const call = (client, name, args) => client.callTool({ name, arguments: args })
  assert.ok(!(await qa.listTools()).tools.some(tool => tool.name === 'delegate'))
  const job = { to: 'tesztelo', task: 'teszt', acceptance: 'eredmény' }
  assert.ok((await call(chief, 'delegate', { ...job, to: 'external' })).isError)
  assert.ok(!(await call(chief, 'delegate', job)).isError)
  assert.equal(writes[0].from, 'marveen')
  assert.equal(writes[0].to, 'tesztelo')
  assert.match(writes[0].content, /eredmény/)
  const finish = { id: 8, status: 'done', result: 'ok' }
  assert.ok((await call(chief, 'finish', finish)).isError)
  row.sig_ok = false
  assert.ok((await call(qa, 'finish', finish)).isError)
  row.sig_ok = true
  assert.ok(!(await call(qa, 'finish', finish)).isError)
  assert.deepEqual(writes[1], { status: 'done', result: 'ok' })
  Object.assign(row, { from_agent: 'tesztelo', to_agent: 'marveen', content: '[Eredmény] msg_id:7' })
  assert.ok(!(await call(chief, 'finish', finish)).isError)
  assert.equal(writes[2].notify, false)
  assert.equal(writes.length, 3)
})
