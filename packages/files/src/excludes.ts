import picomatch from 'picomatch'

/** Матчер исключений проводника и индекса: glob по относительному пути и по имени. */
export function createExcluder(globs: string[]): (relPath: string) => boolean {
  if (!globs.length) return () => false
  const matchers = globs.map((g) => picomatch(g, { dot: true, nocase: true }))
  return (relPath: string) => {
    const p = relPath.replace(/\\/g, '/')
    return matchers.some((m) => m(p) || m(`${p}/`))
  }
}
