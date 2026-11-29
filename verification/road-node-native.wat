;; Exact selected function bodies decoded by WABT1.0.42 from pinned c6445914... wasm.
;; Excerpt only; surrounding module declarations are intentionally omitted.
  (func (;60577;) (type 1522) (param i64 i64 i64 i64 i64 i32 i32 i64 f32 f32) (result i32)
    (local i64 f32 f32 f32 f32 i32 i32 v128)
    global.get 0
    i64.const -64
    i64.add
    local.tee 10
    global.set 0
    local.get 0
    f32.load
    local.set 14
    local.get 10
    local.get 0
    v128.load
    local.tee 17
    v128.store offset=48
    local.get 7
    i32.const -1
    i32.store
    block (result i32)  ;; label = @1
      local.get 6
      local.get 6
      i32.const 512
      i32.and
      i32.eqz
      br_if 0 (;@1;)
      drop
      local.get 1
      f32.load
      local.get 14
      f32.sub
      local.tee 11
      local.get 11
      f32.mul
      local.get 1
      f32.load offset=4
      local.get 17
      f32x4.extract_lane 1
      f32.sub
      local.tee 12
      local.get 12
      f32.mul
      f32.add
      local.tee 13
      f32.const 0x0p+0 (;=0;)
      f32.ne
      if  ;; label = @2
        local.get 12
        local.get 13
        f32.sqrt
        local.tee 13
        f32.div
        local.set 12
        local.get 11
        local.get 13
        f32.div
        local.set 11
        local.get 6
        br 1 (;@1;)
      end
      local.get 6
      i32.const -513
      i32.and
    end
    local.set 15
    local.get 17
    f32x4.extract_lane 2
    f32.const -0x1.9p+7 (;=-200;)
    f32.le
    if  ;; label = @1
      local.get 10
      i64.const 1052154
      i32.const 331
      local.get 14
      local.get 17
      f32x4.extract_lane 1
      call 46439
      f32.store offset=56
    end
    local.get 6
    i32.const 8
    i32.and
    local.set 16
    local.get 6
    i32.const 4
    i32.and
    local.set 6
    block  ;; label = @1
      local.get 5
      i32.eqz
      if  ;; label = @2
        local.get 10
        i64.const 16
        i64.add
        local.get 10
        i64.const 48
        i64.add
        f32.const 0x1.e847fcp+19 (;=1e+06;)
        local.get 15
        i32.const 1
        i32.shl
        i32.const 2
        i32.and
        i32.const 0
        local.get 15
        i32.const 2
        i32.and
        i32.const 1
        i32.shr_u
        local.get 15
        i32.const 512
        i32.and
        i32.const 9
        i32.shr_u
        local.get 11
        local.get 12
        local.get 8
        local.get 9
        i32.const -1
        i64.const 0
        local.get 6
        i32.const 0
        i32.ne
        local.get 16
        i32.const 0
        i32.ne
        call 82093
        br 1 (;@1;)
      end
      local.get 10
      i64.const 16
      i64.add
      local.get 10
      i64.const 48
      i64.add
      f32.const 0x1.e847fcp+19 (;=1e+06;)
      local.get 15
      i32.const 1
      i32.and
      i32.eqz
      local.get 5
      i32.const 1
      i32.sub
      local.get 15
      i32.const 2
      i32.and
      i32.const 1
      i32.shr_u
      local.get 15
      i32.const 512
      i32.and
      i32.const 9
      i32.shr_u
      local.get 11
      local.get 12
      local.get 8
      local.get 9
      i32.const -1
      local.get 6
      i32.const 0
      i32.ne
      local.get 16
      i32.const 0
      i32.ne
      call 82170
    end
    local.get 7
    local.get 10
    i32.load offset=16
    local.tee 6
    i32.store
    local.get 10
    local.get 6
    i32.store offset=12
    local.get 10
    local.get 6
    i32.store offset=4
    local.get 10
    i64.const 16
    i64.add
    local.get 10
    i64.const 4
    i64.add
    local.get 10
    i64.const 47
    i64.add
    call 82189
    local.get 3
    i32.const 0
    i32.store
    local.get 4
    i32.const 0
    i32.store
    block  ;; label = @1
      local.get 10
      i32.load8_u offset=47
      local.tee 5
      i32.const 1
      i32.eq
      if  ;; label = @2
        local.get 2
        local.get 10
        v128.load offset=16
        v128.store
        local.get 15
        i32.const 256
        i32.and
        i32.eqz
        br_if 1 (;@1;)
        local.get 7
        i32.load
        local.set 6
        local.get 15
        i32.const 512
        i32.and
        i32.eqz
        if  ;; label = @3
          local.get 6
          i32.const 65535
          i32.and
          i64.extend_i32_u
          i64.const 3
          i64.shl
          i64.const 33198192
          i64.add
          i64.load offset=10072
          i64.load offset=16
          local.get 6
          i32.const 16
          i32.shr_u
          i64.extend_i32_u
          i64.const 40
          i64.mul
          i64.add
          local.tee 7
          i32.load16_s offset=30
          f32.convert_i32_s
          f32.const 0x1p-2 (;=0.25;)
          f32.mul
          local.get 10
          f32.load offset=52
          f32.sub
          local.set 12
          local.get 7
          i32.load16_s offset=28
          f32.convert_i32_s
          f32.const 0x1p-2 (;=0.25;)
          f32.mul
          local.get 10
          f32.load offset=48
          f32.sub
          local.set 11
        end
        local.get 10
        local.get 6
        i32.store
        local.get 10
        local.get 6
        i32.store offset=8
        local.get 3
        local.get 10
        local.get 11
        local.get 12
        local.get 4
        call 82176
        f32.store
        br 1 (;@1;)
      end
      local.get 2
      i32.const 0
      i32.store offset=8
      local.get 2
      i64.const 0
      i64.store
    end
    local.get 10
    i64.const -64
    i64.sub
    global.set 0
    local.get 5)
  (func (;60581;) (type 1524) (param i64 i64 i64 i32 f32 f32) (result i32)
    (local i64 f32 f32)
    global.get 0
    i64.const 48
    i64.sub
    local.tee 6
    global.set 0
    local.get 0
    f32.load
    local.set 7
    local.get 0
    f32.load offset=8
    local.set 8
    local.get 6
    local.get 0
    f32.load offset=16
    f32.store offset=40
    local.get 6
    local.get 8
    f32.store offset=36
    local.get 6
    local.get 7
    f32.store offset=32
    local.get 6
    i64.const 32
    i64.add
    local.get 6
    i64.const 16
    i64.add
    local.get 1
    local.get 2
    local.get 6
    i64.const 8
    i64.add
    i32.const 0
    local.get 3
    i32.const 256
    i32.or
    local.get 6
    i64.const 12
    i64.add
    local.get 4
    local.get 5
    call 60577
    local.set 3
    local.get 6
    i64.const 48
    i64.add
    global.set 0
    local.get 3)
