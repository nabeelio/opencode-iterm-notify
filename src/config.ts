import { readFile as readFileFromDisk } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { parse } from "jsonc-parser"

import type {
  RawNotificationConfig,
  RawNotificationDefaultsConfig,
  RawNotificationProfileConfig,
  ResolvedNotificationProfile,
  ResolvedNotificationProfiles,
} from "./types.js"

type JsoncParser = { parse: typeof parse }

const BUILTIN_NOTIFICATION_PROFILES = {
  done: { timeoutSeconds: 8, soundEnabled: true, sound: "Glass" },
  error: { timeoutSeconds: 30, soundEnabled: true, sound: "Basso" },
  permission: { timeoutSeconds: 600, soundEnabled: true, sound: "Funk" },
  question: { timeoutSeconds: 600, soundEnabled: true, sound: "Hero" },
} satisfies ResolvedNotificationProfiles

interface LoadNotificationProfilesOptions {
  homeDirectory?: string
  configPath?: string
  readFile?: (path: string) => Promise<string>
  loadParser?: () => JsoncParser
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function readPositiveFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined

  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function readRawNotificationDefaultsConfig(
  value: unknown,
): RawNotificationDefaultsConfig | undefined {
  if (!isRecord(value)) return undefined

  const soundEnabled = readBoolean(value.soundEnabled)
  return soundEnabled === undefined ? undefined : { soundEnabled }
}

function readRawNotificationProfileConfig(
  value: unknown,
): RawNotificationProfileConfig | undefined {
  if (!isRecord(value)) return undefined

  const config = {
    soundEnabled: readBoolean(value.soundEnabled),
    sound: readTrimmedString(value.sound),
    timeoutSeconds: readPositiveFiniteNumber(value.timeoutSeconds),
  }

  if (
    config.soundEnabled === undefined &&
    config.sound === undefined &&
    config.timeoutSeconds === undefined
  ) {
    return undefined
  }

  return config
}

function cloneProfile(
  profile: ResolvedNotificationProfile,
): ResolvedNotificationProfile {
  return profile.sound === undefined
    ? {
        timeoutSeconds: profile.timeoutSeconds,
        soundEnabled: profile.soundEnabled,
      }
    : { ...profile }
}

function resolveProfile(
  defaults: ResolvedNotificationProfile,
  baselineSoundEnabled: boolean | undefined,
  override: RawNotificationProfileConfig | undefined,
): ResolvedNotificationProfile {
  const soundEnabled =
    readBoolean(override?.soundEnabled) ?? baselineSoundEnabled ?? defaults.soundEnabled
  const timeoutSeconds =
    readPositiveFiniteNumber(override?.timeoutSeconds) ?? defaults.timeoutSeconds
  const sound = readTrimmedString(override?.sound) ?? defaults.sound

  return soundEnabled ? { timeoutSeconds, soundEnabled, sound } : { timeoutSeconds, soundEnabled }
}

function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
  return isRecord(error) && error.code === "ENOENT"
}

async function readTextFile(path: string): Promise<string> {
  return readFileFromDisk(path, "utf8")
}

export function resolveConfigPath(homeDirectory = homedir()): string {
  return join(homeDirectory, ".config", "opencode", "opencode-iterm-notify.jsonc")
}

export function getDefaultNotificationProfiles(): ResolvedNotificationProfiles {
  return {
    done: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.done),
    error: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.error),
    permission: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.permission),
    question: cloneProfile(BUILTIN_NOTIFICATION_PROFILES.question),
  }
}

export function parseNotificationConfig(
  text: string,
  options: Pick<LoadNotificationProfilesOptions, "loadParser"> = {},
): RawNotificationConfig | undefined {
  const errors: NonNullable<Parameters<typeof parse>[1]> = []
  const parseJsonc = options.loadParser?.().parse ?? parse
  const parsed = parseJsonc(text, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  })

  if (errors.length > 0 || !isRecord(parsed)) return undefined

  return {
    defaults: readRawNotificationDefaultsConfig(parsed.defaults),
    done: readRawNotificationProfileConfig(parsed.done),
    error: readRawNotificationProfileConfig(parsed.error),
    permission: readRawNotificationProfileConfig(parsed.permission),
    question: readRawNotificationProfileConfig(parsed.question),
  }
}

export function resolveNotificationProfiles(
  config?: RawNotificationConfig,
): ResolvedNotificationProfiles {
  const defaults = getDefaultNotificationProfiles()
  const baselineSoundEnabled = readBoolean(config?.defaults?.soundEnabled)

  return {
    done: resolveProfile(defaults.done, baselineSoundEnabled, config?.done),
    error: resolveProfile(defaults.error, baselineSoundEnabled, config?.error),
    permission: resolveProfile(
      defaults.permission,
      baselineSoundEnabled,
      config?.permission,
    ),
    question: resolveProfile(
      defaults.question,
      baselineSoundEnabled,
      config?.question,
    ),
  }
}

export async function loadNotificationProfiles(
  options: LoadNotificationProfilesOptions = {},
): Promise<ResolvedNotificationProfiles> {
  const configPath = options.configPath ?? resolveConfigPath(options.homeDirectory)
  const readFile = options.readFile ?? readTextFile

  try {
    const rawConfig = parseNotificationConfig(await readFile(configPath), options)
    return resolveNotificationProfiles(rawConfig)
  } catch (error) {
    if (isMissingFileError(error)) return getDefaultNotificationProfiles()
    throw error
  }
}
