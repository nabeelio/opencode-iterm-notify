import assert from "node:assert/strict"
import test from "node:test"

function expectedDefaults() {
  return {
    done: { timeoutSeconds: 8, soundEnabled: true, sound: "Glass" },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
  }
}

function createMissingFileError(): NodeJS.ErrnoException {
  const error = new Error("missing config") as NodeJS.ErrnoException
  error.code = "ENOENT"
  return error
}

async function loadConfigModule(): Promise<Record<string, unknown>> {
  return import(new URL("../src/config.js", import.meta.url).href)
}

test("missing config file returns built-in defaults", async () => {
  const { loadNotificationProfiles } = (await loadConfigModule()) as {
    loadNotificationProfiles: (options: {
      homeDirectory: string
      readFile: (path: string) => Promise<string>
    }) => Promise<unknown>
  }
  const seenPaths: string[] = []

  const profiles = await loadNotificationProfiles({
    homeDirectory: "/tmp/opencode-home",
    readFile: async (path) => {
      seenPaths.push(path)
      throw createMissingFileError()
    },
  })

  assert.deepEqual(profiles, expectedDefaults())
  assert.deepEqual(seenPaths, ["/tmp/opencode-home/.config/opencode/opencode-iterm-notify.jsonc"])
})

test("non-ENOENT read errors reject", async () => {
  const { loadNotificationProfiles } = (await loadConfigModule()) as {
    loadNotificationProfiles: (options: {
      configPath: string
      readFile: (path: string) => Promise<string>
    }) => Promise<unknown>
  }
  const error = new Error("permission denied") as NodeJS.ErrnoException
  error.code = "EACCES"

  await assert.rejects(
    loadNotificationProfiles({
      configPath: "/tmp/opencode-iterm-notify.jsonc",
      readFile: async () => {
        throw error
      },
    }),
    (caught: unknown) => caught === error,
  )
})

test("parser loader failures reject from loadNotificationProfiles", async () => {
  const { loadNotificationProfiles } = (await loadConfigModule()) as {
    loadNotificationProfiles: (options: {
      configPath: string
      readFile: (path: string) => Promise<string>
      loadParser: () => { parse: (text: string, errors: unknown[], options: unknown) => unknown }
    }) => Promise<unknown>
  }
  const error = new Error("parser unavailable")

  await assert.rejects(
    loadNotificationProfiles({
      configPath: "/tmp/opencode-iterm-notify.jsonc",
      readFile: async () => "{}",
      loadParser: () => {
        throw error
      },
    }),
    (caught: unknown) => caught === error,
  )
})

test("partial file merges with defaults", async () => {
  const { loadNotificationProfiles } = (await loadConfigModule()) as {
    loadNotificationProfiles: (options: {
      configPath: string
      readFile: (path: string) => Promise<string>
    }) => Promise<unknown>
  }

  const profiles = await loadNotificationProfiles({
    configPath: "/tmp/opencode-iterm-notify.jsonc",
    readFile: async () => `
      {
        // comment support
        "defaults": {
          "soundEnabled": false,
        },
        "permission": {
          "soundEnabled": true,
        },
      }
    `,
  })

  assert.deepEqual(profiles, {
    done: { timeoutSeconds: 8, soundEnabled: false },
    error: { timeoutSeconds: 30, soundEnabled: false },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: false },
  })
})

test("invalid whole-file JSONC falls back to defaults", async () => {
  const { loadNotificationProfiles } = (await loadConfigModule()) as {
    loadNotificationProfiles: (options: {
      configPath: string
      readFile: (path: string) => Promise<string>
    }) => Promise<unknown>
  }

  const profiles = await loadNotificationProfiles({
    configPath: "/tmp/opencode-iterm-notify.jsonc",
    readFile: async () => `{
      "done": {
        "sound": "Ping",
      },
    `,
  })

  assert.deepEqual(profiles, expectedDefaults())
})

test("invalid field values are ignored individually", async () => {
  const { parseNotificationConfig, resolveNotificationProfiles } =
    (await loadConfigModule()) as {
      parseNotificationConfig: (text: string) => unknown
      resolveNotificationProfiles: (config: unknown) => unknown
    }

  const rawConfig = parseNotificationConfig(`
    {
      "defaults": {
        "soundEnabled": "no",
      },
      "done": {
        "sound": "   ",
        "timeoutSeconds": 0,
      },
      "error": {
        "sound": 42,
        "timeoutSeconds": -5,
      },
      "permission": {
        "soundEnabled": null,
      },
      "question": {
        "soundEnabled": true,
        "timeoutSeconds": 120,
      },
    }
  `)

  assert.deepEqual(resolveNotificationProfiles(rawConfig), {
    done: { timeoutSeconds: 8, soundEnabled: true, sound: "Glass" },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 120, soundEnabled: true, sound: "Hero" },
  })
})

