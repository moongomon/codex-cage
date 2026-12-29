import {uploadLimit,uploadedPath} from './attachments.js';

const maxEdge=2048;

export function scaledSize(width,height){
  const ratio=maxEdge/Math.max(width,height);
  if(!(width>0&&height>0&&ratio>0&&ratio<1))return;
  return [width,height].map(value=>Math.max(1,Math.round(value*ratio)));
}

// Only re-encode a matching JPEG or static PNG. In particular a PNG's
// animation control comes before its first IDAT. Unknown chunks are skipped
// by length so a large metadata section never needs to be read into memory.
async function imageType(file,signal){
  const type=/\.jpe?g$/i.test(file.name)?'image/jpeg':/\.png$/i.test(file.name)?'image/png':null;
  if(!type||file.type&&file.type!==type)return;
  const header=new DataView(await file.slice(0,8).arrayBuffer());
  if(type==='image/jpeg')return header.getUint16(0)===0xffd8?type:null;
  if(header.getUint32(0)!==0x89504e47||header.getUint32(4)!==0x0d0a1a0a)return;
  let offset=8;
  for(let n=0;n<64;n++){
    signal.throwIfAborted();
    const chunk=new DataView(await file.slice(offset,offset+8).arrayBuffer());
    const tag=chunk.getUint32(4);
    if(tag===0x6163544c)return;
    if(tag===0x49444154)return type;
    offset+=12+chunk.getUint32(0);
  }
}

export async function smallerImage(file,signal){
  if(!globalThis.createImageBitmap)return file;
  let image,canvas;
  try{
    const type=await imageType(file,signal);
    if(!type)return file;
    signal.throwIfAborted();
    image=await createImageBitmap(file);
    signal.throwIfAborted();
    const size=scaledSize(image.width,image.height);
    if(!size)return file;
    canvas=document.createElement('canvas');
    [canvas.width,canvas.height]=size;
    const ctx=canvas.getContext('2d');
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(image,0,0,...size);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,type,0.91));
    return blob?.type===type&&blob.size>0&&blob.size<file.size?blob:file;
  }catch{
    // A missing codec or a canvas allocation failure still permits a file upload.
    signal.throwIfAborted();
    return file;
  }finally{
    image?.close();
    if(canvas)canvas.width=canvas.height=0;
  }
}

export async function uploadAttachment(request,file,signal,original=false){
  signal.throwIfAborted();
  const body=original?file:await smallerImage(file,signal);
  signal.throwIfAborted();
  if(body.size>uploadLimit)throw Error('Files must be 25 MB or smaller');
  const response=await request('/api/files/upload?name='+encodeURIComponent(file.name),{
    method:'POST',headers:{'Content-Type':'application/octet-stream'},body,signal
  });
  const result=await response.json().catch(()=>null);
  if(!response.ok||!uploadedPath(result?.path))throw Error(result?.error||'Upload failed');
  return {path:result.path,bytes:body.size,reduced:body!==file};
}

const existing=path=>({path,name:path.split('/').at(-1),status:'ready'});

// One slot per selection, not per filename. Keep File objects and cached
// alternate uploads in this draft only. A retry must reuse the same slot.
export class AttachmentUploads {
  rows=[];
  queue=Promise.resolve();
  current=null;
  constructor(upload,changed){
    this.upload=upload;
    this.changed=changed;
  }
  get paths(){return this.rows.flatMap(row=>row.status==='ready'?[row.path]:[])}
  get unfinished(){return this.rows.flatMap((row,index)=>row.status==='ready'?[]:[{index,name:row.name}])}
  get failed(){return this.rows.some(row=>row.status==='failed')}
  get pending(){return this.rows.some(row=>row.status==='pending')}
  get file(){return this.current?.progress}
  reset(paths=[],unfinished=[]){
    const previous=this.rows;
    this.rows=paths.map(existing);
    for(const {index,name} of unfinished)this.rows.splice(index,0,{name,status:'failed',error:'Select this file again'});
    this.current?.controller.abort();
    this.current=null;
    this.queue=Promise.resolve();
    return previous;
  }
  restore(rows){
    const known=new Set(this.paths);
    this.rows.unshift(...rows.filter(row=>!known.has(row.path)));
  }
  attach(path){this.rows.push(existing(path))}
  missing(paths){
    for(const row of this.rows){
      if(paths.has(row.path))Object.assign(row,{path:null,status:'failed',error:'Select this file again'});
    }
  }
  remove(row){
    const i=this.rows.indexOf(row);
    if(i<0)return;
    this.rows.splice(i,1);
    row.controller?.abort();
    this.changed();
  }
  add(files){
    for(const [i,file] of files.entries()){
      const row={name:file.name,file};
      this.rows.push(row);
      this.schedule(row,false,i+1,files.length);
    }
    if(files.length)this.changed();
  }
  retry(row,file=row.file){
    if(!file||!this.rows.includes(row)||row.status!=='failed')return;
    if(!row.file)Object.assign(row,{name:file.name,file});
    this.schedule(row,row.original);
    this.changed();
  }
  switchVersion(row){
    if(!this.rows.includes(row)||!row.small||row.status==='pending')return;
    const original=!row.original;
    if(original&&row.file.size>uploadLimit)return;
    const cached=original?row.full:row.small;
    if(cached)Object.assign(row,{original,path:cached.path,status:'ready',error:null});
    else this.schedule(row,original);
    this.changed();
  }
  schedule(row,original=false,index=1,total=1){
    Object.assign(row,{status:'pending',error:null,original,progress:{index,total,name:row.name}});
    // Serializing decodes bounds the number of live bitmaps and canvases.
    this.queue=this.queue.then(async()=>{
      if(!this.rows.includes(row))return;
      this.current=row;
      row.controller=new AbortController();
      this.changed();
      try{
        const signal=AbortSignal.any([row.controller.signal,AbortSignal.timeout(120000)]);
        const result=await this.upload(row.file,signal,original);
        signal.throwIfAborted();
        if(!this.rows.includes(row))return;
        if(result.reduced)row.small=result;
        else if(row.small)row.full=result;
        else delete row.file;
        row.path=result.path;
        row.status='ready';
      }catch(error){
        if(!this.rows.includes(row))return;
        row.status='failed';
        row.error=error.name==='TimeoutError'?'Upload interrupted':error.message||'Upload failed';
      }finally{
        if(this.current===row){
          this.current=null;
          delete row.controller;
          this.changed();
        }
      }
    });
  }
}
