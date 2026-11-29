import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from wasm_native_bridge import Module, SYMBOLS, VERIFIED_NATIVE_ABIS, uleb, verify_native_binding

SOURCE = Path('standalone/b/d045dd0637/game.wasm')


def section(kind, payload):
    return bytes([kind]) + uleb(len(payload)) + payload


def name(text):
    value = text.encode()
    return uleb(len(value)) + value


class RoadNativeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not SOURCE.exists():
            raise unittest.SkipTest('Pinned engine not installed')
        cls.module = Module(SOURCE.read_bytes())
        cls.entry, = cls.module.find(SYMBOLS['trainer_closest_vehicle_node'])

    def test_exact_original_native_abi_body_and_callee_are_verified(self):
        binding = verify_native_binding(self.module, 'trainer_closest_vehicle_node', self.entry)
        self.assertEqual(binding['index'], 60581)
        self.assertEqual(binding['signature'], {'args': [126, 126, 126, 127, 125, 125], 'results': [127]})
        self.assertEqual(binding['abi']['input_vector_float_offsets'], [0, 8, 16])
        self.assertEqual(binding['abi']['output_vector_float_offsets'], [0, 4, 8])
        self.assertEqual(binding['abi']['output_vector_write_bytes'], 16)
        self.assertEqual(hashlib.sha256(self.module.data).hexdigest(), 'c6445914eec76d7c63fe3893ce8e319a9af623a52cb0862cb30989274d4b26c9')

    def test_verified_binding_rejects_signature_and_bytecode_drift(self):
        bad = {**self.entry, 'signature': {'args': [126] * 6, 'results': [127]}}
        with self.assertRaisesRegex(ValueError, 'ABI changed'):
            verify_native_binding(self.module, 'trainer_closest_vehicle_node', bad)
        class Changed:
            def body(self, index):
                return b'changed'
        with self.assertRaisesRegex(ValueError, 'body changed'):
            verify_native_binding(Changed(), 'trainer_closest_vehicle_node', self.entry)

    def test_actual_original_wrapper_executes_padded_input_conversion_flags_and_float_arguments(self):
        if not shutil.which('node'):
            self.skipTest('Node unavailable')
        wrapper = self.module.body(60581)
        original_call = b'\x10' + uleb(60577)
        self.assertEqual(wrapper.count(original_call), 1)
        wrapper = wrapper.replace(original_call, b'\x10\0')
        signature = lambda args, result: b'\x60' + uleb(len(args)) + bytes(args) + b'\x01' + bytes([result])
        types = b'\x02' + signature([126,126,126,126,126,127,127,126,125,125],127) + signature([126,126,126,127,125,125],127)
        imports = b'\x02' + name('env') + name('memory') + b'\x02\x07\x01\x01' + name('env') + name('closest') + b'\x00\x00'
        # Original body is unchanged except its callee index is remapped to an
        # import witness. The i64 mutable stack global retains its original ABI.
        binary = b'\0asm\1\0\0\0' + section(1,types) + section(2,imports) + section(3,b'\x01\x01') + section(6,b'\x01\x7e\x01\x42\x80\x20\x0b') + section(7,b'\x01'+name('query')+b'\x00\x01') + section(10,b'\x01'+uleb(len(wrapper))+wrapper)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'wrapper.wasm'
            path.write_bytes(binary)
            code = """const fs=require('node:fs'),assert=require('node:assert/strict');
const memory=new WebAssembly.Memory({initial:1n,maximum:1n,shared:true,address:'i64'}),v=new DataView(memory.buffer);
for(const [i,value]of [10.5,-20.25,30.75].entries())v.setFloat32(128+i*8,value,true);
let calls=0;const ex=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(process.argv[1])),{env:{memory,closest(...a){
const [input,unusedDirection,out,heading,lanes,nth,flags,node,mult,tolerance]=a;calls++;
assert.deepEqual([0,4,8].map(n=>v.getFloat32(Number(input)+n,true)),[10.5,-20.25,30.75]);
assert.equal(out,256n);assert.equal(heading,288n);assert.equal(nth,0);assert.equal(flags,256|4);assert.equal(mult,3);assert.equal(tolerance,.5);
[22,33,44].forEach((x,i)=>v.setFloat32(Number(out)+i*4,x,true));v.setFloat32(Number(heading),137.5,true);return 1;
}}}).exports;
assert.equal(ex.query(128n,256n,288n,4,3,.5),1);assert.equal(calls,1);
assert.deepEqual([0,4,8].map(n=>v.getFloat32(256+n,true)),[22,33,44]);assert.equal(v.getFloat32(288,true),137.5);
"""
            result = subprocess.run(['node','-e',code,str(path)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
