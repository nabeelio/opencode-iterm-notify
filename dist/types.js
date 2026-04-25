function normalizeRequestID(value) {
    if (typeof value !== "string")
        return undefined;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
}
export function getPermissionRequestID(source) {
    if (!source)
        return undefined;
    return normalizeRequestID(source.id ?? source.requestID ?? source.permissionID);
}
export function getQuestionRequestID(source) {
    if (!source)
        return undefined;
    return normalizeRequestID(source.id ?? source.requestID);
}
export function truncateTitle(value, max = 60) {
    if (typeof value !== "string" || value.length === 0)
        return undefined;
    if (value.length <= max)
        return value;
    return value.slice(0, max - 1) + "…";
}
