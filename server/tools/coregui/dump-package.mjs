import fs from "node:fs";
import { zstdDecompressSync } from "node:zlib";
const buf = fs.readFileSync(process.argv[2]); const outDir=process.argv[3];
function lz4(src, size){const out=Buffer.alloc(size);let i=0,o=0;while(i<src.length){const t=src[i++];let l=t>>4;if(l===15){let b;do{b=src[i++];l+=b}while(b===255)}src.copy(out,o,i,i+l);i+=l;o+=l;if(i>=src.length)break;const off=src[i]|(src[i+1]<<8);i+=2;let m=t&15;if(m===15){let b;do{b=src[i++];m+=b}while(b===255)}m+=4;for(let k=0;k<m;k++){out[o]=out[o-off];o++}}return out}
function ints(d,at,n){const r=[];for(let i=0;i<n;i++){const v=(d[at+i]<<24|d[at+n+i]<<16|d[at+2*n+i]<<8|d[at+3*n+i])>>>0;r.push((v>>>1)^-(v&1))}return r}
const cls=new Map(),inst=new Map(),sstr=[];function uints(d,at,n){const r=[];for(let i=0;i<n;i++)r.push((d[at+i]<<24|d[at+n+i]<<16|d[at+2*n+i]<<8|d[at+3*n+i])>>>0);return r}let at=32;
while(at+16<=buf.length){const name=buf.toString("latin1",at,at+4);const c=buf.readUInt32LE(at+4),s=buf.readUInt32LE(at+8);const st=at+16;let d,end;
 if(!c){d=buf.subarray(st,st+s);end=st+s}else{const raw=buf.subarray(st,st+c);d=raw.readUInt32BE(0)===0x28b52ffd?zstdDecompressSync(raw):lz4(raw,s);end=st+c}
 if(name==="INST"){const id=d.readUInt32LE(0),nl=d.readUInt32LE(4),cn=d.toString("utf8",8,8+nl);const n=d.readUInt32LE(9+nl);const ids=ints(d,13+nl,n);let a=0;const list=ids.map(x=>a+=x);cls.set(id,{cn,list});for(const r of list)inst.set(r,{cls:cn,props:{},kids:[]})}
 if(name==="PROP"){const id=d.readUInt32LE(0),nl=d.readUInt32LE(4),pn=d.toString("utf8",8,8+nl);const t=d[8+nl];if(pn==="Source"&&!globalThis.seen){globalThis.seen=1;console.log("srcType",t,d.subarray(9+nl,9+nl+12).toString("hex"))}if((t===1||t===29)&&(pn==="Name"||pn==="Source")){let p=9+nl;for(const r of cls.get(id).list){const l=d.readUInt32LE(p);inst.get(r).props[pn]=(pn==="Source"?d.subarray(p+4,p+4+l):d.toString("utf8",p+4,p+4+l));p+=4+l}}}
 if(name==="SSTR"){const n=d.readUInt32LE(4);let p=8;for(let i=0;i<n;i++){p+=16;const l=d.readUInt32LE(p);sstr.push(d.toString("utf8",p+4,p+4+l));p+=4+l}}
 if(name==="PRNT"){const n=d.readUInt32LE(1);const ch=ints(d,5,n),pa=ints(d,5+4*n,n);let a=0,b=0;for(let i=0;i<n;i++){a+=ch[i];b+=pa[i];const x=inst.get(a);x.parent=b;if(b>=0)inst.get(b).kids.push(a)}}
 at=end;if(name==="END\0")break}
console.log("sstr",sstr.length,[...inst.values()].filter(x=>x.props.Source).length, sstr.slice(0,2).map(x=>x.length));const lines=[];
function walk(r,path){const x=inst.get(r);const p=path+"/"+(x.props.Name??"?");lines.push(x.cls+" "+p);if(x.props.Source){const f=outDir+p.replace(/[^\w\/.-]/g,"_")+".lua";fs.mkdirSync(f.slice(0,f.lastIndexOf("/")),{recursive:true});fs.writeFileSync(f,x.props.Source)}for(const k of x.kids)walk(k,p)}
fs.mkdirSync(outDir,{recursive:true});
for(const [r,x] of inst) if(x.parent===-1||x.parent===undefined) walk(r,"");
fs.writeFileSync(outDir+"/_tree.txt",lines.join("\n"));console.log("instances",lines.length);
