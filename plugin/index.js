import { Plugin } from "@opencode/plugin"

const timeoutMs = 10_000
const commandName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function validateCatalog(catalog) {
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.commands)) {
    throw new Error("Command catalog must contain a commands array")
  }

  const names = new Set()
  return catalog.commands.map((entry) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.name !== "string" ||
      !commandName.test(entry.name) ||
      typeof entry.description !== "string" ||
      !entry.description.trim() ||
      typeof entry.instruction !== "string" ||
      !entry.instruction.trim()
    ) {
      throw new Error("Invalid command catalog entry")
    }
    if (names.has(entry.name)) {
      throw new Error(`Duplicate command in catalog: ${entry.name}`)
    }
    names.add(entry.name)
    return { name: entry.name, description: entry.description, instruction: entry.instruction }
  })
}

export default Plugin.define({
  id: "opencode-toolkit.commands",
  async setup(ctx) {
    let url
    try {
      url = new URL(ctx.options.commandsUrl)
    } catch {
      throw new Error("commandsUrl must be an HTTPS URL")
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("commandsUrl must be an HTTPS URL without credentials")
    }

    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    })
    if (!response.ok) {
      throw new Error(`Command catalog request failed: HTTP ${response.status}`)
    }
    const commands = validateCatalog(await response.json())

    await ctx.command.transform((editor) => {
      for (const command of commands) {
        editor.add({
          name: command.name,
          description: command.description,
          execute: async ({ sessionID, prompt, delivery }) => {
            // Keep the original text first so attachment mention offsets remain valid.
            const text = prompt.text ? `${prompt.text}\n\n${command.instruction}` : command.instruction
            await ctx.session.prompt({ ...prompt, sessionID, text, delivery })
          },
        })
      }
    })
  },
})
