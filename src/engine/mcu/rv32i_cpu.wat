(module
  ;; Imported host callback for UART serial output (MMIO 0x40000088)
  (import "env" "uart_putc" (func $uart_putc (param i32)))

  ;; 2 pages = 128 KB linear memory:
  ;; 0x00000..0x0FFFF: 64 KB Guest RV32IM RAM / Program ROM
  ;; 0x10000..0x1007C: x0..x31 registers (32 x i32)
  ;; 0x10080: PC (i32)
  ;; 0x10084: halted (i32: 0=running, 1=halted, 2=illegal opcode)
  ;; 0x10088: cycles (i64)
  ;; 0x10090: clock_hz (i32)
  ;; 0x10094: cycles per PWM phase step (reset value 4)
  ;; 0x10100..0x104FF: MMIO registers (mapped from 0x40000000..0x400003FF)
  ;;   +0x000 GPIO bank 0 (DIR, OUT, IN, PULLUP, PWM_EN, EFF_OUT)   +0x100 PWM duty, one word per pin (0..95)
  ;;   +0x320 GPIO bank 1 (pins 32..63)   +0x340 GPIO bank 2 (pins 64..95)   +0x280 ADC channels 0..15 (wide boards)
  (memory (export "memory") 2)

  ;; Helper: read register r (x0 always 0)
  (func $get_reg (param $r i32) (result i32)
    (if (result i32) (i32.eqz (local.get $r))
      (then (i32.const 0))
      (else
        (i32.load (i32.add (i32.const 0x10000) (i32.shl (local.get $r) (i32.const 2))))
      )
    )
  )

  ;; Helper: write register r (writes to x0 are ignored)
  (func $set_reg (param $r i32) (param $val i32)
    (if (i32.ne (local.get $r) (i32.const 0))
      (then
        (i32.store
          (i32.add (i32.const 0x10000) (i32.shl (local.get $r) (i32.const 2)))
          (local.get $val)
        )
      )
    )
  )

  ;; Helper: read 32-bit word from RAM or MMIO
  (func $mem_read32 (param $addr i32) (result i32)
    (local $offset i32)
    (local $cyc i64)
    (local $hz i64)
    ;; Check MMIO range 0x40000000 .. 0x400000FF
    (if (i32.eq (i32.and (local.get $addr) (i32.const 0xFFFFFC00)) (i32.const 0x40000000))
      (then
        (local.set $offset (i32.and (local.get $addr) (i32.const 0x3FF)))
        ;; 0x80: MILLIS
        (if (i32.eq (local.get $offset) (i32.const 0x80))
          (then
            (local.set $cyc (i64.load (i32.const 0x10088)))
            (local.set $hz (i64.extend_i32_u (i32.load (i32.const 0x10090))))
            (if (i64.eqz (local.get $hz))
              (then (local.set $hz (i64.const 1000000)))
            )
            (return (i32.wrap_i64 (i64.div_u (i64.mul (local.get $cyc) (i64.const 1000)) (local.get $hz))))
          )
        )
        ;; 0x84: MICROS
        (if (i32.eq (local.get $offset) (i32.const 0x84))
          (then
            (local.set $cyc (i64.load (i32.const 0x10088)))
            (local.set $hz (i64.extend_i32_u (i32.load (i32.const 0x10090))))
            (if (i64.eqz (local.get $hz))
              (then (local.set $hz (i64.const 1000000)))
            )
            (return (i32.wrap_i64 (i64.div_u (i64.mul (local.get $cyc) (i64.const 1000000)) (local.get $hz))))
          )
        )
        (return (i32.load (i32.add (i32.const 0x10100) (local.get $offset))))
      )
    )
    ;; Guest RAM wrapped cleanly to 64KB
    (i32.load (i32.and (local.get $addr) (i32.const 0xFFFC)))
  )

  ;; Helper: write 32-bit word to RAM or MMIO
  (func $mem_write32 (param $addr i32) (param $val i32)
    (local $offset i32)
    (if (i32.eq (i32.and (local.get $addr) (i32.const 0xFFFFFC00)) (i32.const 0x40000000))
      (then
        (local.set $offset (i32.and (local.get $addr) (i32.const 0x3FF)))
        ;; 0x88: UART_TX
        (if (i32.eq (local.get $offset) (i32.const 0x88))
          (then
            (call $uart_putc (i32.and (local.get $val) (i32.const 0xFF)))
            (return)
          )
        )
        (i32.store (i32.add (i32.const 0x10100) (local.get $offset)) (local.get $val))
        (return)
      )
    )
    (i32.store (i32.and (local.get $addr) (i32.const 0xFFFC)) (local.get $val))
  )

  ;; Reset CPU state (preserves guest ROM/RAM at 0x00000..0x0FFFF)
  (func (export "reset_cpu") (param $clock_hz i32)
    (local $i i32)
    (local.set $i (i32.const 0))
    (loop $clr_regs
      (i32.store (i32.add (i32.const 0x10000) (i32.shl (local.get $i) (i32.const 2))) (i32.const 0))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $clr_regs (i32.lt_u (local.get $i) (i32.const 32)))
    )
    ;; Initialize stack pointer x2 (sp) = 0xFFFC
    (i32.store (i32.const 0x10008) (i32.const 0xFFFC))
    ;; PC = 0, halted = 0, cycles = 0
    (i32.store (i32.const 0x10080) (i32.const 0))
    (i32.store (i32.const 0x10084) (i32.const 0))
    (i64.store (i32.const 0x10088) (i64.const 0))
    (i32.store (i32.const 0x10090) (local.get $clock_hz))
    (i32.store (i32.const 0x10094) (i32.const 4))
    ;; Clear MMIO block 0x10100..0x104FF
    (local.set $i (i32.const 0))
    (loop $clr_mmio
      (i32.store (i32.add (i32.const 0x10100) (local.get $i)) (i32.const 0))
      (local.set $i (i32.add (local.get $i) (i32.const 4)))
      (br_if $clr_mmio (i32.lt_u (local.get $i) (i32.const 1024)))
    )
  )

