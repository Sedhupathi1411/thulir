/** First Node release that imports `.ts` files without a flag, which loading your seed file needs. */
const MIN_NODE = [22, 18] as const;

export function unsupportedNodeMessage(
  versions: Readonly<Record<string, string | undefined>>,
): string | undefined {
  // Bun and Deno report a Node version for compatibility but load TypeScript themselves
  if (versions.bun || versions.deno || !versions.node) return undefined;
  const [major = 0, minor = 0] = versions.node.split('.').map(Number);
  if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return undefined;
  return `The thulir CLI needs Node.js ${MIN_NODE.join('.')} or newer to load TypeScript files. You are running ${versions.node}.`;
}
