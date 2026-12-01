import { t } from '@efpat/shared/i18n'
import { basename, extOf } from './paths'

export type ViewKind = 'code' | 'markdown' | 'html' | 'image' | 'pdf'

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'])

export function viewKindOf(path: string): ViewKind {
  const ext = extOf(path)
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'pdf') return 'pdf'
  if (IMAGE.has(ext)) return 'image'
  return 'code'
}

/** Язык Monaco по имени файла. */
export function languageOf(path: string): string {
  const name = basename(path).toLowerCase()
  if (name === 'dockerfile') return 'dockerfile'
  if (name.endsWith('.env') || name.startsWith('.env')) return 'ini'
  const map: Record<string, string> = {
    py: 'python',
    pyw: 'python',
    java: 'java',
    kt: 'kotlin',
    kts: 'kotlin',
    cs: 'csharp',
    ts: 'typescript',
    tsx: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    jsonl: 'json',
    jsonc: 'json',
    yml: 'yaml',
    yaml: 'yaml',
    sql: 'sql',
    psql: 'pgsql',
    ps1: 'powershell',
    psm1: 'powershell',
    psd1: 'powershell',
    md: 'markdown',
    markdown: 'markdown',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    xml: 'xml',
    svg: 'xml',
    xaml: 'xml',
    csproj: 'xml',
    bat: 'bat',
    cmd: 'bat',
    sh: 'shell',
    bash: 'shell',
    ini: 'ini',
    toml: 'ini',
    cfg: 'ini',
    conf: 'ini',
    properties: 'ini',
  }
  return map[extOf(path)] ?? 'plaintext'
}

export const LANGUAGE_LABELS: Record<string, string> = {
  python: 'Python',
  java: 'Java',
  kotlin: 'Kotlin',
  csharp: 'C#',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  yaml: 'YAML',
  sql: 'SQL',
  pgsql: 'PostgreSQL',
  powershell: 'PowerShell',
  markdown: 'Markdown',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  xml: 'XML',
  bat: 'Batch',
  shell: 'Shell',
  ini: 'INI',
  dockerfile: 'Dockerfile',
  plaintext: t('Обычный текст'),
}

/** Значок codicon и цвет по типу файла. */
export function fileIcon(path: string): { icon: string; color?: string } {
  const ext = extOf(path)
  const name = basename(path).toLowerCase()
  if (name === 'claude.md' || name === 'agents.md') return { icon: 'sparkle', color: '#d97757' }
  if (name === 'package.json' || name === 'package-lock.json') return { icon: 'json', color: '#cbcb41' }
  if (name.startsWith('.git')) return { icon: 'source-control', color: '#e44d26' }
  const table: Record<string, { icon: string; color?: string }> = {
    md: { icon: 'markdown', color: '#519aba' },
    json: { icon: 'json', color: '#cbcb41' },
    jsonl: { icon: 'json', color: '#cbcb41' },
    py: { icon: 'file-code', color: '#3572a5' },
    java: { icon: 'file-code', color: '#cc3e44' },
    kt: { icon: 'file-code', color: '#a97bff' },
    cs: { icon: 'file-code', color: '#68217a' },
    ts: { icon: 'file-code', color: '#3178c6' },
    tsx: { icon: 'file-code', color: '#3178c6' },
    js: { icon: 'file-code', color: '#cbcb41' },
    mjs: { icon: 'file-code', color: '#cbcb41' },
    jsx: { icon: 'file-code', color: '#cbcb41' },
    html: { icon: 'file-code', color: '#e44d26' },
    htm: { icon: 'file-code', color: '#e44d26' },
    css: { icon: 'file-code', color: '#519aba' },
    sql: { icon: 'database', color: '#d8a657' },
    ps1: { icon: 'terminal-powershell', color: '#5391fe' },
    bat: { icon: 'terminal-cmd' },
    cmd: { icon: 'terminal-cmd' },
    sh: { icon: 'terminal-bash' },
    yml: { icon: 'file-code', color: '#a074c4' },
    yaml: { icon: 'file-code', color: '#a074c4' },
    xml: { icon: 'file-code', color: '#e37933' },
    pdf: { icon: 'file-pdf', color: '#cc3e44' },
    zip: { icon: 'file-zip' },
    '7z': { icon: 'file-zip' },
    xlsx: { icon: 'table', color: '#1d6f42' },
    csv: { icon: 'table', color: '#1d6f42' },
    docx: { icon: 'file', color: '#2b579a' },
    pptx: { icon: 'file', color: '#d24726' },
    txt: { icon: 'file-text' },
    log: { icon: 'output' },
  }
  if (table[ext]) return table[ext]!
  if (IMAGE.has(ext)) return { icon: 'file-media', color: '#a074c4' }
  return { icon: 'file' }
}
