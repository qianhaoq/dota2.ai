import { Box3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { localFigure, MAX_FIGURE_BYTES } from './localFigure';

// A synthetic triangle authored in memory. No installed game, network, or
// proprietary asset is required to exercise the same loader used in a match.
function make(edit?:(metadata:any)=>void,badVertex=false) {
  const shape=new Float32Array([1,0,0, 3,0,0, 2,2,badVertex?NaN:1]);
  const meta={
    asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],
    nodes:[{mesh:0,translation:[10,2,1]}],
    meshes:[{primitives:[{attributes:{POSITION:0},material:0}]}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:[1,.7,.3,1]}}],
    buffers:[{byteLength:shape.byteLength}],bufferViews:[{buffer:0,byteLength:shape.byteLength}],
    accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'}],
  };
  edit?.(meta);
  const json=JSON.stringify(meta);
  const bytes=new TextEncoder().encode(json.padEnd(Math.ceil(json.length/4)*4));
  const size=28+bytes.length+shape.byteLength;
  return new File([
    new Uint32Array([0x46546c67,2,size,bytes.length,0x4e4f534a]),bytes,
    new Uint32Array([shape.byteLength,0x004e4942]),shape,
  ],'triangle.glb');
}

describe('local GLB replay pieces',()=>{
  it('grounds and centres a translated mesh without moving its replay pivot',async()=>{
    const f=await localFigure(make());
    const box=new Box3().setFromObject(f.root,true);
    expect(box.min.y).toBeCloseTo(.18);
    expect(box.max.y).toBeCloseTo(.18+f.height);
    expect(f.height).toBeCloseTo(1.4);
    expect(box.min.x+box.max.x).toBeCloseTo(0);
    expect(box.min.z+box.max.z).toBeCloseTo(0);
    const part=f.root.children[0].children[0];
    const spy=vi.fn();
    (part as any).geometry.addEventListener('dispose',spy);
    f.dispose();
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it('rejects linked resources before any fetch or bitmap creation',async()=>{
    const fetch=vi.fn(),decode=vi.fn();
    vi.stubGlobal('fetch',fetch);
    vi.stubGlobal('createImageBitmap',decode);
    try {
      for (const uri of ['https://invalid.test/figure','/api/agent','data:image/svg+xml,svg','blob:null/local']) {
        await expect(localFigure(make(m=>m.images=[{uri}]))).rejects.toThrow();
        await expect(localFigure(make(m=>m.buffers[0].uri=uri))).rejects.toThrow();
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
    } finally {vi.unstubAllGlobals();}
  });
  it('rejects oversized input before reading and limits resources after decoding',async()=>{
    const read=vi.fn();
    await expect(localFigure({size:MAX_FIGURE_BYTES+1,arrayBuffer:read} as unknown as File)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    await expect(localFigure(make(undefined,true))).rejects.toThrow();
    const invalid:((m:any)=>void)[]=[
      m=>m.nodes[0].children=[0],m=>m.scenes[0].nodes=[0,0],
      m=>m.meshes[0].primitives[0].extensions={EXT_meshopt_compression:{}},
      m=>m.buffers[0].byteLength=2,m=>m.bufferViews[0].byteOffset=-4,
      m=>m.accessors[0].count=99999999,m=>m.accessors[0].byteOffset=1,
      m=>m.animations=[{}],m=>m.nodes[0].skin=1,
      m=>m.meshes[0].primitives=Array(33).fill(m.meshes[0].primitives[0]),
      m=>m.nodes[0].matrix=Array(16).fill(0),
    ];
    for (const mutate of invalid) await expect(localFigure(make(mutate))).rejects.toThrow();
  });
});
