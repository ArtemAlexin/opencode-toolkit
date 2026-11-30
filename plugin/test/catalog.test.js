import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"
import test from "node:test"
import plugin from "../index.js"

const root = fileURLToPath(new URL("../..", import.meta.url))
const readJson = async (file) => JSON.parse(await readFile(path.join(root, file), "utf8"))

async function markdownFiles(directory, prefix = "") {
  const result = []
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) result.push(...await markdownFiles(directory, relative))
    else if (entry.name.endsWith(".md")) result.push(relative)
  }
  return result.sort()
}

function context() {
  const commands = []
  const prompts = []
  let transforms = 0
  return {
    commands,
    prompts,
    get transforms() { return transforms },
    ctx: {
      options: { commandsUrl: "https://example.test/commands.json" },
      command: {
        async transform(callback) {
          transforms++
          callback({ add: (command) => commands.push(command) })
        },
      },
      session: { async prompt(prompt) { prompts.push(prompt) } },
    },
  }
}

test("catalog lists every supporting Markdown file and commands explicitly load skills", async () => {
  const skills = await readJson("skills/index.json")
  const commands = await readJson("commands.json")
  assert.deepEqual(skills.skills.map((entry) => entry.name).sort(), ["issue-pipeline", "stage-brainstorm"])
  assert.deepEqual(commands.commands.map((entry) => entry.name).sort(), ["issue-pipeline", "stage-brainstorm"])
  for (const entry of skills.skills) {
    assert.match(entry.version, /^\d+$/)
    assert.deepEqual([...entry.files].sort(), await markdownFiles(path.join(root, "skills", entry.name)))
    const command = commands.commands.find((item) => item.name === entry.name)
    assert.match(command.instruction, new RegExp(`skill tool with id "${entry.name}"`))
  }
})

test("setup registers commands and preserves invocation fields and text offsets", async (t) => {
  const actual = await readJson("commands.json")
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, "https://example.test/commands.json")
    assert.equal(options.redirect, "error")
    assert.ok(options.signal instanceof AbortSignal)
    return new Response(JSON.stringify(actual))
  })
  const { ctx, commands, prompts, transforms: initial } = context()
  assert.equal(initial, 0)
  await plugin.setup(ctx)
  assert.deepEqual(commands.map((command) => command.name), ["issue-pipeline", "stage-brainstorm"])
  const files = [{ uri: "file:///example.txt", mention: { start: 0, end: 12 } }]
  const prompt = { text: "@example.txt !`never-run`", files, skills: ["other"], agents: ["build"] }
  await commands[0].execute({ sessionID: "session-1", prompt, delivery: "queue" })
  assert.deepEqual(prompts[0], {
    ...prompt,
    sessionID: "session-1",
    delivery: "queue",
    text: `${prompt.text}\n\n${actual.commands[0].instruction}`,
  })
  assert.strictEqual(prompts[0].files, files)
  await commands[1].execute({ sessionID: "session-2", prompt: { text: "" }, delivery: "steer" })
  assert.equal(prompts[1].text, actual.commands[1].instruction)
})

test("invalid catalogs and duplicates fail before registration", async (t) => {
  const valid = { name: "one", description: "One", instruction: "Do one" }
  for (const catalog of [
    {},
    { commands: [valid, { ...valid }] },
    { commands: [valid, { ...valid, name: "Bad name" }] },
    { commands: [valid, { ...valid, instruction: "" }] },
  ]) {
    await t.test(JSON.stringify(catalog), async (t) => {
      t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(catalog)))
      const state = context()
      await assert.rejects(plugin.setup(state.ctx))
      assert.equal(state.transforms, 0)
      assert.deepEqual(state.commands, [])
    })
  }
})

test("setup rejects unsafe URLs, HTTP errors and malformed JSON", async (t) => {
  for (const url of ["http://example.test/commands.json", "https://user:pass@example.test/", "not a url"]) {
    const state = context()
    state.ctx.options.commandsUrl = url
    await assert.rejects(plugin.setup(state.ctx), /HTTPS URL/)
    assert.equal(state.transforms, 0)
  }
  await t.test("HTTP error", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }))
    const state = context()
    await assert.rejects(plugin.setup(state.ctx), /HTTP 503/)
    assert.equal(state.transforms, 0)
  })
  await t.test("malformed JSON", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("{"))
    const state = context()
    await assert.rejects(plugin.setup(state.ctx), SyntaxError)
    assert.equal(state.transforms, 0)
  })
  await t.test("network or timeout failure", async (t) => {
    t.mock.method(globalThis, "fetch", async () => { throw new Error("network unavailable") })
    const state = context()
    await assert.rejects(plugin.setup(state.ctx), /network unavailable/)
    assert.equal(state.transforms, 0)
  })
})