;; Update effective GPIO output of one 32-pin bank, combining GPIO_OUT and the PWM duty comparators
  (func $update_pwm_bank (param $base i32) (param $duty_base i32) (param $phase i32)
    (local $pwm_en i32)
    (local $eff i32)
    (local $pin i32)
    (local $duty i32)
    (local $bit i32)

    (local.set $pwm_en (i32.load (i32.add (local.get $base) (i32.const 0x10))))
    (local.set $eff (i32.load (i32.add (local.get $base) (i32.const 4))))

    (if (i32.ne (local.get $pwm_en) (i32.const 0))
      (then
        (local.set $pin (i32.const 0))
        (loop $pwm_loop
          (local.set $bit (i32.shl (i32.const 1) (local.get $pin)))
          (if (i32.ne (i32.and (local.get $pwm_en) (local.get $bit)) (i32.const 0))
            (then
              (local.set $duty (i32.load (i32.add (local.get $duty_base) (i32.shl (local.get $pin) (i32.const 2)))))
              (if (i32.ge_s (local.get $duty) (i32.const 255))
                (then (local.set $eff (i32.or (local.get $eff) (local.get $bit))))
                (else
                  (if (i32.le_s (local.get $duty) (i32.const 0))
                    (then (local.set $eff (i32.and (local.get $eff) (i32.xor (local.get $bit) (i32.const -1)))))
                    (else
                      (if (i32.lt_s (local.get $phase) (local.get $duty))
                        (then (local.set $eff (i32.or (local.get $eff) (local.get $bit))))
                        (else (local.set $eff (i32.and (local.get $eff) (i32.xor (local.get $bit) (i32.const -1)))))
                      )
                    )
                  )
                )
              )
            )
          )
          (local.set $pin (i32.add (local.get $pin) (i32.const 1)))
          (br_if $pwm_loop (i32.lt_u (local.get $pin) (i32.const 32)))
        )
      )
    )
    (i32.store (i32.add (local.get $base) (i32.const 0x14)) (local.get $eff))
  )

  (func $update_pwm_outputs
    (local $phase i32)
    ;; 8-bit PWM phase: cycles / divider (divider 4 gives ~976 Hz at 1 MHz)
    (local.set $phase
      (i32.and
        (i32.wrap_i64 (i64.div_u (i64.load (i32.const 0x10088)) (i64.extend_i32_u (i32.load (i32.const 0x10094)))))
        (i32.const 0xFF)
      )
    )
    (call $update_pwm_bank (i32.const 0x10100) (i32.const 0x10200) (local.get $phase))
    (call $update_pwm_bank (i32.const 0x10420) (i32.const 0x10280) (local.get $phase))
    (call $update_pwm_bank (i32.const 0x10440) (i32.const 0x10300) (local.get $phase))
  )

  ;; Execute up to $max_cycles RV32IM instructions in WebAssembly.
  ;; Returns cycles actually executed.
  (func (export "step_cycles") (param $max_cycles i32) (result i32)
    (local $executed i32)
    (local $pc i32)
    (local $next_pc i32)
    (local $inst i32)
    (local $opcode i32)
    (local $rd i32)
    (local $funct3 i32)
    (local $rs1 i32)
    (local $rs2 i32)
    (local $funct7 i32)
    (local $v1 i32)
    (local $v2 i32)
    (local $imm i32)
    (local $addr i32)
    (local $res i32)
    (local $take_branch i32)

    (if (i32.ne (i32.load (i32.const 0x10084)) (i32.const 0))
      (then
        (call $update_pwm_outputs)
        (return (i32.const 0))
      )
    )

    (local.set $pc (i32.load (i32.const 0x10080)))
    (local.set $executed (i32.const 0))

    (block $done
      (loop $cpu_loop
        (br_if $done (i32.ge_s (local.get $executed) (local.get $max_cycles)))

        (local.set $inst (i32.load (i32.and (local.get $pc) (i32.const 0xFFFC))))
        (local.set $next_pc (i32.add (local.get $pc) (i32.const 4)))
        (local.set $opcode (i32.and (local.get $inst) (i32.const 0x7F)))
        (local.set $rd (i32.and (i32.shr_u (local.get $inst) (i32.const 7)) (i32.const 31)))
        (local.set $funct3 (i32.and (i32.shr_u (local.get $inst) (i32.const 12)) (i32.const 7)))
        (local.set $rs1 (i32.and (i32.shr_u (local.get $inst) (i32.const 15)) (i32.const 31)))
        (local.set $rs2 (i32.and (i32.shr_u (local.get $inst) (i32.const 20)) (i32.const 31)))
        (local.set $funct7 (i32.shr_u (local.get $inst) (i32.const 25)))

        (block $next_inst
          ;; 0x37: LUI
          (if (i32.eq (local.get $opcode) (i32.const 0x37))
            (then
              (call $set_reg (local.get $rd) (i32.and (local.get $inst) (i32.const 0xFFFFF000)))
              (br $next_inst)
            )
          )

          ;; 0x17: AUIPC
          (if (i32.eq (local.get $opcode) (i32.const 0x17))
            (then
              (call $set_reg (local.get $rd)
                (i32.add (local.get $pc) (i32.and (local.get $inst) (i32.const 0xFFFFF000)))
              )
              (br $next_inst)
            )
          )

          ;; 0x6F: JAL
          (if (i32.eq (local.get $opcode) (i32.const 0x6F))
            (then
              (local.set $imm
                (i32.or
                  (i32.or
                    (i32.shl (i32.shr_s (local.get $inst) (i32.const 31)) (i32.const 20))
                    (i32.and (local.get $inst) (i32.const 0x000FF000))
                  )
                  (i32.or
                    (i32.shl (i32.and (i32.shr_u (local.get $inst) (i32.const 20)) (i32.const 1)) (i32.const 11))
                    (i32.shl (i32.and (i32.shr_u (local.get $inst) (i32.const 21)) (i32.const 0x3FF)) (i32.const 1))
                  )
                )
              )
              (call $set_reg (local.get $rd) (local.get $next_pc))
              (local.set $next_pc (i32.add (local.get $pc) (local.get $imm)))
              (br $next_inst)
            )
          )

          ;; 0x67: JALR
          (if (i32.eq (local.get $opcode) (i32.const 0x67))
            (then
              (local.set $imm (i32.shr_s (local.get $inst) (i32.const 20)))
              (local.set $v1 (call $get_reg (local.get $rs1)))
              (call $set_reg (local.get $rd) (local.get $next_pc))
              (local.set $next_pc (i32.and (i32.add (local.get $v1) (local.get $imm)) (i32.const -2)))
              (br $next_inst)
            )
          )

          ;; 0x63: BRANCH (BEQ, BNE, BLT, BGE, BLTU, BGEU)
          (if (i32.eq (local.get $opcode) (i32.const 0x63))
            (then
              (local.set $v1 (call $get_reg (local.get $rs1)))
              (local.set $v2 (call $get_reg (local.get $rs2)))
              (local.set $take_branch (i32.const 0))
              (if (i32.eq (local.get $funct3) (i32.const 0)) (then (local.set $take_branch (i32.eq (local.get $v1) (local.get $v2)))))
              (if (i32.eq (local.get $funct3) (i32.const 1)) (then (local.set $take_branch (i32.ne (local.get $v1) (local.get $v2)))))
              (if (i32.eq (local.get $funct3) (i32.const 4)) (then (local.set $take_branch (i32.lt_s (local.get $v1) (local.get $v2)))))
              (if (i32.eq (local.get $funct3) (i32.const 5)) (then (local.set $take_branch (i32.ge_s (local.get $v1) (local.get $v2)))))
              (if (i32.eq (local.get $funct3) (i32.const 6)) (then (local.set $take_branch (i32.lt_u (local.get $v1) (local.get $v2)))))
              (if (i32.eq (local.get $funct3) (i32.const 7)) (then (local.set $take_branch (i32.ge_u (local.get $v1) (local.get $v2)))))
              (if (local.get $take_branch)
                (then
                  (local.set $imm
                    (i32.or
                      (i32.or
                        (i32.shl (i32.shr_s (local.get $inst) (i32.const 31)) (i32.const 12))
                        (i32.shl (i32.and (i32.shr_u (local.get $inst) (i32.const 7)) (i32.const 1)) (i32.const 11))
                      )
                      (i32.or
                        (i32.shl (i32.and (i32.shr_u (local.get $inst) (i32.const 25)) (i32.const 0x3F)) (i32.const 5))
                        (i32.shl (i32.and (i32.shr_u (local.get $inst) (i32.const 8)) (i32.const 0xF)) (i32.const 1))
                      )
                    )
                  )
                  (local.set $next_pc (i32.add (local.get $pc) (local.get $imm)))
                )
              )
              (br $next_inst)
            )
          )

          ;; 0x03: LOAD (LB, LH, LW, LBU, LHU)
          (if (i32.eq (local.get $opcode) (i32.const 0x03))
            (then
              (local.set $imm (i32.shr_s (local.get $inst) (i32.const 20)))
              (local.set $addr (i32.add (call $get_reg (local.get $rs1)) (local.get $imm)))
              (if (i32.eq (local.get $funct3) (i32.const 2))
                (then (local.set $res (call $mem_read32 (local.get $addr))))
                (else
                  ;; Sub-word load from Guest RAM
                  (local.set $addr (i32.and (local.get $addr) (i32.const 0xFFFF)))
                  (if (i32.eq (local.get $funct3) (i32.const 0)) (then (local.set $res (i32.load8_s (local.get $addr)))))
                  (if (i32.eq (local.get $funct3) (i32.const 1)) (then (local.set $res (i32.load16_s (local.get $addr)))))
                  (if (i32.eq (local.get $funct3) (i32.const 4)) (then (local.set $res (i32.load8_u (local.get $addr)))))
                  (if (i32.eq (local.get $funct3) (i32.const 5)) (then (local.set $res (i32.load16_u (local.get $addr)))))
                )
              )
              (call $set_reg (local.get $rd) (local.get $res))
              (br $next_inst)
            )
          )

          ;; 0x23: STORE (SB, SH, SW)
          (if (i32.eq (local.get $opcode) (i32.const 0x23))
            (then
              (local.set $imm
                (i32.or
                  (i32.shl (i32.shr_s (local.get $inst) (i32.const 25)) (i32.const 5))
                  (i32.and (i32.shr_u (local.get $inst) (i32.const 7)) (i32.const 0x1F))
                )
              )
              (local.set $addr (i32.add (call $get_reg (local.get $rs1)) (local.get $imm)))
              (local.set $v2 (call $get_reg (local.get $rs2)))
              (if (i32.eq (local.get $funct3) (i32.const 2))
                (then (call $mem_write32 (local.get $addr) (local.get $v2)))
                (else
                  (local.set $addr (i32.and (local.get $addr) (i32.const 0xFFFF)))
                  (if (i32.eq (local.get $funct3) (i32.const 0)) (then (i32.store8 (local.get $addr) (local.get $v2))))
                  (if (i32.eq (local.get $funct3) (i32.const 1)) (then (i32.store16 (local.get $addr) (local.get $v2))))
                )
              )
              (br $next_inst)
            )
          )

          ;; 0x13: OP-IMM (ADDI, SLTI, SLTIU, XORI, ORI, ANDI, SLLI, SRLI, SRAI)
          (if (i32.eq (local.get $opcode) (i32.const 0x13))
            (then
              (local.set $v1 (call $get_reg (local.get $rs1)))
              (local.set $imm (i32.shr_s (local.get $inst) (i32.const 20)))
              (if (i32.eq (local.get $funct3) (i32.const 0)) (then (local.set $res (i32.add (local.get $v1) (local.get $imm)))))
              (if (i32.eq (local.get $funct3) (i32.const 2)) (then (local.set $res (i32.lt_s (local.get $v1) (local.get $imm)))))
              (if (i32.eq (local.get $funct3) (i32.const 3)) (then (local.set $res (i32.lt_u (local.get $v1) (local.get $imm)))))
              (if (i32.eq (local.get $funct3) (i32.const 4)) (then (local.set $res (i32.xor (local.get $v1) (local.get $imm)))))
              (if (i32.eq (local.get $funct3) (i32.const 6)) (then (local.set $res (i32.or (local.get $v1) (local.get $imm)))))
              (if (i32.eq (local.get $funct3) (i32.const 7)) (then (local.set $res (i32.and (local.get $v1) (local.get $imm)))))
              (if (i32.eq (local.get $funct3) (i32.const 1)) (then (local.set $res (i32.shl (local.get $v1) (local.get $rs2)))))
              (if (i32.eq (local.get $funct3) (i32.const 5))
                (then
                  (if (i32.ne (i32.and (local.get $funct7) (i32.const 0x20)) (i32.const 0))
                    (then (local.set $res (i32.shr_s (local.get $v1) (local.get $rs2))))
                    (else (local.set $res (i32.shr_u (local.get $v1) (local.get $rs2))))
                  )
                )
              )
              (call $set_reg (local.get $rd) (local.get $res))
              (br $next_inst)
            )
          )

          ;; 0x33: OP (RV32I ALU + RV32M MUL/DIV/REM)
          (if (i32.eq (local.get $opcode) (i32.const 0x33))
            (then
              (local.set $v1 (call $get_reg (local.get $rs1)))
              (local.set $v2 (call $get_reg (local.get $rs2)))
              (if (i32.eq (local.get $funct7) (i32.const 1))
                (then
                  ;; RV32M
                  (if (i32.eq (local.get $funct3) (i32.const 0)) (then (local.set $res (i32.mul (local.get $v1) (local.get $v2)))))
                  (if (i32.eq (local.get $funct3) (i32.const 4))
                    (then
                      (if (i32.eqz (local.get $v2))
                        (then (local.set $res (i32.const -1)))
                        (else
                          (if (i32.and (i32.eq (local.get $v1) (i32.const 0x80000000)) (i32.eq (local.get $v2) (i32.const -1)))
                            (then (local.set $res (i32.const 0x80000000)))
                            (else (local.set $res (i32.div_s (local.get $v1) (local.get $v2))))
                          )
                        )
                      )
                    )
                  )
                  (if (i32.eq (local.get $funct3) (i32.const 5))
                    (then
                      (if (i32.eqz (local.get $v2))
                        (then (local.set $res (i32.const -1)))
                        (else (local.set $res (i32.div_u (local.get $v1) (local.get $v2))))
                      )
                    )
                  )
                  (if (i32.eq (local.get $funct3) (i32.const 6))
                    (then
                      (if (i32.eqz (local.get $v2))
                        (then (local.set $res (local.get $v1)))
                        (else
                          (if (i32.and (i32.eq (local.get $v1) (i32.const 0x80000000)) (i32.eq (local.get $v2) (i32.const -1)))
                            (then (local.set $res (i32.const 0)))
                            (else (local.set $res (i32.rem_s (local.get $v1) (local.get $v2))))
                          )
                        )
                      )
                    )
                  )
                  (if (i32.eq (local.get $funct3) (i32.const 7))
                    (then
                      (if (i32.eqz (local.get $v2))
                        (then (local.set $res (local.get $v1)))
                        (else (local.set $res (i32.rem_u (local.get $v1) (local.get $v2))))
                      )
                    )
                  )
                )
                (else
                  ;; RV32I base ALU
                  (if (i32.eq (local.get $funct3) (i32.const 0))
                    (then
                      (if (i32.ne (i32.and (local.get $funct7) (i32.const 0x20)) (i32.const 0))
                        (then (local.set $res (i32.sub (local.get $v1) (local.get $v2))))
                        (else (local.set $res (i32.add (local.get $v1) (local.get $v2))))
                      )
                    )
                  )
                  (if (i32.eq (local.get $funct3) (i32.const 1)) (then (local.set $res (i32.shl (local.get $v1) (local.get $v2)))))
                  (if (i32.eq (local.get $funct3) (i32.const 2)) (then (local.set $res (i32.lt_s (local.get $v1) (local.get $v2)))))
                  (if (i32.eq (local.get $funct3) (i32.const 3)) (then (local.set $res (i32.lt_u (local.get $v1) (local.get $v2)))))
                  (if (i32.eq (local.get $funct3) (i32.const 4)) (then (local.set $res (i32.xor (local.get $v1) (local.get $v2)))))
                  (if (i32.eq (local.get $funct3) (i32.const 5))
                    (then
                      (if (i32.ne (i32.and (local.get $funct7) (i32.const 0x20)) (i32.const 0))
                        (then (local.set $res (i32.shr_s (local.get $v1) (local.get $v2))))
                        (else (local.set $res (i32.shr_u (local.get $v1) (local.get $v2))))
                      )
                    )
                  )
                  (if (i32.eq (local.get $funct3) (i32.const 6)) (then (local.set $res (i32.or (local.get $v1) (local.get $v2)))))
                  (if (i32.eq (local.get $funct3) (i32.const 7)) (then (local.set $res (i32.and (local.get $v1) (local.get $v2)))))
                )
              )
              (call $set_reg (local.get $rd) (local.get $res))
              (br $next_inst)
            )
          )

          ;; 0x73: ECALL / EBREAK -> halt cleanly
          (if (i32.eq (local.get $opcode) (i32.const 0x73))
            (then
              (i32.store (i32.const 0x10084) (i32.const 1))
              (br $done)
            )
          )

          ;; 0x0F: FENCE -> NOP
          (if (i32.eq (local.get $opcode) (i32.const 0x0F))
            (then (br $next_inst))
          )

          ;; Illegal opcode trap
          (i32.store (i32.const 0x10084) (i32.const 2))
          (br $done)
        )

        (local.set $pc (local.get $next_pc))
        (local.set $executed (i32.add (local.get $executed) (i32.const 1)))
        (i64.store (i32.const 0x10088) (i64.add (i64.load (i32.const 0x10088)) (i64.const 1)))
        (br $cpu_loop)
      )
    )

    (i32.store (i32.const 0x10080) (local.get $pc))
    (call $update_pwm_outputs)
    (local.get $executed)
  )
)
