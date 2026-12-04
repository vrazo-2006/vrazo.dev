// ---- LC2K pipeline simulator core ------------------------------------
// Pure logic, no DOM. The renderer in main.js only reads these states.
//
// Clocking rule (same as the project): step() reads ONLY from `state`
// and writes ONLY to `next`, so every pipeline register updates on the
// same clock edge.

export const NUMREGS = 8
export const OP = { add: 0, nor: 1, lw: 2, sw: 3, beq: 4, jalr: 5, halt: 6, noop: 7 }
export const NOOP = OP.noop << 22
const NAME = Object.keys(OP)

// ---- Instruction fields ----------------------------------------------
export const opcode = (i) => i >>> 22
export const field0 = (i) => (i >> 19) & 0x7 // regA
export const field1 = (i) => (i >> 16) & 0x7 // regB
export const field2 = (i) => i & 0xffff // dest (R-type) or offset (I-type)
export const signExtend = (n) => (n & 0x8000 ? n - 0x10000 : n)

// Human-readable form, used for stage labels and tooltips.
export function disassemble(i) {
  const op = opcode(i)
  const name = NAME[op] ?? '???'
  if (op === OP.halt || op === OP.noop) return name
  if (op === OP.add || op === OP.nor) return `${name} ${field0(i)} ${field1(i)} ${field2(i) & 7}`
  return `${name} ${field0(i)} ${field1(i)} ${signExtend(field2(i))}`
}

// Registers that hold `instr` as they flow down the pipe.
export const STAGES = ['IFID', 'IDEX', 'EXMEM', 'MEMWB', 'WBEND']

// ---- State -----------------------------------------------------------
export function initState(program) {
  return {
    pc: 0,
    cycles: 0,
    halted: false,
    instrMem: [...program],
    dataMem: [...program], // LC2K: both memories start as the same image
    reg: Array(NUMREGS).fill(0),
    IFID: { instr: NOOP, pcPlus1: 0 },
    IDEX: { instr: NOOP, pcPlus1: 0, valA: 0, valB: 0, offset: 0 },
    EXMEM: { instr: NOOP, branchTarget: 0, eq: false, aluResult: 0, valB: 0 },
    MEMWB: { instr: NOOP, writeData: 0 },
    WBEND: { instr: NOOP, writeData: 0 },
    // Annotations for the renderer (not real hardware): what the
    // hazard logic did this cycle, so the diagram can show it.
    events: {
      forwardA: null, // e.g. { from: 'EXMEM', reg: 3 }
      forwardB: null,
      stall: false,
      squash: false,
      branchTaken: false,
      regWrite: null, // register number written this cycle
      memWrite: null, // data memory address written this cycle
    },
  }
}

// ---- Hazard helpers --------------------------------------------------
// Register an instruction writes, or null if it writes none.
export function destReg(instr) {
  const op = opcode(instr)
  if (op === OP.add || op === OP.nor) return field2(instr) & 7
  if (op === OP.lw) return field1(instr)
  return null
}
// Registers an instruction reads (as regA / regB).
const readsA = (op) => op === OP.add || op === OP.nor || op === OP.lw || op === OP.sw || op === OP.beq
const readsB = (op) => op === OP.add || op === OP.nor || op === OP.sw || op === OP.beq

