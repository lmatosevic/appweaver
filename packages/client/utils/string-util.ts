/** Returns a string with its first character in upper case, i.e. `Create` for `create`. */
export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
