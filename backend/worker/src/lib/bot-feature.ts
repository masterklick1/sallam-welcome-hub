/** Bot API remains unavailable until an operator explicitly enables it. */
export function isBotRuntimeEnabled(value: string | undefined): boolean {
  return value === "true";
}
