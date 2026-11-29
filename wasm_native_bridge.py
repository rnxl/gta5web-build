"""Bounded metadata inspection and reproducible adaptation of the pinned WASM.

This reads the standard WASM type/import/name/code sections. It does not infer
function addresses or struct layouts from a different game build.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path


def uleb(value):
    out = bytearray()
    while True:
        byte = value & 127
        value >>= 7
        out.append(byte | (128 if value else 0))
        if not value:
            return bytes(out)


class Reader:
    def __init__(self, data, pos=0):
        self.data, self.pos = data, pos

    def byte(self):
        value = self.data[self.pos]
        self.pos += 1
        return value

    def uint(self):
        result = shift = 0
        while True:
            value = self.byte()
            result |= (value & 127) << shift
            if not value & 128:
                return result
            shift += 7
            if shift > 70:
                raise ValueError('Invalid LEB128')

    def name(self):
        length = self.uint()
        value = self.data[self.pos:self.pos + length].decode('utf-8')
        self.pos += length
        return value

    def limits(self):
        flags = self.uint()
        result = {'flags': flags, 'initial': self.uint()}
        if flags & 1:
            result['maximum'] = self.uint()
        return result


class Module:
    def __init__(self, data):
        if data[:8] != b'\0asm\1\0\0\0':
            raise ValueError('Not WASM v1')
        self.data = data
        self.sections = []
        self.types, self.imports, self.functions, self.names, self.exports = [], [], [], {}, []
        reader = Reader(data, 8)
        while reader.pos < len(data):
            kind, length = reader.byte(), reader.uint()
            payload = data[reader.pos:reader.pos + length]
            reader.pos += length
            self.sections.append((kind, payload))
            r = Reader(payload)
            if kind == 1:
                for _ in range(r.uint()):
                    if r.byte() != 96:
                        raise ValueError('Unsupported recursive/GC type')
                    args = [r.byte() for _ in range(r.uint())]
                    results = [r.byte() for _ in range(r.uint())]
                    self.types.append({'args': args, 'results': results})
            elif kind == 2:
                for _ in range(r.uint()):
                    entry = {'module': r.name(), 'name': r.name(), 'kind': r.byte()}
                    if entry['kind'] == 0:
                        entry['index'] = len(self.functions)
                        entry['type'] = r.uint()
                        self.functions.append(entry['type'])
                    elif entry['kind'] == 1:
                        entry['element'] = r.byte()
                        entry['limits'] = r.limits()
                    elif entry['kind'] == 2:
                        entry['limits'] = r.limits()
                    elif entry['kind'] == 3:
                        entry['value_type'], entry['mutable'] = r.byte(), r.byte()
                    elif entry['kind'] == 4:
                        entry['attribute'], entry['type'] = r.byte(), r.uint()
                    else:
                        raise ValueError('Unsupported import')
                    self.imports.append(entry)
            elif kind == 3:
                self.imported_functions = len(self.functions)
                self.functions.extend(r.uint() for _ in range(r.uint()))
            elif kind == 7:
                for _ in range(r.uint()):
                    self.exports.append({'name': r.name(), 'kind': r.byte(), 'index': r.uint()})
            elif kind == 0 and r.name() == 'name':
                while r.pos < len(payload):
                    subkind, size = r.byte(), r.uint()
                    end = r.pos + size
                    if subkind == 1:
                        for _ in range(r.uint()):
                            index, name = r.uint(), r.name()
                            self.names[index] = name
                    r.pos = end

    def find(self, pattern):
        search = re.compile(pattern, re.I)
        return [{'index': i, 'name': name, 'signature': self.types[self.functions[i]]}
                for i, name in self.names.items() if search.search(name)]

    def body(self, index):
        r = Reader(next(payload for kind, payload in self.sections if kind == 10))
        count = r.uint()
        for position in range(count):
            length = r.uint()
            body = r.data[r.pos:r.pos + length]
            r.pos += length
            if position + self.imported_functions == index:
                return body
        raise ValueError('Function body not found')

    def focused(self, indices):
        """A non-executable analysis fixture: unrelated bodies trap immediately."""
        out = bytearray(self.data[:8])
        for kind, payload in self.sections:
            if kind == 10:
                r = Reader(payload)
                count = r.uint()
                chunks = [uleb(count)]
                for i in range(count):
                    n = r.uint()
                    body = payload[r.pos:r.pos+n]
                    r.pos += n
                    if i + self.imported_functions not in indices:
                        body = b'\0\0\x0b'
                    chunks += [uleb(len(body)), body]
                payload = b''.join(chunks)
            out += bytes([kind]) + uleb(len(payload)) + payload
        return bytes(out)

    def adapt(self, bindings, hooks):
        global_section = next(payload for kind, payload in self.sections if kind == 6)
        r = Reader(global_section)
        globals_count = r.uint()
        flag_index = globals_count + sum(x['kind'] == 3 for x in self.imports)
        imports = [x for x in self.imports if x['kind'] == 0 and x['name'] == 'emscripten_get_now']
        if len(imports) != 1 or self.types[imports[0]['type']] != {'args': [], 'results': [124]}:
            raise ValueError('Unexpected clock import ABI')
        prefix = b'\x41\x01\x24' + uleb(flag_index) + b'\x10' + uleb(imports[0]['index']) + b'\x1a\x41\x00\x24' + uleb(flag_index)
        new_exports = self.exports + [{'name': '__trainer_hook_flag', 'kind': 3, 'index': flag_index}]
        for public, entry in bindings.items():
            new_exports.append({'name': public, 'kind': 0, 'index': entry['index']})
        output = bytearray(self.data[:8])
        for kind, payload in self.sections:
            if kind == 6:
                payload = uleb(globals_count + 1) + global_section[r.pos:] + b'\x7f\x01\x41\x00\x0b'
            elif kind == 7:
                payload = uleb(len(new_exports)) + b''.join(uleb(len(x['name'].encode())) + x['name'].encode() + bytes([x['kind']]) + uleb(x['index']) for x in new_exports)
            elif kind == 10:
                reader = Reader(payload)
                count = reader.uint()
                chunks = [uleb(count)]
                for i in range(count):
                    n = reader.uint()
                    body = payload[reader.pos:reader.pos+n]
                    reader.pos += n
                    if i + self.imported_functions in hooks:
                        local = Reader(body)
                        for _ in range(local.uint()):
                            local.uint()
                            local.byte()
                        body = body[:local.pos] + prefix + body[local.pos:]
                    chunks += [uleb(len(body)), body]
                payload = b''.join(chunks)
            output += bytes([kind]) + uleb(len(payload)) + payload
        return bytes(output)


SYMBOLS = {
    'trainer_alloc': r'^emscripten_builtin_malloc$',
    'trainer_player_id': r'^player_commands::CommandPlayerId\(\)$',
    'trainer_player_ped': r'^player_commands::CommandPlayerPedId\(\)$',
    'trainer_player_model': r'^player_commands::CommandChangePlayerModel\(',
    'trainer_request_model': r'^streaming_commands::CommandRequestModel\(',
    'trainer_model_loaded': r'^streaming_commands::HasModelLoaded\(',
    'trainer_release_model': r'^streaming_commands::CommandMarkModelAsNoLongerNeeded\(',
    'trainer_model_exists': r'^streaming_commands::IsModelInCdImage\(',
    'trainer_model_vehicle': r'^streaming_commands::CommandIsThisModelAVehicle\(',
    'trainer_stat_int': r'^stats_commands::CommandStatSetInt\(',
    'trainer_stat_get_int': r'^stats_commands::CommandStatGetInt\(',
    'trainer_stat_bool': r'^stats_commands::CommandStatSetBool\(',
    'trainer_stat_get_bool': r'^stats_commands::CommandStatGetBool\(',
    'trainer_coords': r'^entity_commands::CommandGetEntityCoords\(',
    'trainer_forward': r'^entity_commands::CommandGetEntityForwardVector\(',
    'trainer_heading': r'^entity_commands::CommandGetEntityHeading\(',
    'trainer_closest_vehicle_node': r'^path_commands::CommandGetClosestVehicleNodeWithHeading\(',
    'trainer_velocity': r'^entity_commands::CommandSetEntityVelocity\(',
    'trainer_delete': r'^entity_commands::CommandDeleteEntity\(',
    'trainer_create_vehicle': r'^vehicle_commands::CommandCreateVehicle\(',
    'trainer_create_ped': r'^ped_commands::CommandCreatePed\(',
    'trainer_shooting': r'^ped_commands::CommandIsPedShooting\(',
    'trainer_entity_model': r'^entity_commands::CommandGetEntityModel\(',
    'trainer_active_script': r'^rage::scrThread::GetActiveThread\(\)$',
    'trainer_enter_vehicle': r'^ped_commands::CommandSetPedIntoVehicle\(',
    'trainer_vehicle_ped_is_in': r'^ped_commands::CommandGetVehiclePedIsIn\(',
    'trainer_set_heading': r'^entity_commands::CommandSetEntityHeading\(',
    'trainer_drive_long_range': r'^task_commands::CommandTaskVehicleDriveToCoordLongRange\(',
    'trainer_clear_ped_tasks': r'^task_commands::CommandClearPedTasks\(',
    'trainer_give_weapon': r'^weapon_commands::CommandGiveWeaponToPed\(',
    'trainer_fire': r'^ped_commands::CommandSetPedShootsAtCoord\(',
    'trainer_mallinfo': r'^dlmallinfo$',
}


VERIFIED_NATIVE_ABIS = {
    'trainer_vehicle_ped_is_in': {
        'signature': {'args': [127, 127], 'results': [127]},
        'body_sha256': '85257028f9cffc4ccbfdb85a3bbdcf1e2c1d401f7df79e38dc991f53ad2fe8a3',
        'abi': {'parameters': ['ped_i32', 'lastVehicle_bool_i32'], 'function_index': 60786},
    },
    'trainer_set_heading': {
        'signature': {'args': [127, 125], 'results': []},
        'body_sha256': '7cafde65a16287e810765a03ce1ebd45f2595530071fb472be33a37db7f9a9ff',
        'abi': {'parameters': ['entity_i32', 'heading_degrees_f32'], 'function_index': 53679},
    },
    'trainer_drive_long_range': {
        'signature': {'args': [127, 127, 126, 125, 127, 125], 'results': []},
        'body_sha256': '0d7b35074d9c03788db86e35013d92bc57125e77214b359936381fa3e29dd616',
        'abi': {'parameters': ['ped_i32', 'vehicle_i32', 'target_scrVector_i64', 'speed_f32', 'drivingStyle_i32', 'stopRange_f32'],
                'function_index': 64210, 'input_vector_float_offsets': [0, 8, 16],
                'evidence': 'Original wrapper WAT reads f32 at target offsets 0,8,16; scalar arguments retain declared types.'},
    },
    'trainer_clear_ped_tasks': {
        'signature': {'args': [127], 'results': []},
        'body_sha256': '16ce0949bf37ff2f63785bb085ed9aec8f81a4ab5cffd26c62dd93abc20cbba9',
        'abi': {'parameters': ['ped_i32'], 'function_index': 64295,
                'behavior': 'ClearPedTasks, not ClearPedTasksImmediately'},
    },
    'trainer_closest_vehicle_node': {
        'signature': {'args': [126, 126, 126, 127, 125, 125], 'results': [127]},
        'body_sha256': 'adfdb59a0565df7aef27308e1b0b8f6fcf6de43473ae928bfeb5537378beca84',
        'abi': {
            'parameters': ['input_scrVector_i64', 'output_Vector3_i64', 'output_heading_i64', 'nodeFlags_i32', 'zMeasureMult_f32', 'zTolerance_f32'],
            'input_vector_float_offsets': [0, 8, 16],
            'output_vector_float_offsets': [0, 4, 8],
            'output_vector_write_bytes': 16,
            'output_heading_float_offset': 0,
            'implicit_node_flags_or': 256,
            'callee_index': 60577,
            'callee_body_sha256': '6d2ab49806cba8e58125fddef590260223981635a9af49a4b650666dac695c1b',
        },
    },
}


def verify_native_binding(module, public, entry):
    """Fail closed on a recovered native's exact typed and body identity."""
    expected = VERIFIED_NATIVE_ABIS.get(public)
    if not expected:
        return entry
    if entry['signature'] != expected['signature']:
        raise ValueError('Verified native ABI changed: ' + public)
    digest = hashlib.sha256(module.body(entry['index'])).hexdigest()
    if digest != expected['body_sha256']:
        raise ValueError('Verified native body changed: ' + public)
    callee = expected['abi'].get('callee_index')
    if callee is not None:
        if hashlib.sha256(module.body(callee)).hexdigest() != expected['abi']['callee_body_sha256']:
            raise ValueError('Verified native callee changed: ' + public)
    return {**entry, 'body_sha256': digest, 'abi': expected['abi']}


