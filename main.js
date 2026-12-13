import { setupView } from './pipeline-view.js'
import { initState, step, disassemble, opcode, STAGES, OP } from './sim.js'
import { assemble, DEMO_SOURCE } from './asm.js'

// ---- Resume accordion -------------------------------------------------
// Desktop: sections sit side by side as thin vertical tabs; clicking one
// slides it open sideways and closes the others. The block is a fixed
// window filling the screen (CSS), and the open section scrolls inside
// it, so the page itself never scrolls. Phones: the CSS stacks the tabs as rows that unfold
// downward, and a second tap folds an open section shut.

const phone = window.matchMedia('(max-width: 600px)')
const acc = document.getElementById('resume')
const panels = Array.from(acc.querySelectorAll('.panel'))

function fit() {
  if (phone.matches) return
  // Width of an open section = block width minus every tab strip.
  const tabW = panels[0].querySelector('.tab').offsetWidth
  acc.style.setProperty('--open-w', `${Math.max(200, acc.clientWidth - tabW * panels.length)}px`)
}

for (const panel of panels) {
  panel.querySelector('.tab').addEventListener('click', () => {
    const wasOpen = panel.classList.contains('open')
    for (const p of panels) {
      // On desktop one section is always open; on phones they can all fold.
      const open = p === panel ? !(phone.matches && wasOpen) : false
      p.classList.toggle('open', open)
      const tab = p.querySelector('.tab')
      tab.setAttribute('aria-expanded', String(open))
      tab.querySelector('.tab-mark').textContent = open ? '-' : '+'
    }
    fit()
  })
}

fit()
window.addEventListener('resize', fit)

// ---- LC2K diagram popup ----------------------------------------------
// The footer button toggles a modal dialog; Esc, [x], or a click on the
// backdrop also closes it.
const diagram = document.getElementById('lc2k')
const diagramToggle = document.getElementById('lc2k-toggle')

diagramToggle.addEventListener('click', () => {
  if (diagram.open) diagram.close()
  else {
    diagram.showModal()
    diagramToggle.setAttribute('aria-expanded', 'true')
  }
})
diagram.querySelector('.diagram-close').addEventListener('click', () => diagram.close())
diagram.addEventListener('click', (e) => {
  if (e.target === diagram) diagram.close()
})
diagram.addEventListener('close', () => diagramToggle.setAttribute('aria-expanded', 'false'))
phone.addEventListener('change', fit)
document.fonts.ready.then(fit)

// ---- LC2K simulator view ---------------------------------------------
// sim.js computes states; this section only draws them. `history` keeps
// every state, so [< back] is just moving a cursor. Register and memory
// changes are found by comparing each state with the one before it, so
// tracking works no matter how the stage logic in sim.js is written.

const SVG_NS = 'http://www.w3.org/2000/svg'
const svg = diagram.querySelector('svg.lc2k')
setupView(diagram, svg)
const cycleLabel = diagram.querySelector('.sim-cycle')
const runButton = diagram.querySelector('[data-sim="run"]')
const codeBox = diagram.querySelector('.sim-code textarea')
const codeStatus = diagram.querySelector('.sim-status')
const regBody = diagram.querySelector('.sim-regs tbody')
const memBody = diagram.querySelector('.sim-memtab tbody')
const logList = diagram.querySelector('.sim-log')

// Where each live value sits: [path into the state, x, y]. The x/y line
// up under the existing field labels in the pipeline registers.
const BINDS = [
  ['pc', 69, 375],
  ['IFID.pcPlus1', 207.5, 265],
  ['IDEX.pcPlus1', 454.5, 247],
  ['IDEX.valA', 454.5, 327],
  ['IDEX.valB', 454.5, 389],
  ['IDEX.offset', 454.5, 441],
  ['IDEX.instr', 454.5, 522],
  ['EXMEM.branchTarget', 652.5, 216],
  ['EXMEM.eq', 652.5, 296],
  ['EXMEM.aluResult', 652.5, 376],
  ['EXMEM.valB', 652.5, 470],
  ['EXMEM.instr', 652.5, 522],
  ['MEMWB.writeData', 909.5, 276],
  ['MEMWB.instr', 909.5, 522],
  ['WBEND.writeData', 1082.5, 276],
  ['WBEND.instr', 1082.5, 522],
  ...[263, 288.5, 314, 339.5, 365, 390.5, 416, 441.5].map((y, r) => [`reg.${r}`, 391.5, y]),
]

// Stage name, centre x, and which register holds the instruction that
// is *in* that stage this cycle (IF reads straight from instruction memory).
const STAGE_LABELS = [
  ['IF', 100, null],
  ['ID', 331, 'IFID'],
  ['EX', 553, 'IDEX'],
  ['MEM', 781, 'EXMEM'],
  ['WB', 996, 'MEMWB'],
]

const OP_COLOR = ['#5fa8ff', '#5fd0c2', '#e6c877', '#e2603f', '#d66bf0', '#c9765a', '#ff6b8a', '#4a4b50']
const bars = Array.from(svg.querySelectorAll('.bar rect')) // IF/ID .. WB/End, same order as STAGES

