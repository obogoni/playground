/** `0.1.23` as numbers; anything after the three parts is ignored. */
function parts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** Whether `a` is a lower release than `b`; false when either cannot be read. */
export function isOlder(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)]
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i]
  }
  return false
}