def build_native_module(source, target, evidence):
    data = Path(source).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != 'c6445914eec76d7c63fe3893ce8e319a9af623a52cb0862cb30989274d4b26c9':
        raise ValueError('Native mod bridge supports only pinned d045dd0637 engine')
    module = Module(data)
    bindings = {}
    for public, pattern in SYMBOLS.items():
        found = module.find(pattern)
        if len(found) != 1:
            raise ValueError('Missing or ambiguous native: ' + public)
        bindings[public] = verify_native_binding(module, public, found[0])
    hooks = module.find(r'^CCheat::DoCheats\(\)$|player_commands::SetupScriptCommands\(\)::scrWrapped_PLAYER_PED_ID::Call')
    if len(hooks) != 2:
        raise ValueError('Native update hook changed')
    patched = module.adapt(bindings, {x['index'] for x in hooks})
    Path(target).write_bytes(patched)
    Path(evidence).write_text(json.dumps({'source_sha256': digest, 'output_sha256': hashlib.sha256(patched).hexdigest(), 'output_bytes': len(patched),
                                        'bindings': bindings, 'hooks': hooks, 'evidence_rung': 'read'}, indent=2))
    return bindings


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('path', type=Path)
    parser.add_argument('--find', default='scrThread::|CallNative|GetHandler|STAT_SET_INT|SetPlayerModel|CommandPlayerId|CommandGetEntityCoords|malloc$')
    options = parser.parse_args()
    module = Module(options.path.read_bytes())
    print(json.dumps({'sha256': hashlib.sha256(module.data).hexdigest(),
                      'imports': module.imports, 'exports': module.exports,
                      'functions': module.find(options.find)}, indent=2))