const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj)
const short = (path, v) => (path.endsWith('instr') ? disassemble(v).split(' ')[0] : typeof v === 'boolean' ? (v ? 'T' : 'F') : String(v))

function text(parent, x, y, cls) {
  const t = document.createElementNS(SVG_NS, 'text')
  t.setAttribute('x', x)
  t.setAttribute('y', y)
  if (cls) t.setAttribute('class', cls)
  parent.appendChild(t)
  return t
}

function cell(tag, content, cls) {
  const c = document.createElement(tag)
  c.textContent = content
  if (cls) c.className = cls
  return c
}

const valNodes = BINDS.map(([path, x, y]) => [path, text(svg.querySelector('.sim-val'), x, y)])
const stageNodes = STAGE_LABELS.map(([name, x]) => [name, text(svg.querySelector('.sim-stage'), x, 46)])

// Hazard badges, written into the free space at the top of each stage.
const eventGroup = svg.querySelector('.sim-event')
const ev = {
  stall: text(eventGroup, 331, 104, 'ev-stall'),
  stall2: text(eventGroup, 331, 120, 'ev-stall ev-sub'),
  fwdA: text(eventGroup, 553.5, 104, 'ev-fwd'),
  fwdB: text(eventGroup, 553.5, 120, 'ev-fwd'),
  squash: text(eventGroup, 781, 104, 'ev-squash'),
  squash2: text(eventGroup, 781, 120, 'ev-squash ev-sub'),
}

// Events of the clock edge after state i (computed once, then cached).
function upcoming(i) {
  if (history[i].halted) return null
  if (i === history.length - 1) {
    const next = step(history[i])
    changes.push(diff(history[i], next))
    history.push(next)
  }
  return history[i + 1].events
}
const FWD_NAME = { EXMEM: 'EX/MEM', MEMWB: 'MEM/WB', WBEND: 'WB/END' }

// ---- Program loading -------------------------------------------------
let prog = assemble(DEMO_SOURCE)
let addrLabel = {} // addr -> label name, for the memory table
let history, changes, cursor
let timer = null

function load(source) {
  const result = assemble(source)
  if (result.errors.length) {
    codeStatus.textContent = result.errors.join('\n')
    codeStatus.classList.add('error')
    return false
  }
  prog = result
  addrLabel = Object.fromEntries(Object.entries(prog.labels).map(([name, addr]) => [addr, name]))
  codeStatus.textContent = `loaded ${prog.program.length} words`
  codeStatus.classList.remove('error')
  restart()
  return true
}

function restart() {
  stop()
  history = [initState(prog.program)]
  changes = [[]] // changes[i] = what cycle i changed
  cursor = 0
  render()
}

// Every register / memory write: values that differ, plus writes the
// pipeline reported that stored the same value (e.g. 0 over 0).
function diff(a, b) {
  const out = []
  b.reg.forEach((v, i) => { if (a.reg[i] !== v) out.push({ kind: 'reg', at: i, from: a.reg[i], to: v }) })
  b.dataMem.forEach((v, i) => { if (a.dataMem[i] !== v) out.push({ kind: 'mem', at: i, from: a.dataMem[i] ?? 0, to: v }) })
  const { regWrite: r, memWrite: m } = b.events ?? {}
  if (r != null && !out.some((c) => c.kind === 'reg' && c.at === r)) out.push({ kind: 'reg', at: r, from: a.reg[r], to: b.reg[r] })
  if (m != null && !out.some((c) => c.kind === 'mem' && c.at === m)) out.push({ kind: 'mem', at: m, from: a.dataMem[m] ?? 0, to: b.dataMem[m] })
  return out
}

