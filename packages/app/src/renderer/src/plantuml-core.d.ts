// У @plantuml/core нет своих типов: только то, чем пользуется markdown/plantuml.ts.
declare module '@plantuml/core/plantuml.js' {
  export function renderToString(
    lines: string[],
    onSuccess: (svg: string) => void,
    onError: (message: string) => void,
    options?: { dark?: boolean; maxSvgSize?: number },
  ): void
}
declare module '@plantuml/core/viz-global.js'
declare module '@plantuml/core/themes.js'
