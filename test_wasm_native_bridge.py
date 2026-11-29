import hashlib
import tempfile
import shutil
import subprocess
import unittest
from pathlib import Path
from wasm_native_bridge import Module, Reader, uleb, build_native_module

def section(kind, payload):
    return bytes([kind])+uleb(len(payload))+payload

def name(text):
    raw=text.encode()
    return uleb(len(raw))+raw

def fixture():
    return (b'\0asm\1\0\0\0'+section(1,b'\x02\x60\x00\x01\x7c\x60\x00\x00')+
            section(2,b'\x01'+name('env')+name('emscripten_get_now')+b'\x00\x00')+
            section(3,b'\x01\x01')+section(6,b'\x01\x7f\x01\x41\x00\x0b')+
            section(7,b'\x01'+name('original')+b'\x00\x01')+section(10,b'\x01\x03\x00\x01\x0b'))

class BridgeTests(unittest.TestCase):
    def test_exports_preserve_existing_indices_and_hook_preserves_original_code(self):
        source=Module(fixture())
        output=Module(source.adapt({'trainer_test':{'index':1}}, {1}))
        self.assertIn({'name':'original','kind':0,'index':1}, output.exports)
        self.assertIn({'name':'trainer_test','kind':0,'index':1}, output.exports)
        self.assertIn({'name':'__trainer_hook_flag','kind':3,'index':1}, output.exports)
        self.assertEqual(output.functions, source.functions)
        self.assertTrue(output.body(1).endswith(b'\x41\x00\x24\x01\x01\x0b'))
        self.assertIn(b'\x10\x00\x1a',output.body(1))

    def test_clock_abi_drift_and_wrong_engine_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'clock import ABI'):
            Module(fixture().replace(b'\x7c',b'\x7f',1)).adapt({},set())
        with tempfile.TemporaryDirectory() as folder:
            source=Path(folder)/'original.wasm';target=Path(folder)/'output.wasm'
            source.write_bytes(fixture())
            with self.assertRaisesRegex(ValueError, 'pinned'):
                build_native_module(source,target,Path(folder)/'bindings.json')
            self.assertFalse(target.exists())

    def test_generated_hook_executes_through_import_and_restores_its_flag(self):
        if not shutil.which('node'): self.skipTest('Node not installed')
        module=Module(fixture()).adapt({'trainer_test':{'index':1}}, {1})
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'fixture.wasm';path.write_bytes(module)
            code="""const fs=require('node:fs'),assert=require('node:assert/strict');
let ex,calls=0;const module=new WebAssembly.Module(fs.readFileSync(process.argv[1]));
ex=new WebAssembly.Instance(module,{env:{emscripten_get_now(){assert.equal(ex.__trainer_hook_flag.value,1);calls++;return 0}}}).exports;
ex.trainer_test();assert.equal(calls,1);assert.equal(ex.__trainer_hook_flag.value,0);
ex.original();assert.equal(calls,2);assert.equal(ex.__trainer_hook_flag.value,0);"""
            result=subprocess.run(['node','-e',code,str(path)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)

    def test_pinned_engine_abi_and_original_hash(self):
        path=Path('standalone/b/d045dd0637/game.wasm')
        if not path.exists(): self.skipTest('Pinned engine not installed')
        source=path.read_bytes()
        self.assertEqual(hashlib.sha256(source).hexdigest(),'c6445914eec76d7c63fe3893ce8e319a9af623a52cb0862cb30989274d4b26c9')
        module=Module(source)
        for pattern, args in [(r'^dlmallinfo$', [126]), (r'^ped_commands::CommandSetPedIntoVehicle\(', [127,127,127]), (r'^entity_commands::CommandGetEntityCoords\(', [126,127,127])]:
            found=module.find(pattern);self.assertEqual(len(found),1);self.assertEqual(found[0]['signature']['args'],args)

if __name__=='__main__': unittest.main()
