"""Verified shader repairs for exact original DXBC identities only."""
from pathlib import Path
import hashlib
import json

ROOT = Path(__file__).resolve().parent
SHADERS = {
    '0930ebb7e92e9acc': {'program': 'DepthDownsampleCS_A', 'tile': 16, 'layers': 4},
    '14244e342d38c1bc': {'program': 'DepthDownsampleCS_B', 'tile': 8, 'layers': 16},
}


def shader_source(shader_hash):
    record = SHADERS[shader_hash]
    text = (ROOT / 'shader_overrides/depth_downsample_ms.wgsl.in').read_text(encoding='utf8')
    for key, value in [('TILE', record['tile']), ('PIXELS', record['tile'] ** 2), ('LAYERS', record['layers'])]:
        text = text.replace('__' + key + '__', str(value))
    return text


def install_shader_overrides(shader_directory):
    """Install individual-file overrides and drop obsolete failed pack entries.

    Pass runtime/shaders containing a copied pinned index.json. Existing packs
    and individual shaders stay under their original /b/<build>/shaders URL.
    Call before package hashing and service-worker asset-manifest generation.
    Return paths for build telemetry.
    """
    directory = Path(shader_directory)
    index_path = directory / 'index.json'
    index = json.loads(index_path.read_text(encoding='utf8'))
    for shader_hash, record in SHADERS.items():
        original = index.get(shader_hash)
        if not original or original.get('effect') != 'tiled_lightingMS' or original.get('program') != record['program'] or original.get('stage') != 'cs':
            raise ValueError('Pinned shader identity changed: ' + shader_hash)
    written = []
    for shader_hash, record in SHADERS.items():
        text = shader_source(shader_hash)
        target = directory / (shader_hash + '.wgsl')
        target.write_text(text, encoding='utf8', newline='\n')
        index[shader_hash] = {
            'stage': 'cs', 'effect': 'tiled_lightingMS', 'program': record['program'], 'ok': True,
            'override': 'dxbc-uniform-depth-reduction-v1', 'sha256': hashlib.sha256(text.encode()).hexdigest(),
        }
        written.append(target)
    index_path.write_text(json.dumps(index, separators=(',', ':')), encoding='utf8', newline='\n')
    return written + [index_path]