// ---- Drawing ---------------------------------------------------------
function render() {
  const s = history[cursor]
  const prev = history[cursor - 1]
  const now = changes[cursor]

  // Totals for everything up to the current cycle.
  const regStats = Array.from({ length: 8 }, () => ({ writes: 0, last: null, from: null }))
  const memStats = {}
  const log = []
  for (let c = 1; c <= cursor; c++) {
    for (const ch of changes[c]) {
      const stat = ch.kind === 'reg' ? regStats[ch.at] : (memStats[ch.at] ??= { writes: 0 })
      stat.writes++
      stat.last = c
      stat.from = ch.from
      log.push({ cycle: c, ...ch })
    }
  }

  // Datapath values
  for (const [path, node] of valNodes) {
    const v = get(s, path)
    node.textContent = short(path, v)
    node.classList.toggle('changed', !!prev && get(prev, path) !== v)
    node.classList.remove('written')
  }
  for (const ch of now) if (ch.kind === 'reg') valNodes.find(([p]) => p === `reg.${ch.at}`)[1].classList.add('written')

  for (const [i, [name, , reg]] of STAGE_LABELS.entries()) {
    const instr = reg ? s[reg].instr : s.instrMem[s.pc]
    const node = stageNodes[i][1]
    node.textContent = instr == null ? `${name}: -` : `${name}: ${disassemble(instr)}`
    node.classList.toggle('bubble', instr == null || opcode(instr) === OP.noop)
  }

  // Hazards: badges describe what happens DURING this cycle (i.e. on
  // the next clock edge), so they line up with the stage labels: the
  // forward badge sits over EX while the instruction using it is in EX.
  const e = upcoming(cursor)
  ev.stall.textContent = e?.stall ? 'STALL: lw-use hazard' : ''
  ev.stall2.textContent = e?.stall ? 'hold IF/ID, bubble -> ID/EX' : ''
  ev.fwdA.textContent = e?.forwardA ? `fwd A: r${e.forwardA.reg}=${e.forwardA.value} <- ${FWD_NAME[e.forwardA.from]}` : ''
  ev.fwdB.textContent = e?.forwardB ? `fwd B: r${e.forwardB.reg}=${e.forwardB.value} <- ${FWD_NAME[e.forwardB.from]}` : ''
  ev.squash.textContent = e?.squash ? 'beq taken: squash 3' : ''
  ev.squash2.textContent = e?.squash ? 'PC <- target' : ''
  bars[0].classList.toggle('stalled', !!e?.stall)
  for (const reg of ['EXMEM', 'MEMWB', 'WBEND']) {
    const node = valNodes.find(([p]) => p === (reg === 'EXMEM' ? 'EXMEM.aluResult' : `${reg}.writeData`))[1]
    node.classList.toggle('fwd', e?.forwardA?.from === reg || e?.forwardB?.from === reg)
  }

  // Tint each pipeline register by the opcode it holds.
  STAGES.forEach((reg, i) => bars[i].style.setProperty('--tint', OP_COLOR[opcode(s[reg].instr)]))

  // Register table
  regBody.replaceChildren(...s.reg.map((v, r) => {
    const st = regStats[r]
    const tr = document.createElement('tr')
    tr.append(cell('th', `r${r}`), cell('td', v), cell('td', st.writes ? st.from : '-'), cell('td', st.writes || '-'), cell('td', st.last ?? '-'))
    if (st.writes) tr.classList.add('touched')
    if (now.some((ch) => ch.kind === 'reg' && ch.at === r)) tr.classList.add('written')
    return tr
  }))

  // Memory table
  memBody.replaceChildren(...s.dataMem.map((v, addr) => {
    const st = memStats[addr]
    const tr = document.createElement('tr')
    tr.append(
      cell('th', addr),
      cell('td', addrLabel[addr] ?? '', 'lbl'),
      cell('td', v),
      cell('td', st ? `${st.writes}x, c${st.last}` : '-'),
      cell('td', prog.lines[addr] ?? '', 'src'),
    )
    if (addr === s.pc) tr.classList.add('pc')
    if (st) tr.classList.add('touched')
    if (now.some((ch) => ch.kind === 'mem' && ch.at === addr)) tr.classList.add('written')
    return tr
  }))

  // Change log, newest first
  logList.replaceChildren(...(log.length ? log.reverse().map((ch) => {
    const name = ch.kind === 'reg' ? `r${ch.at}` : `mem[${ch.at}]${addrLabel[ch.at] ? ` (${addrLabel[ch.at]})` : ''}`
    return cell('li', `c${ch.cycle}  ${name}: ${ch.from} -> ${ch.to}`, ch.cycle === cursor ? 'written' : '')
  }) : [cell('li', 'no writes yet', 'empty')]))

  cycleLabel.textContent = `cycle ${s.cycles}${s.halted ? ' - halted' : ''}`
}

// ---- Controls --------------------------------------------------------
function forward() {
  if (cursor === history.length - 1) {
    if (history[cursor].halted) return false
    const next = step(history[cursor])
    changes.push(diff(history[cursor], next))
    history.push(next)
  }
  cursor++
  render()
  return true
}

function stop() {
  clearInterval(timer)
  timer = null
  runButton.textContent = '[run]'
}

const actions = {
  step: () => { stop(); forward() },
  back: () => { stop(); if (cursor > 0) { cursor--; render() } },
  reset: restart,
  run: () => {
    if (timer) return stop()
    runButton.textContent = '[pause]'
    timer = setInterval(() => { if (!forward()) stop() }, 700)
  },
  load: () => load(codeBox.value),
  demo: () => { codeBox.value = DEMO_SOURCE; load(DEMO_SOURCE) },
}

diagram.addEventListener('click', (e) => {
  const act = e.target.closest('[data-sim]')?.dataset.sim
  if (act) actions[act]()
})
diagram.addEventListener('keydown', (e) => {
  if (e.target.closest('input')) return
  if (e.target.closest('textarea')) {
    // Ctrl/Cmd+Enter assembles and loads from the code box.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) actions.load()
    return
  }
  if (e.key === 'ArrowRight') actions.step()
  if (e.key === 'ArrowLeft') actions.back()
})
// Tab in the code box inserts a tab instead of leaving it (LC2K uses tabs).
codeBox.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.shiftKey) return
  e.preventDefault()
  codeBox.setRangeText('\t', codeBox.selectionStart, codeBox.selectionEnd, 'end')
})
diagram.addEventListener('close', stop)

codeBox.value = DEMO_SOURCE
load(DEMO_SOURCE)
