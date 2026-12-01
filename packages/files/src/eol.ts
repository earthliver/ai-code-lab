export type Eol = 'CRLF' | 'LF'

/** Преобладающий перевод строки и признак смешанных. Пустой/однострочный файл — по умолчанию. */
export function detectEol(text: string, fallback: Eol = 'CRLF'): { eol: Eol; mixed: boolean } {
  let crlf = 0
  let lf = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++
      else lf++
    }
  }
  if (crlf === 0 && lf === 0) return { eol: fallback, mixed: false }
  return { eol: crlf >= lf ? 'CRLF' : 'LF', mixed: crlf > 0 && lf > 0 }
}

/** Привести все переводы строк к одному виду. */
export function applyEol(text: string, eol: Eol): string {
  const lf = text.replace(/\r\n/g, '\n')
  return eol === 'CRLF' ? lf.replace(/\n/g, '\r\n') : lf
}