// ---- One clock cycle -------------------------------------------------
export function step(state) {
  if (state.halted) return state
  const next = structuredClone(state)
  const ev = (next.events = { forwardA: null, forwardB: null, stall: false, squash: false, branchTaken: false, regWrite: null, memWrite: null })

  // Stop once halt reaches MEM/WB (the project's halting rule). The cycle
  // count is not bumped, matching the project's "total of N cycles".
  if (opcode(state.MEMWB.instr) === OP.halt) {
    next.halted = true
    return next
  }
  next.cycles = state.cycles + 1

  // ---- IF -----------------------------------------------------------
  next.IFID.instr = state.instrMem[state.pc] ?? NOOP
  next.IFID.pcPlus1 = state.pc + 1
  next.pc = state.pc + 1

  // ---- ID -----------------------------------------------------------
  // Reads the register file as it was at the START of the cycle. There is
  // no internal forwarding, so a value being written back this same cycle
  // is NOT seen here; WB/END forwarding in EX covers that case.
  const idInstr = state.IFID.instr
  next.IDEX.instr = idInstr
  next.IDEX.pcPlus1 = state.IFID.pcPlus1
  next.IDEX.valA = state.reg[field0(idInstr)]
  next.IDEX.valB = state.reg[field1(idInstr)]
  next.IDEX.offset = signExtend(field2(idInstr))

  // lw-use hazard: the lw in EX won't have its data until the end of MEM,
  // too late to forward into this instruction's EX next cycle. Hold PC
  // and IF/ID for one cycle and send a bubble (noop) into ID/EX.
  const exInstr = state.IDEX.instr
  if (opcode(exInstr) === OP.lw) {
    const d = field1(exInstr)
    const op = opcode(idInstr)
    if ((readsA(op) && field0(idInstr) === d) || (readsB(op) && field1(idInstr) === d)) {
      next.pc = state.pc
      next.IFID = structuredClone(state.IFID)
      next.IDEX.instr = NOOP
      ev.stall = true
    }
  }

  // ---- EX -----------------------------------------------------------
  // Pick each operand: the newest in-flight value wins
  // (EX/MEM, then MEM/WB, then WB/END), else the value read in ID.
  const forward = (r, fallback) => {
    if (destReg(state.EXMEM.instr) === r && opcode(state.EXMEM.instr) !== OP.lw) return [state.EXMEM.aluResult, 'EXMEM']
    if (destReg(state.MEMWB.instr) === r) return [state.MEMWB.writeData, 'MEMWB']
    if (destReg(state.WBEND.instr) === r) return [state.WBEND.writeData, 'WBEND']
    return [fallback, null]
  }
  const exOp = opcode(exInstr)
  const [a, fromA] = readsA(exOp) ? forward(field0(exInstr), state.IDEX.valA) : [state.IDEX.valA, null]
  const [b, fromB] = readsB(exOp) ? forward(field1(exInstr), state.IDEX.valB) : [state.IDEX.valB, null]
  if (fromA) ev.forwardA = { from: fromA, reg: field0(exInstr), value: a }
  if (fromB) ev.forwardB = { from: fromB, reg: field1(exInstr), value: b }

  next.EXMEM.instr = exInstr
  next.EXMEM.branchTarget = state.IDEX.pcPlus1 + state.IDEX.offset
  next.EXMEM.eq = a === b
  next.EXMEM.valB = b
  if (exOp === OP.add) next.EXMEM.aluResult = (a + b) | 0
  else if (exOp === OP.nor) next.EXMEM.aluResult = ~(a | b)
  else if (exOp === OP.lw || exOp === OP.sw) next.EXMEM.aluResult = (a + state.IDEX.offset) | 0
  else next.EXMEM.aluResult = 0

  // ---- MEM ----------------------------------------------------------
  const memInstr = state.EXMEM.instr
  const memOp = opcode(memInstr)
  next.MEMWB.instr = memInstr
  if (memOp === OP.lw) next.MEMWB.writeData = state.dataMem[state.EXMEM.aluResult] ?? 0
  else if (memOp === OP.add || memOp === OP.nor) next.MEMWB.writeData = state.EXMEM.aluResult
  else next.MEMWB.writeData = 0
  if (memOp === OP.sw) {
    next.dataMem[state.EXMEM.aluResult] = state.EXMEM.valB
    ev.memWrite = state.EXMEM.aluResult
  }

  // Branch resolves here (predict not-taken). If taken, the three younger
  // instructions (now headed into IF/ID, ID/EX, EX/MEM) were wrong-path:
  // turn them into noops and fetch from the target next cycle.
  if (memOp === OP.beq && state.EXMEM.eq) {
    next.pc = state.EXMEM.branchTarget
    next.IFID.instr = NOOP
    next.IDEX.instr = NOOP
    next.EXMEM.instr = NOOP
    ev.branchTaken = true
    ev.squash = true
    ev.stall = false // the squash replaces whatever the stall held
  }

  // ---- WB -----------------------------------------------------------
  const wbInstr = state.MEMWB.instr
  next.WBEND.instr = wbInstr
  next.WBEND.writeData = state.MEMWB.writeData
  const d = destReg(wbInstr)
  if (d !== null) {
    next.reg[d] = state.MEMWB.writeData
    ev.regWrite = d
  }

  return next
}

// ---- Demo program ----------------------------------------------------
//        lw   0 1 five     r1 = 5
//        lw   0 2 three    r2 = 3
//        add  1 2 3        r3 = 8   (needs r2 straight from lw: stall)
//        nor  3 3 4        r4 = ~8  (needs r3: forward from EX/MEM)
//        sw   0 3 out      out = 8
//        halt
// five   .fill 5
// three  .fill 3
// out    .fill 0
export const DEMO = [8454150, 8519687, 655363, 5963780, 12779528, 25165824, 5, 3, 0]
