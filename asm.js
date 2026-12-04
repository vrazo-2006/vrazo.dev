// ---- LC2K assembler --------------------------------------------------
// Turns LC2K assembly text into machine code for sim.js.
//
// Line format (same as the course):  [label] opcode field0 field1 field2 [comment]
// A line that starts with a space or tab has no label. Anything after the
// fields an opcode needs is treated as a comment, as is anything after `#`.

import { OP } from './sim.js'

const R_TYPE = ['add', 'nor'] // opcode regA regB dest
const I_TYPE = ['lw', 'sw', 'beq'] // opcode regA regB offset|label
const J_TYPE = ['jalr'] // opcode regA regB
const O_TYPE = ['halt', 'noop'] // opcode
const FIELDS = { add: 3, nor: 3, lw: 3, sw: 3, beq: 3, jalr: 2, halt: 0, noop: 0, '.fill': 1 }

export const DEMO_SOURCE = `\tlw\t0\t1\tfive\tr1 = 5
\tlw\t0\t2\tthree\tr2 = 3
\tadd\t1\t2\t3\tr3 = r1 + r2 (needs r2 from lw: stall)
\tnor\t3\t3\t4\tr4 = ~r3 (forward from EX/MEM)
\tsw\t0\t3\tout\tout = r3
\thalt
five\t.fill\t5
three\t.fill\t3
out\t.fill\t0
`

// Returns { program: number[], labels: {name: addr}, lines: string[], errors: string[] }.
// `lines[addr]` is the source text for that address, for tooltips/labels.
export function assemble(source) {
  const errors = []
  const rows = []

  // Pass 1: split lines, collect labels.
  const labels = {}
  source.split('\n').forEach((raw, i) => {
    const text = raw.replace(/#.*/, '')
    if (!text.trim()) return
    const tokens = text.trim().split(/\s+/)
    const hasLabel = !/^\s/.test(text)
    const label = hasLabel ? tokens.shift() : null
    const op = tokens[0]
    const lineNo = i + 1
    if (label) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,5}$/.test(label)) errors.push(`line ${lineNo}: bad label "${label}" (letter first, at most 6 chars)`)
      else if (label in labels) errors.push(`line ${lineNo}: duplicate label "${label}"`)
      else labels[label] = rows.length
    }
    if (!op) return errors.push(`line ${lineNo}: label with no instruction`)
    if (!(op in FIELDS)) return errors.push(`line ${lineNo}: unknown opcode "${op}"`)
    const args = tokens.slice(1, 1 + FIELDS[op])
    if (args.length < FIELDS[op]) return errors.push(`line ${lineNo}: "${op}" needs ${FIELDS[op]} field(s)`)
    rows.push({ op, args, lineNo, text: [op, ...args].join(' ') })
  })

  // Pass 2: encode.
  const reg = (s, lineNo) => {
    if (!/^[0-7]$/.test(s)) errors.push(`line ${lineNo}: register "${s}" must be 0-7`)
    return Number(s) & 7
  }
  const value = (s, lineNo) => {
    if (/^-?\d+$/.test(s)) return Number(s)
    if (s in labels) return labels[s]
    errors.push(`line ${lineNo}: undefined label "${s}"`)
    return 0
  }

  const program = rows.map(({ op, args, lineNo }, addr) => {
    if (op === '.fill') return value(args[0], lineNo) | 0
    const code = OP[op] << 22
    if (O_TYPE.includes(op)) return code
    const a = reg(args[0], lineNo) << 19
    const b = reg(args[1], lineNo) << 16
    if (J_TYPE.includes(op)) return code | a | b
    if (R_TYPE.includes(op)) return code | a | b | reg(args[2], lineNo)
    // I-type: a beq label is PC-relative; lw/sw labels are absolute.
    let off = value(args[2], lineNo)
    if (op === 'beq' && !/^-?\d+$/.test(args[2])) off -= addr + 1
    if (off < -32768 || off > 32767) errors.push(`line ${lineNo}: offset ${off} out of 16-bit range`)
    return code | a | b | (off & 0xffff)
  })

  errors.sort((x, y) => Number(x.match(/\d+/)) - Number(y.match(/\d+/)))
  if (!program.length) errors.push('program is empty')
  return { program, labels, lines: rows.map((r) => r.text), errors }
}
