/** The companion packages of older releases, keyed to the package replacing each. */
const REPLACED_PACKAGES: Record<string, string> = {
  '@sinclair/typebox': 'typebox'
};

export type ReplacedPackage = {
  name: string;
  replacement: string;
};

/**
 * Selects the declared packages the framework replaced with another one.
 *
 * @param {Record<string, string>} declared - The project's dependencies and devDependencies.
 * @return {ReplacedPackage[]} The replaced packages, with the package to use instead.
 */
export function findReplacedPackages(
  declared: Record<string, string>
): ReplacedPackage[] {
  return Object.entries(REPLACED_PACKAGES)
    .filter(([name]) => name in declared)
    .map(([name, replacement]) => ({ name, replacement }));
}