test("mixed valid and invalid sibling fields resolve independently", async () => {
  const { parseNotificationConfig, resolveNotificationProfiles } =
    (await loadConfigModule()) as {
      parseNotificationConfig: (text: string) => unknown
      resolveNotificationProfiles: (config: unknown) => unknown
    }

  const rawConfig = parseNotificationConfig(`
    {
      "done": {
        "sound": " Submarine ",
        "timeoutSeconds": 0,
      },
      "error": {
        "sound": "   ",
        "timeoutSeconds": 45,
      },
    }
  `)

  assert.deepEqual(resolveNotificationProfiles(rawConfig), {
    done: { timeoutSeconds: 8, soundEnabled: true, sound: "Submarine" },
    error: { timeoutSeconds: 45, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
  })
})

test("resolver validates direct raw timeout overrides", async () => {
  const { resolveNotificationProfiles } = (await loadConfigModule()) as {
    resolveNotificationProfiles: (config: unknown) => unknown
  }

  assert.deepEqual(
    resolveNotificationProfiles({
      done: {
        sound: "Submarine",
        timeoutSeconds: Number.POSITIVE_INFINITY,
      },
      error: {
        timeoutSeconds: 0,
      },
      question: {
        timeoutSeconds: 120,
      },
    }),
    {
      done: { timeoutSeconds: 8, soundEnabled: true, sound: "Submarine" },
      error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
      permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
      question: { timeoutSeconds: 120, soundEnabled: true, sound: "Hero" },
    },
  )
})

test("resolver validates direct raw sound and soundEnabled overrides", async () => {
  const { resolveNotificationProfiles } = (await loadConfigModule()) as {
    resolveNotificationProfiles: (config: unknown) => unknown
  }

  assert.deepEqual(
    resolveNotificationProfiles({
      defaults: {
        soundEnabled: "no",
      },
      done: {
        soundEnabled: "false",
        sound: "   ",
        timeoutSeconds: 12,
      },
      error: {
        soundEnabled: false,
        sound: "   ",
      },
      permission: {
        soundEnabled: null,
        sound: " Submarine ",
      },
    }),
    {
      done: { timeoutSeconds: 12, soundEnabled: true, sound: "Glass" },
      error: { timeoutSeconds: 30, soundEnabled: false },
      permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Submarine" },
      question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
    },
  )
})

test("defaults.soundEnabled false removes sound unless event overrides it", async () => {
  const { parseNotificationConfig, resolveNotificationProfiles } =
    (await loadConfigModule()) as {
      parseNotificationConfig: (text: string) => unknown
      resolveNotificationProfiles: (config: unknown) => unknown
    }

  const rawConfig = parseNotificationConfig(`
    {
      "defaults": {
        "soundEnabled": false,
      },
      "error": {
        "soundEnabled": true,
      },
    }
  `)

  assert.deepEqual(resolveNotificationProfiles(rawConfig), {
    done: { timeoutSeconds: 8, soundEnabled: false },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: false },
    question: { timeoutSeconds: 600, soundEnabled: false },
  })
})

test("per-event soundEnabled false removes sound only for that event", async () => {
  const { parseNotificationConfig, resolveNotificationProfiles } =
    (await loadConfigModule()) as {
      parseNotificationConfig: (text: string) => unknown
      resolveNotificationProfiles: (config: unknown) => unknown
    }

  const rawConfig = parseNotificationConfig(`
    {
      "done": {
        "soundEnabled": false,
        "sound": "Ping",
      },
    }
  `)

  assert.deepEqual(resolveNotificationProfiles(rawConfig), {
    done: { timeoutSeconds: 8, soundEnabled: false },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
  })
})

test("per-event valid sound and timeout override defaults", async () => {
  const { parseNotificationConfig, resolveNotificationProfiles } =
    (await loadConfigModule()) as {
      parseNotificationConfig: (text: string) => unknown
      resolveNotificationProfiles: (config: unknown) => unknown
    }

  const rawConfig = parseNotificationConfig(`
    {
      "done": {
        "sound": " Submarine ",
        "timeoutSeconds": 12,
      },
    }
  `)

  assert.deepEqual(resolveNotificationProfiles(rawConfig), {
    done: { timeoutSeconds: 12, soundEnabled: true, sound: "Submarine" },
    error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
    permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
    question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
  })
})
