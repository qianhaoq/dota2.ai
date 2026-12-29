import * as THREE from 'three';

/** Static, baked GLB 2.0 miniatures only. Read a small allowlist of data
 * directly out of the two chunks. No URL loader, scripts, scene extensions,
 * cameras, animation or model names are ever installed in the viewer. */
export const MAX_FIGURE_BYTES=6*1024*1024;
const valid=(v:unknown)=>{ if (!v) throw new Error('unsupported_figure'); };
const index=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const vector=(a:number[],size:number)=>{
  valid(Array.isArray(a)&&a.length===size&&a.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e6));
  return a;
};

export async function localFigure(file:File) {
  valid(file.size<=MAX_FIGURE_BYTES && file.size>28);
  const data=await file.arrayBuffer();
  valid(data.byteLength===file.size);
  const bytes=new DataView(data);
  const word=(p:number)=>bytes.getUint32(p,true);
  valid(word(0)===0x46546c67 && word(4)===2 && word(8)===file.size && word(16)===0x4e4f534a);
  const length=word(12);
  valid(length>0 && length<=384*1024 && length%4===0);
  const glb=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(data,20,length)),(key,v)=>{
    valid(!['uri','extensions','__proto__','sparse','skin','targets'].includes(key));
    return v;
  });
  const start=28+length;
  const size=word(start-8);
  valid(word(start-4)===0x004e4942 && size+start===file.size && glb.asset.version==='2.0');
  valid(glb.buffers.length===1 && index(glb.buffers[0].byteLength) && glb.buffers[0].byteLength<=size);
  valid(!glb.animations?.length && !glb.skins?.length && !glb.extensionsRequired?.length);
  const region=(id:number)=>{
    const view=glb.bufferViews[id];
    const offset=view.byteOffset??0;
    valid(index(id) && view.buffer===0 && index(offset) && index(view.byteLength) &&
      offset+view.byteLength<=glb.buffers[0].byteLength && !view.byteStride);
    return {at:start+offset,bytes:view.byteLength};
  };
  let vertices=0,indices=0,pixels=0,parts=0;
  function attribute(id:number,width:number,element=false){
    const a=glb.accessors[id], {at,bytes}=region(a.bufferView);
    const off=a.byteOffset??0;
    valid(index(id) && index(off) && index(a.count) && a.count>0 && !a.normalized);
    valid(a.type===[null,'SCALAR','VEC2','VEC3'][width]);
    valid(element?[5121,5123,5125].includes(a.componentType):a.componentType===5126);
    const ArrayType=a.componentType===5126?Float32Array:a.componentType===5125?Uint32Array:
      a.componentType===5123?Uint16Array:Uint8Array;
    const count=a.count*width;
    valid(count<=240000 && off+ArrayType.BYTES_PER_ELEMENT*count<=bytes);
    const floats=new ArrayType(data,at+off,count);
    if (!element) valid(floats.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e6));
    return new THREE.BufferAttribute(floats,width);
  }
  const textures=new Map<number,THREE.Texture>();
  async function png(id:number) {
    const known=textures.get(id);
    if (known) return known;
    const source=glb.textures[id]?.source;
    const img=glb.images[source];
    const view=region(img.bufferView);
    valid(index(id) && index(source) && img.mimeType==='image/png' && view.bytes>=33);
    const p=view.at;
    valid(bytes.getUint32(p)===0x89504e47 && bytes.getUint32(p+4)===0x0d0a1a0a &&
      bytes.getUint32(p+8)===13 && bytes.getUint32(p+12)===0x49484452);
    const w=bytes.getUint32(p+16),h=bytes.getUint32(p+20);
    pixels+=w*h;
    valid(w>0&&h>0&&w<=2048&&h<=2048&&pixels<=2097152&&textures.size<8);
    const bitmap=await createImageBitmap(new Blob([data.slice(p,p+view.bytes)],{type:'image/png'}),{
      imageOrientation:'none',premultiplyAlpha:'none',colorSpaceConversion:'none',
    });
    const tex=new THREE.Texture(bitmap);
    tex.flipY=false;
    tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
    tex.colorSpace=THREE.SRGBColorSpace;
    tex.needsUpdate=true;
    textures.set(id,tex);
    return tex;
  }

  const root=new THREE.Group();
  const visited=new Set<number>();
  const dispose=()=>{
    root.removeFromParent();
    root.traverse(o=>{
      if(o instanceof THREE.Mesh){o.geometry.dispose();o.material.dispose();}
    });
    for(const tex of textures.values()){(tex.image as ImageBitmap).close();tex.dispose();}
    textures.clear();
  };
  async function visit(parent:THREE.Group,id:number) {
    valid(index(id)&&!visited.has(id)&&visited.size<96);
    visited.add(id);
    const n=glb.nodes[id],group=new THREE.Group();
    if (n.matrix) {
      group.matrix.fromArray(vector(n.matrix,16));
      valid(n.matrix[3]===0 && n.matrix[7]===0 && n.matrix[11]===0 &&
        n.matrix[15]===1 && group.matrix.determinant()!==0);
      group.matrixAutoUpdate=false;
    } else {
      if(n.translation) group.position.fromArray(vector(n.translation,3));
      if(n.rotation) group.quaternion.fromArray(vector(n.rotation,4)).normalize();
      if(n.scale) group.scale.fromArray(vector(n.scale,3));
    }
    parent.add(group);
    if (n.mesh!=null) {
      valid(index(n.mesh));
      for (const p of glb.meshes[n.mesh].primitives) {
        valid(++parts<=32 && (p.mode??4)===4);
        const geometry=new THREE.BufferGeometry();
        const mat=new THREE.MeshStandardMaterial({roughness:.76});
        group.add(new THREE.Mesh(geometry,mat));
        const position=attribute(p.attributes.POSITION,3);
        vertices+=position.count;
        valid(vertices<=60000);
        geometry.setAttribute('position',position);
        if (p.indices!=null) {
          const elements=attribute(p.indices,1,true);
          indices+=elements.count;
          valid(indices<=180000 && elements.count%3===0 && elements.array.every(i=>i<position.count));
          geometry.setIndex(elements);
        } else valid(position.count%3===0);
        const normal=p.attributes.NORMAL;
        if (normal==null) geometry.computeVertexNormals();
        else {
          const normals=attribute(normal,3);
          valid(normals.count===position.count);
          geometry.setAttribute('normal',normals);
        }
        const material=p.material==null?{}:glb.materials[p.material];
        const pbr=material.pbrMetallicRoughness??{};
        if (pbr.baseColorFactor) {
          const [r,g,b]=vector(pbr.baseColorFactor,4);
          mat.color.setRGB(r,g,b);
        }
        if (pbr.baseColorTexture) {
          const uv=attribute(p.attributes.TEXCOORD_0,2);
          valid(uv.count===position.count && !pbr.baseColorTexture.texCoord);
          geometry.setAttribute('uv',uv);
          mat.map=await png(pbr.baseColorTexture.index);
          if (material.alphaMode==='MASK') mat.alphaTest=.5;
        }
        if (material.doubleSided) mat.side=THREE.DoubleSide;
      }
    }
    for (const child of n.children??[]) await visit(group,child);
  }
  try {
    for (const node of glb.scenes[glb.scene??0].nodes) await visit(root,node);
    root.updateMatrixWorld(true);
    root.traverse(o=>valid(o.matrixWorld.elements.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e7)));
    const box=new THREE.Box3().setFromObject(root,true);
    const {x,y,z}=box.getSize(new THREE.Vector3());
    const center=box.getCenter(new THREE.Vector3());
    valid(!box.isEmpty() && y>1e-6 && Math.max(x,y,z)<1e7 && center.toArray().every(Number.isFinite));
    const scale=Math.min(1.4/y,1.55/Math.max(x,z));
    root.scale.setScalar(scale);
    root.position.set(-center.x*scale,.18-box.min.y*scale,-center.z*scale);
    return {root,dispose,height:y*scale};
  } catch (error) {
    dispose();
    throw error;
  }
}

export type LocalFigure = Awaited<ReturnType<typeof localFigure>>;
