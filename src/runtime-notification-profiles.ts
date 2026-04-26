import {
  getDefaultNotificationProfiles,
  loadNotificationProfiles,
} from "./config.js"
import type {
  ResolvedNotificationProfile,
  ResolvedNotificationProfiles,
} from "./types.js"

interface LoadRuntimeNotificationProfilesOptions {
  getDefaultNotificationProfiles?: () => ResolvedNotificationProfiles
  loadNotificationProfiles?: () => Promise<unknown>
}

function isResolvedNotificationProfile(
  value: unknown,
): value is ResolvedNotificationProfile {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { timeoutSeconds?: unknown }).timeoutSeconds === "number" &&
    typeof (value as { soundEnabled?: unknown }).soundEnabled === "boolean" &&
    (
      (value as { sound?: unknown }).sound === undefined ||
      typeof (value as { sound?: unknown }).sound === "string"
    )
  )
}

function isResolvedNotificationProfiles(
  value: unknown,
): value is ResolvedNotificationProfiles {
  if (typeof value !== "object" || value === null) return false

  const profiles = value as Record<string, unknown>
  return (
    isResolvedNotificationProfile(profiles.done) &&
    isResolvedNotificationProfile(profiles.error) &&
    isResolvedNotificationProfile(profiles.permission) &&
    isResolvedNotificationProfile(profiles.question)
  )
}

export async function loadRuntimeNotificationProfiles(
  options: LoadRuntimeNotificationProfilesOptions = {},
): Promise<ResolvedNotificationProfiles> {
  const defaults =
    options.getDefaultNotificationProfiles?.() ?? getDefaultNotificationProfiles()
  const readProfiles = options.loadNotificationProfiles ?? loadNotificationProfiles

  try {
    const profiles = await readProfiles()
    return isResolvedNotificationProfiles(profiles) ? profiles : defaults
  } catch {
    return defaults
  }
}
