import { pdfToolCatalog as catalog, pdfToolSlug } from './catalog.mjs'
import { recognizePdf } from './ocr-run.mjs'
import { descriptiveMetadata, describeMetadata, recordRevision } from './pdf-metadata.mjs'


const bytes=(...parts)=>{const a=parts.map(p=>typeof p==='string'?new TextEncoder().encode(p):typeof p==='number'?Uint8Array.of(p):new Uint8Array(p)),out=new Uint8Array(a.reduce((s,p)=>s+p.length,0));let pos=0;for(const p of a){out.set(p,pos);pos+=p.length}return out}
function unsignedOnly(d){const {PDFName,PDFDict}=PDFLib;for(let [,o] of d.context.enumerateIndirectObjects())if(o instanceof PDFDict)check(!o.has(PDFName.of('ByteRange')),'This file has a signature. Use an unsigned original.')}
// Match source text operators to decoded glyphs and their on-page locations.
// Refuse ambiguous matches instead of covering original content.
const compact=s=>s.normalize('NFKC').replace(/\s/g,''),pdfNum=x=>String(+x.toFixed(6))
function contentRefs(doc,page){
 const value=page.node.get(PDFLib.PDFName.of('Contents')),arr=doc.context.lookup(value)
 return !value?[]:arr instanceof PDFLib.PDFArray?arr.asArray():[value]
}
function sourceRuns(doc,page){
 const ctx=doc.context, runs=[], stack=[]
 let state={font:null,size:0,tc:0,tw:0,mode:0}, allRefs=new Map()
 for(const p of doc.getPages())for(const r of contentRefs(doc,p))allRefs.set(r,(allRefs.get(r)||0)+1)
 for(const ref of contentRefs(doc,page)){
  const raw=ctx.lookup(ref)
  check(ref instanceof PDFLib.PDFRef&&raw instanceof PDFLib.PDFRawStream,'Unsupported page stream.')
  const data=PDFLib.decodePDFRawStream(raw).decode()
  check(data.length<25000000,'Page too large for text editing.')
  let s='';for(let i=0;i<data.length;i+=16384)s+=String.fromCharCode(...data.subarray(i,i+16384))
  let i=0,params=[]
  const space=()=>{while(i<s.length){if(/[\x00\t\n\f\r ]/.test(s[i]))i++
    else if(s[i]==='%'){while(i<s.length&&!/[\n\r]/.test(s[i]))i++}else break}}
  function token(depth=0){
   check(depth<80&&i<s.length,'Invalid page content.')
   let start=i,c=s[i++],kind='word'
   if(c==='('){kind='string';let n=1
    while(i<s.length&&n){let a=s[i++];if(a==='\\')i++;else if(a==='(')n++;else if(a===')')n--}
    check(!n,'Unterminated text.')
   }else if(c==='<'&&s[i]!=='<'){kind='string';let end=s.indexOf('>',i);check(end>=0,'Invalid hex string.');i=end+1}
   else if(c==='['||c==='<'&&s[i]==='<'){
    kind=c==='['?'array':'dict';const close=c==='['?']':'>>';if(c==='<')i++
    space();while(!s.startsWith(close,i)){token(depth+1);space()}i+=close.length
   }else{
    if(c==='/')kind='name'
    while(i<s.length&&!/[\x00\t\n\f\r ()<>\[\]{}\/%]/.test(s[i]))i++
   }
   let str=s.slice(start,i)
   if(kind==='word'&&/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(str))kind='number'
   return {kind,str,start}
  }
  while(i<s.length){
   space();if(i>=s.length)break
   const t=token(),op=t.str
   if(t.kind!=='word'){params.push(t);continue}
   const last=params.at(-1),number=Number(last?.str)
   if(op==='BI')throw Error('This page contains inline images.')
   if(op==='q')stack.push({...state})
   if(op==='Q')state=stack.pop()||{font:null,size:0,tc:0,tw:0,mode:0}
   if(op==='Tf'){state.font=params.at(-2)?.str;state.size=number}
   if(op==='Tc')state.tc=number
   if(op==='Tw')state.tw=number
   if(op==='Tr')state.mode=number
   if(['Tj','TJ',"'",'"'].includes(op)){
    check(last&&last.kind===(op==='TJ'?'array':'string'),'Unknown text operands.')
    if(op==='"'){state.tw=+params[0].str;state.tc=+params[1].str}
    runs.push({...state,ref,data,start:params[0].start,end:i,shared:allRefs.get(ref)>1,prefix:op==="'"?'T* ':op==='"'?state.tw+' Tw '+state.tc+' Tc T* ':''})
   }
   params=[]
  }
 }
 return runs
}
// Some WebKit builds implement ReadableStream.getReader but not its async
// iterator. Read the same PDF.js text chunks without modifying global APIs.
async function pageTextContent(page){
 if(typeof ReadableStream.prototype[Symbol.asyncIterator]==='function')return page.getTextContent()
 const reader=page.streamTextContent().getReader(),content={items:[],styles:Object.create(null),lang:null}
 let complete=false
 try{
  for(;;){const {done,value}=await reader.read();if(done){complete=true;break}
   content.lang??=value.lang;Object.assign(content.styles,value.styles)
   for(const item of value.items)content.items.push(item)
  }
  return content
 }finally{if(!complete)await reader.cancel().catch(()=>{});reader.releaseLock()}
}
async function editableLines(doc,pdfPage,lib){
 const page=doc.getPage(pdfPage.pageNumber-1),runs=sourceRuns(doc,page)
 const text=await pageTextContent(pdfPage),ops=await pdfPage.getOperatorList({annotationMode:0}),O=lib.OPS
 let fonts=new Map(),font,stack=[],idx=0,inside=0
 for(let k=0;k<ops.fnArray.length;k++){
  let code=ops.fnArray[k],args=ops.argsArray[k]
  if(code===O.paintFormXObjectBegin){inside++;continue}
  if(code===O.paintFormXObjectEnd){inside--;continue}
  if(inside)continue
  if(code===O.save)stack.push(font)
  if(code===O.restore)font=stack.pop()
  if(code===O.setFont)font=args[0]
  if(code!==O.showText)continue
  const r=runs[idx++];check(r&&font,'Text mapping unavailable.')
  let details=fonts.get(font)
  if(!details){let info=pdfPage.commonObjs.has(font)?pdfPage.commonObjs.get(font):{}
   details={id:font,name:info.name||'',glyphs:new Map()};fonts.set(font,details)}
  r.details=details;r.label='';r.advance=0
  for(let g of args[0]){
   if(typeof g==='number'){r.advance-=g;continue}
   r.label+=g.unicode
   r.advance+=g.width+1000*(r.tc+(g.isSpace?r.tw:0))/r.size
   if([...g.unicode].length===1)details.glyphs.set(g.unicode,g)
  }
 }
 check(idx===runs.length,'This page has a complex text layout.')
 const items=text.items.filter(x=>x.str&&compact(x.str)),lines=[]
 const norm=runs.map(r=>compact(r.label)).join('')
 check(norm===items.map(x=>compact(x.str)).join(''),'Text is nested or cannot be matched safely.')
 let j=0,offset=0,limit=0
 for(let item of items){
  const start=offset;offset+=compact(item.str).length
  if(start!==limit)continue
  while(j<runs.length&&!compact(runs[j].label))j++
  const group=[]
  while(j<runs.length&&limit<offset){let r=runs[j++];group.push(r);limit+=compact(r.label).length}
  if(limit!==offset||!group.length)continue
  let r=group[0],style=text.styles[item.fontName],a=item.transform
  if(item.dir!=='ltr'||style?.vertical||item.width<=0||a[0]<=0||a[3]<=0||Math.abs(a[1])+Math.abs(a[2])>.001)continue
  if(group.some(b=>b.shared||b.font!==r.font||b.details.id!==item.fontName||b.mode>2||b.size<=0||!Number.isFinite(b.advance)||b.size!==r.size))continue
  if(!r.font?.startsWith('/')||!/^[\x21-\x7e]+$/.test(r.font))continue
  const fd=page.node.Resources()?.lookup(PDFLib.PDFName.of('Font'))?.lookup(PDFLib.PDFName.of(r.font.slice(1)))
  const subtype=fd?.get(PDFLib.PDFName.of('Subtype'))?.toString(),encoding=fd?.get(PDFLib.PDFName.of('Encoding'))?.toString()
  let len=subtype==='/Type0'?(encoding==='/Identity-H'?4:0):2
  const face=r.details.name
  const family=/times|serif(?!.*sans)/i.test(face)&&!/sans/i.test(face)?'Times':/courier|mono/i.test(face)?'Courier':'Helvetica'
  const bold=/bold|black|heavy/i.test(face),italic=/italic|oblique/i.test(face)
  lines.push({id:pdfPage.pageNumber+':'+lines.length,page:pdfPage.pageNumber,text:item.str,group,len,face,family,bold,italic,
   x:a[4],y:a[5],w:item.width,h:a[3],ascent:style?.ascent||.8})
 }
 return lines
}
function standardFace(l){
 const style=l.bold?(l.italic?'BoldItalic':'Bold'):l.italic?'Italic':''
 return l.family==='Times'?'Times-'+(style||'Roman'):l.family+(style?'-'+style.replace('Italic','Oblique'):'')
}
async function writeEdits(original,edits){
 const doc=await PDFLib.PDFDocument.load(original.slice(),{updateMetadata:false})
 unsignedOnly(doc)
 const patches=new Map(),fonts=new Map(),names=new Map()
 for(const {line,text,fit,face,points} of edits.values()){
  const r=line.group[0],page=doc.getPage(line.page-1),glyphs=[...text].map(c=>r.details.glyphs.get(c))
  let fontName=r.font,encoded='',advance=0
  const originalOK=line.len&&glyphs.every(g=>g&&g.originalCharCode>=0&&g.originalCharCode<16**line.len)
  if(text&&face==='Auto'&&originalOK){
   for(let g of glyphs){encoded+=g.originalCharCode.toString(16).padStart(line.len,'0');advance+=g.width}
  }else if(text){
   let family=face==='Auto'?standardFace(line):face
   if(!fonts.has(family))fonts.set(family,await doc.embedFont(family))
   let f=fonts.get(family),key=line.page+':'+family
   if(!names.has(key))names.set(key,page.node.newFontDictionary('Folio',f.ref).toString())
   fontName=names.get(key)
   try{encoded=f.encodeText(text).asString();advance=[...text].reduce((w,c)=>w+f.widthOfTextAtSize(c,1000),0)}
   catch{throw Error('The selected font cannot encode that text. Try characters already used in this PDF.')}
  }
  const spacing=1000*([...text].length*r.tc+(text.split(' ').length-1)*r.tw)/r.size
  let available=line.group.reduce((s,b)=>s+b.advance,0)
  let requested=points?points/line.h:1
  let ratio=fit&&advance>0?Math.min(requested,(available-spacing)/advance):requested
  check(ratio>.1||!text,'Replacement too long. Shorten it or disable Fit.')
  const size=text?ratio*r.size:r.size
  for(let [k,b] of line.group.entries()){
   let replacement=b.prefix
   if(k===0&&text){
    const changed=fontName!==b.font||ratio!==1
    if(changed)replacement+=fontName+' '+pdfNum(size)+' Tf '
    replacement+='[<'+encoded+'> '+pdfNum(advance+(spacing-b.advance)/ratio)+'] TJ'
    if(changed)replacement+=' '+b.font+' '+pdfNum(b.size)+' Tf'
   }else replacement+='['+pdfNum(-b.advance)+'] TJ'
   let id=b.ref.toString()
   if(!patches.has(id))patches.set(id,[])
   patches.get(id).push({...b,replacement})
  }
 }
 for(let changes of patches.values()){
  changes.sort((a,b)=>a.start-b.start)
  let data=changes[0].data,pos=0,parts=[]
  for(let c of changes){check(c.start>=pos,'Overlapping text changes.');parts.push(data.subarray(pos,c.start),new TextEncoder().encode(' '+c.replacement+' '));pos=c.end}
  parts.push(data.subarray(pos))
  doc.context.assign(changes[0].ref,doc.context.flateStream(bytes(...parts)))
 }
 return doc.save({updateFieldAppearances:false})
}

let editor=null
function disposeEditor(){
 const e=editor;editor=null
 if(e){e.pdf?.destroy();if(e.preview&&e.preview!==e.pdf)e.preview.destroy()}
 $('modal').classList?.remove('editing')
 $('go').disabled=false;$('go').textContent='Process'
 $('files').hidden=false;$('drop').hidden=false
}
function confirmClose(){return !editor||(!editor.changes.size&&!editor.active&&!metadataDirty(editor))||confirm('Close this PDF? Unsaved edits will be lost.')}
const editorUI=`<section id="workbench" hidden>
<div id="bar"><button id="previous">Previous</button><label>Page <input type="number" min="1" id="current"></label><span id="total"></span><button id="next">Next</button><select aria-label="Zoom" id="zoom"><option value="0">Fit width</option><option value="1">100%</option><option value="1.5">150%</option><option value="2">200%</option><option value="3">300%</option></select><button id="undo">Undo</button><button id="redo">Redo</button><button id="metaToggle" aria-expanded="false" aria-controls="editorMetadata">Metadata</button><button id="originalCopy">Download original</button><button id="finish" class="primary">Save edited PDF</button></div>
<div id="mode"><span id="help" role="status"></span><div id="format" hidden><select id="typeface" aria-label="Replacement font"><option value="Auto">Auto (source or fallback)</option><option>Helvetica</option><option>Helvetica-Bold</option><option>Helvetica-Oblique</option><option>Helvetica-BoldOblique</option><option>Times-Roman</option><option>Times-Bold</option><option>Times-Italic</option><option>Times-BoldItalic</option><option>Courier</option><option>Courier-Bold</option><option>Courier-Oblique</option></select><label><input type="number" min="1" max="1000" step="0.1" id="points" aria-label="Font size in points"> pt</label><label><input id="fit" type="checkbox" checked>Fit width</label><button id="eraseText">Delete</button><button id="cancelEdit">Cancel edit</button><button id="apply">Done</button><span id="fontStatus" role="status"></span></div></div>
<section id="editorMetadata" hidden aria-label="Document metadata"><h3>Document metadata</h3><p>The original creation record is retained. Edited exports record ToolsHub as producer and the actual modification date. Download original returns the unchanged input file.</p><label id="metaKeepLabel"><input type="checkbox" id="metaKeep" checked> Include descriptive metadata in the edited copy</label><div id="metaFields"><label>Title<input id="editMetaTitle" maxlength="1000"></label><label>Author<input id="editMetaAuthor" maxlength="1000"></label><label>Subject<input id="editMetaSubject" maxlength="1000"></label><label>Keywords<input id="editMetaKeywords" maxlength="1000"></label></div><p>Unchecking clears these four fields from the editable Info/XMP properties only. This is not secure metadata removal or redaction.</p><details><summary>Inspect all readable source metadata</summary><pre id="metaInspect">Reading metadata…</pre></details><button id="metaClose">Return to page</button></section>
<div id="pasteboard"><div id="paper"></div></div><div id="info"><span id="summary"></span><span id="docName"></span><a id="editorDownload" class="download" hidden>Download edited copy</a></div></section>`
const metaKeys=['title','author','subject','keywords']
const metaId=key=>'editMeta'+key[0].toUpperCase()+key.slice(1)
function editorMetadata(e){
 const keep=$('metaKeep')?.checked
 return Object.fromEntries(metaKeys.map(k=>[k,keep?$(metaId(k)).value:'']))
}
function metadataDirty(e){
 if(!e?.sourceMeta||!$('metaKeep'))return false
 const current=editorMetadata(e)
 return metaKeys.some(k=>current[k]!==e.sourceMeta[k])
}
function openMetadata(e,show){
 if(editor!==e)return
 $('editorMetadata').hidden=!show
 $('metaToggle').setAttribute('aria-expanded',String(show))
 $('pasteboard').hidden=show
 syncBar(e)
 if(!show)$('metaToggle').focus()
 else $('metaKeep').focus()
}
function downloadOriginal(e){
 const link=document.createElement('a'),url=URL.createObjectURL(e.file)
 link.href=url;link.download=e.file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
 e.message='Original file downloaded unchanged. Your edits are still in this session.';syncBar(e)
}
async function withDraft(e,action){
 if(editor!==e||e.busy)return false
 if(e.active&&!await applyLine(e))return false
 if(editor!==e)return false
 await action()
 return true
}
async function finishEditor(e){
 await withDraft(e,async()=>{
  if(!e.changes.size&&!metadataDirty(e))return
  e.busy=true;e.message='Saving edited copy…';syncBar(e)
  try{
   const doc=await PDFLib.PDFDocument.load((e.output||e.original).slice(),{updateMetadata:false})
   unsignedOnly(doc)
   const metadata=editorMetadata(e),changedKeys=$('metaKeep').checked?metaKeys.filter(k=>metadata[k]!==e.sourceMeta[k]):metaKeys
   const warning=recordRevision(doc,metadata,e.changes.size?'Text edited':'Descriptive metadata edited',PDFLib,changedKeys)
   const output=await doc.save({updateFieldAppearances:false})
   if(editor!==e)return
   clear();save(output,'pdf');const generated=$('out').querySelector('a'),link=$('editorDownload');link.href=generated.href;link.download=generated.download;link.hidden=false;link.click()
   e.message='Edited PDF download requested. Review the copy before sharing.'+(warning?' '+warning:'')
  }catch(err){e.message=err.message||String(err)}
  finally{e.busy=false;syncBar(e)}
 })
}

async function startEditor(file){
 disposeEditor()
 $('go').disabled=true;$('go').textContent='Save PDF'
 if(!file){$('workbench').hidden=true;return}
 const e=editor={file,page:1,changes:new Map(),past:[],future:[],cache:new Map(),targets:new Map(),busy:true}
 $('status').textContent='Opening PDF…'
 try{
  e.original=await file.arrayBuffer()
  e.doc=await PDFLib.PDFDocument.load(e.original.slice(0),{updateMetadata:false})
  unsignedOnly(e.doc)
  e.lib=await import(assets.pdf)
  e.pdf=await readPDF(file)
  if(editor!==e){await e.pdf.destroy();return}
  e.preview=e.pdf
  const sourceProperties=await e.pdf.getMetadata().catch(()=>({}))
  if(editor!==e)return
  e.sourceMeta=descriptiveMetadata(e.doc,sourceProperties.metadata)
  for(const k of metaKeys)$(metaId(k)).value=e.sourceMeta[k]
  $('metaKeep').checked=true; $('editorMetadata').hidden=true;$('pasteboard').hidden=false
  const syncMeta=()=>{clear();for(const k of metaKeys)$(metaId(k)).disabled=!$('metaKeep').checked;syncBar(e)}
  $('metaKeep').onchange=syncMeta;for(const k of metaKeys)$(metaId(k)).oninput=syncMeta
  $('metaToggle').onclick=()=>withDraft(e,()=>openMetadata(e,$('editorMetadata').hidden))
  $('metaClose').onclick=()=>openMetadata(e,false)
  $('originalCopy').onclick=()=>downloadOriginal(e)
  describeMetadata(e.pdf,e.doc,file).then(text=>{if(editor===e)$('metaInspect').textContent=text},()=>{if(editor===e)$('metaInspect').textContent='Some source metadata could not be read.'})
  $('modal').classList.add('editing');$('workbench').hidden=false;$('files').hidden=true;$('drop').hidden=true
  $('docName').textContent=file.name
  $('current').max=e.pdf.numPages;$('total').textContent='of '+e.pdf.numPages
  $('previous').onclick=()=>withDraft(e,()=>paint(e,e.page-1));$('next').onclick=()=>withDraft(e,()=>paint(e,e.page+1))
  $('current').onchange=()=>{const n=Math.min(e.pdf.numPages,Math.max(1,Math.floor(num('current'))));withDraft(e,()=>paint(e,n)).then(ok=>{if(!ok&&editor===e)$('current').value=e.page})}
  $('zoom').onchange=()=>withDraft(e,()=>paint(e,e.page))
  $('cancelEdit').onclick=()=>cancelLine(e,true)
  $('eraseText').onclick=()=>{if(e.active){e.active.input.value='';applyLine(e,true)}}
  $('apply').onclick=()=>applyLine(e,true)
  $('undo').onclick=()=>withDraft(e,()=>historyMove(e,e.past,e.future))
  $('redo').onclick=()=>withDraft(e,()=>historyMove(e,e.future,e.past))
  $('finish').onclick=()=>finishEditor(e)
  $('status').textContent='';await paint(e,1)
 }catch(err){if(e===editor){disposeEditor();$('workbench').hidden=true;$('status').textContent=err.message||String(err);$('go').disabled=true}}
}
function syncBar(e){
 if(editor!==e)return
 let lock=e.busy
 const metaOpen=!$('editorMetadata').hidden
 for(let id of ['previous','current','next','zoom','undo','redo','finish','metaToggle','originalCopy'])$(id).disabled=lock
 $('previous').disabled=lock||metaOpen||e.page===1;$('next').disabled=lock||metaOpen||e.page===e.pdf.numPages
 $('current').disabled=lock||metaOpen;$('zoom').disabled=lock||metaOpen
 $('undo').disabled=lock||metaOpen||(!e.past.length&&!e.active);$('redo').disabled=lock||metaOpen||!e.future.length
 $('finish').disabled=lock||(!e.changes.size&&!e.active&&!metadataDirty(e))
 $('metaKeep').disabled=lock;for(const k of metaKeys)$(metaId(k)).disabled=lock||!$('metaKeep').checked
 if(e.active)e.active.input.disabled=lock
 $('format').hidden=!e.active;$('format').inert=e.busy
 const fallbacks=[...e.changes.values()].filter(c=>c.text&&c.face==='Auto'&&!sourceGlyphsAvailable(c.line,c.text)).length
 $('summary').textContent=e.changes.size+' change'+(e.changes.size===1?'':'s')+' across '+new Set([...e.changes.values()].map(x=>x.line.page)).size+' pages'+(fallbacks?' · '+fallbacks+' standard-font fallback'+(fallbacks===1?'':'s'):'')
 $('help').textContent=e.message
}
async function paint(e,n){
 if(editor!==e)return
 e.busy=true;e.message='Rendering page…';syncBar(e)
 try{
  const source=await e.pdf.getPage(n),page=await e.preview.getPage(n)
  if(!e.cache.has(n)){
   try{e.cache.set(n,await editableLines(e.doc,source,e.lib))}
   catch(err){e.cache.set(n,[])}
  }
  let lines=e.cache.get(n),base=page.getViewport({scale:1}),width=Math.max(240,$('pasteboard').clientWidth-44)
  let scale=num('zoom')||Math.min(2,width/base.width)
  scale=Math.min(scale,6000/Math.max(base.width,base.height))
  const viewport=page.getViewport({scale}),ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(16000000/(viewport.width*viewport.height)))
  let canvas=document.createElement('canvas')
  canvas.width=Math.ceil(viewport.width*ratio);canvas.height=Math.ceil(viewport.height*ratio)
  await page.render({canvasContext:canvas.getContext('2d'),viewport,transform:[ratio,0,0,ratio,0,0]}).promise
  if(editor!==e)return
  let sheet=$('paper');sheet.style.width=viewport.width+'px';sheet.style.height=viewport.height+'px';sheet.replaceChildren(canvas)
  if(e.page!==n)$('pasteboard').scrollTo(0,0)
  e.page=n;$('current').value=n;e.targets=new Map()
  for(let line of lines){
   const change=e.changes.get(line.id),target=document.createElement('button')
   const [x,y]=viewport.convertToViewportPoint(line.x,line.y+line.ascent*line.h)
   const px=scale*(page.userUnit||1)
   target.className='textTarget'+(change?' changed':'')
   target.title=change?change.text||'Deleted text':line.text
   target.setAttribute('aria-label','Edit '+target.title)
   Object.assign(target.style,{left:x+'px',top:y+'px',width:Math.max(5,line.w*px)+'px',height:Math.max(6,line.h*px*1.08)+'px',transform:'rotate('+viewport.rotation+'deg)'})
   target.onclick=()=>selectLine(e,line.id)
   e.targets.set(line.id,{line,target,px});sheet.append(target)
  }
  e.message=e.hint=lines.length?'Select any outlined text. Selecting another line, changing page, or saving commits the current edit. Changes appear in green.':'No safely editable text here. Scans, outlines and complex text layouts are read-only.'
 }catch(err){e.message='Page unavailable. '+err.message;$('current').value=e.page}
 finally{e.busy=false;syncBar(e)}
}
async function selectLine(e,id){
 if(e.active?.line.id===id){e.active.input.focus();return}
 await withDraft(e,()=>{const entry=e.targets.get(id);if(entry)beginLine(e,entry.line,entry.target,entry.px)})
}
function sourceGlyphsAvailable(line,text){
 const r=line.group[0]
 return !!line.len&&[...text].every(c=>{const g=r.details.glyphs.get(c);return g&&g.originalCharCode>=0&&g.originalCharCode<16**line.len})
}
function updateFontStatus(e){
 if(!e.active)return
 const {line,input}=e.active,face=val('typeface'),text=input.value
 const available=sourceGlyphsAvailable(line,text)
 const source=line.face||'Unknown source font'
 $('fontStatus').textContent=!text?'Text will be removed.':face!=='Auto'?'Source: '+source+' · Output: '+face:available?'Source: '+source+' · Source glyphs available; review the rendered preview.':'Source: '+source+' · Some glyphs unavailable; output will use '+standardFace(line)+'. The replacement may look different.'
}
function beginLine(e,line,target,px){
 if(e.busy||e.active)return
 clear()
 let current=e.changes.get(line.id),input=document.createElement('input')
 input.className='inlineEdit';input.type='text';input.setAttribute('aria-label','Edit selected text');input.autocomplete='off'
 input.value=current?current.text:line.text
 Object.assign(input.style,{left:target.style.left,top:target.style.top,transform:target.style.transform,width:Math.max(110,line.w*px+16)+'px',fontSize:Math.max(14,line.h*px)+'px',fontWeight:line.bold?'bold':'normal',fontStyle:line.italic?'italic':'normal',fontFamily:line.family==='Times'?'serif':line.family==='Courier'?'monospace':'Arial'})
 $('points').value=current?.points||pdfNum(line.h);$('typeface').value=current?.face||'Auto';$('fit').checked=current?.fit??true
 e.active={line,input};$('paper').append(input)
 e.message='Edit text, then select another line or save. Done and Enter also commit; Escape cancels.'
 syncBar(e);updateFontStatus(e)
 input.oninput=()=>updateFontStatus(e);$('typeface').onchange=()=>updateFontStatus(e)
 input.onkeydown=ev=>{if(ev.isComposing)return;if(ev.key==='Enter'){ev.preventDefault();applyLine(e,true)}if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();cancelLine(e,true)}}
 input.focus();input.select()
}
function cancelLine(e,focus=false){
 const id=e.active?.line.id
 e.active?.input.remove();e.active=null;e.message=e.hint;syncBar(e)
 if(focus)e.targets.get(id)?.target.focus()
}
async function applyLine(e,focus=false){
 if(!e.active||e.busy)return false
 const {line,input}=e.active,text=input.value,face=val('typeface'),fit=$('fit').checked
 const points=num('points')
 if(text&&(!(points>=1)||points>1000)){e.message='Use a font size from 1 to 1000 points.';syncBar(e);return false}
 const next=new Map(e.changes)
 if(text===line.text&&face==='Auto'&&points===+pdfNum(line.h))next.delete(line.id)
 else next.set(line.id,{line,text,face,fit,points})
 const prev=e.changes,old=prev.get(line.id),now=next.get(line.id)
 if(!old&&!now||old&&now&&['text','face','fit','points'].every(k=>old[k]===now[k])){cancelLine(e,focus);return true}
 const committed=await updatePreview(e,next,()=>{e.past.push({state:prev,page:e.page});e.future=[];cancelLine(e)},e.page)
 if(committed&&focus)e.targets.get(line.id)?.target.focus()
 return committed
}
async function historyMove(e,from,to){
 if(e.busy||e.active||!from.length)return
 const entry=from.at(-1),prev=e.changes
 await updatePreview(e,entry.state,()=>{to.push({state:prev,page:entry.page});from.pop()},entry.page)
}
async function updatePreview(e,edits,commit,n){
 e.busy=true;e.message='Updating PDF…';syncBar(e);clear()
 try{
  let output=edits.size?await writeEdits(e.original,edits):null
  let preview=output?await readPDF(new Blob([output])):e.pdf
  if(editor!==e){if(preview!==e.pdf)await preview.destroy();return false}
  const old=e.preview
  commit();e.changes=edits;e.preview=preview;e.output=output
  if(old!==e.pdf)old.destroy()
  await paint(e,n);return editor===e
 }catch(err){e.message=err.message||String(err);e.busy=false;syncBar(e);e.active?.input.focus();return false}
}



const $=id=>document.getElementById(id), icons=()=>window.lucide?.createIcons()
const appearance=$('appearance')
if(appearance){
 const syncAppearance=()=>appearance.value=window.ToolsHubTheme?.mode||'system'
 syncAppearance()
 document.addEventListener('toolshub:theme',syncAppearance)
 appearance.addEventListener('change',()=>window.ToolsHubTheme?.set(appearance.value))
}

const groups=['All tools','Organize','Edit & sign','Convert','Optimize & inspect','Favorites'],colors=['#7149e9,#eee9ff','#ef5167,#ffe9ed','#099873,#dcf7ef','#3476df,#e4efff','#dc8216,#fff0d9','#4273e9,#e6eeff','#9544d9,#f4e7ff','#079ca5,#dff7f8']
const unavailable = globalThis.isSecureContext === false || !globalThis.crypto?.subtle ? new Set([46,47,48]) : new Set()
let group=0,fav=[],list=[],url,job
try{fav=JSON.parse(localStorage.folioStars||'[]')}catch{}
// Keep the category controls mounted so changing filters preserves focus.
const categoryButtons=groups.slice(0,5).map((name,i)=>{
 const b=document.createElement('button')
 b.type='button';b.textContent=name;b.onclick=()=>choose(i)
 return b
})
$('tabs').replaceChildren(...categoryButtons)
function render(restoreStar=null){
 for(const [i,b] of [...categoryButtons,$('favs')].entries()){
  b.classList.toggle('active',group===i)
  b.setAttribute('aria-pressed',String(group===i))
 }
 $('grid').replaceChildren()
catalog.forEach(([name,desc,icon,g],i)=>{
if(unavailable.has(i)||(group===5?!fav.includes(i):group&&group!=g)||!(name+' '+desc).toLowerCase().includes($('q').value.trim().toLowerCase()))return
let el=document.createElement('div'),[c,bg]=colors[i%8].split(',')
el.className='card'
el.innerHTML='<button><span class=tile style="--c:'+c+';--bg:'+bg+'"><i data-lucide="'+icon+'"></i></span><h3>'+name+'</h3><p>'+desc+'</p></button><button aria-label="Favorite '+name+'" aria-pressed="'+fav.includes(i)+'" class="star '+(fav.includes(i)?'saved':'')+'"><i data-lucide=star></i></button>'
el.firstChild.onclick=()=>openTool(i)
const star=el.lastChild
star.dataset.tool=String(i)
star.onclick=()=>{
 const restore=document.activeElement===star?{tool:i,position:[...$('grid').querySelectorAll('.star')].indexOf(star)}:null
 fav=fav.includes(i)?fav.filter(x=>x!==i):[...fav,i]
 try{localStorage.folioStars=JSON.stringify(fav)}catch{}
 render(restore)
}
$('grid').append(el)})
if(!$('grid').children.length)$('grid').textContent=group===5?'Star a tool to save it here.':'No matching tools.'
icons()
if(restoreStar){
 const remaining=[...$('grid').querySelectorAll('.star')]
 const same=remaining.find(b=>Number(b.dataset.tool)===restoreStar.tool)
 const target=same||remaining[Math.min(restoreStar.position,remaining.length-1)]||$('favs')
 target.focus()
}}
function choose(i){group=i;$('q').value='';render()}
$('home').onclick=()=>choose(0);$('favs').onclick=()=>choose(5);$('q').oninput=()=>render();render()
const val=id=>$(id)?.value||'',num=id=>Number(val(id)),field=(id,label,v='',type='text')=>'<label>'+label+'<input id="'+id+'" type="'+type+'" value="'+v+'"></label>',select=(id,label,values)=>'<label>'+label+'<select id="'+id+'">'+values.map(v=>'<option>'+v+'</option>').join('')+'</select></label>'
function clear(){if(url)URL.revokeObjectURL(url);if($('editorDownload')){$('editorDownload').hidden=true;$('editorDownload').removeAttribute('href')}$('out').replaceChildren();$('status').textContent=''}
function showFiles(){clear();if(isStudio()&&job!==3){startDesk();return}if(job===3)startEditor(list[0]);$('files').replaceChildren();list.forEach((f,i)=>{let r=document.createElement('div');r.className='row';let s=document.createElement('span');s.dir='auto';s.textContent=f.name;r.append(s);for(let [t,a] of [['Earlier',()=>list.splice(i-1,0,list.splice(i,1)[0])],['Remove',()=>list.splice(i,1)]]){if(!i&&t==='Earlier')continue;let b=document.createElement('button');b.textContent=t;b.onclick=()=>{a();showFiles()};r.append(b)}$('files').append(r)})}
function add(fs){
if(isStudio()&&Array.from(fs).some(f=>!($('pick').accept.split(',').some(x=>x.startsWith('.')?f.name.toLowerCase().endsWith(x):f.type===x||/\.(jpe?g|png)$/i.test(f.name))))){$('status').textContent='Choose '+supported(job).toLowerCase()+'.';return}
if(fs.length)list=$('pick').multiple?[...list,...fs]:[fs[0]];showFiles()}
$('pick').onchange=e=>{add(e.target.files);e.target.value=''}
$('drop').ondragover=e=>e.preventDefault();$('drop').ondrop=e=>{e.preventDefault();add(e.dataTransfer.files)}
$('drop').onclick=e=>{
 if(e.target===$('pick'))return
 e.preventDefault()
 $('pick').click()
}
$('close').onclick=()=>{if(confirmClose())$('modal').close()}
$('modal').addEventListener?.('cancel',ev=>{if(!confirmClose())ev.preventDefault()})
$('modal').onclose=()=>{resetDesk();disposeEditor();list=[];clear();$('opts').replaceChildren();$('files').replaceChildren()}
function openTool(i){
if(unavailable.has(i))return
job=i;let is=(...a)=>a.includes(i)
$('title').textContent=catalog[i][0];$('desc').textContent=catalog[i][1]
$('pick').multiple=is(0,5,17,34,42);$('pick').accept=is(5,17)?'image/jpeg,image/png':i===16?'.txt':is(41,51)?'.docx':'.pdf'
let h=''
if(i===3){h=editorUI;$('go').disabled=true;$('go').textContent='Save PDF';$('desc').textContent='Choose a PDF to edit its existing text. Scanned pages and complex layouts may be read-only. Keep your original. Text editing is not secure redaction.'}
if(i===46)h+=field('password','New password (10–127 printable ASCII characters)','','password')+field('again','Confirm password','','password')+'<p id=passwordNote role=status></p><p>Keep the original until you have reopened the encrypted copy. ToolsHub cannot recover your password.</p>'
if(i===47)h+=field('password','Current password','','password')+'<p>Only open files you are authorized to use. The exported copy is unencrypted and does not retain digital signatures.</p>'
if(i===48)h+='<p>Sign an unsigned PDF on this device using an X.509 certificate and matching RSA key (2048 bits or larger). Supply separate PEM files. Never share your private key. This tool verifies the key match only. Check expiry, chain trust and signing authority separately. No trusted timestamp is added.</p><label>Certificate (PEM)<input accept=".pem,.crt,.cer" style="display:block" id=certificate type=file></label><label>Unencrypted PKCS#8 private key (PEM)<input accept=".pem,.key" style="display:block" id=keyfile type=file></label>'
if(is(49,50))h+='<p>Preserves the appearance as images. Text is not editable. Mixed slide sizes are fitted to the first slide.</p>'
if(i===51)h+='<p>Only for unchanged DOCX files made with ToolsHub’s layout export. Edits in Word are not imported.</p>'
if(i===39)h+='<p>English recognition. The language model loads once requested; your PDF stays on this device. Stop OCR at any time without changing the original.</p>'
if(is(1,7,8,9,10,11,12,13,19,37))h+=field('range','Pages in order, e.g. 1-3,5,7',is(9,19,37)?'':'all')
if(is(52,6,20,28,29,30))h+=field('page',i===20?'Insert after page':'Page',1,'number')
if(is(52,11))h+=field('txt','Text',i===11?'DRAFT':'')+field('size','Font size in points',i===11?48:18,'number')+field('color','Ink','#382e70','color')
if(is(28,44))h+='<button type=button class=drop id=extraChoose aria-describedby=filename>Choose '+(i===28?'image':'attachment')+'</button><input id=extra type=file hidden '+(i===28?'accept="image/png,image/jpeg"':'')+'><span id=filename dir=auto role=status></span>'
if(i===6)h+='<p>Draw below. This is a visual signature only.</p><canvas width=900 height=240 id=pad></canvas><button id=erase>Clear signature</button>'
if(is(52,6,28,29,30)){h+='<p>Position in % from the top left of an unrotated page. Check the result before sharing.</p>'+field('x','Left %',10,'number')+field('y','Top %',20,'number');if(i!==52)h+=field('w','Width %',30,'number');if(is(29,30))h+=field('h','Height %',6,'number')}
if(i===7)h+=select('angle','Clockwise rotation',[90,180,270])
if(is(0,1,8,9,10,18,19,34,35,36,37))h+='<p>Copying pages can discard form behavior, bookmarks and digital signatures. Keep the original.</p>'
if(i===13)h+=field('margin','Inset from visible edges (points)',20,'number')+
 '<p id=cropScope>Cropping changes what is visible. Hidden content remains recoverable. This is not redaction.</p>'
if(i===43)h+='<p>The Page column uses original page numbers. Pages with no extractable text are omitted.</p>'
if(i===23)h+=field('meta','Title')+field('author','Author')+field('subject','Subject')+field('keywords','Keywords')+'<p>Source creation details are retained; revised files record the actual modification date and ToolsHub as producer.</p><details><summary>Inspect source metadata</summary><pre id=sourceMetadata>Choose a PDF.</pre></details>'
if(i===27)h+=select('paper','Paper',['A4','Letter'])+
  '<p id=resizeScope>Fits the visible page onto new paper without stretching it. Form fields are flattened. Links and comments are removed; pages containing only annotations may be blank. This is not redaction. Keep the original.</p>'
if(i===33)h+='<div id=formPanel></div><textarea hidden id=values>{}</textarea>'
if(i===45)h+='<pre id=attachmentNames></pre>'
if(is(2,4,31))h+=select('quality','Image quality (%)',i===2?[62,45,75,88]:[94,85,75,100])
if(is(4,14,31,39,49,50))h+=select('scale','Resolution in DPI',[144,96,200,300])
if(is(4,14,31,39,40,43,15,38,49,50))h+=field('range','Pages to convert','all')
if(is(5,17))h+=select('paper','Page size',['Fit image','A4','Letter'])+select('padding','Margins in points',[0,12,24,36])
if(i===11)h+=select('opacity','Opacity (%)',[28,15,40,60,80,100])
if(i===12)h+=field('firstNumber','Start numbering at',1,'number')+select('placement','Number position',['Bottom center','Top center','Bottom right','Top right'])+field('prefix','Prefix')+field('size','Font size',12,'number')+field('color','Ink','#09123a','color')
if(is(8,9,19,7,10,37,1,11,12,13))h+='<p>Click page thumbnails to select or remove pages. You can also enter a range, such as 1-4,7.</p>'
if(i===8)h+='<p>Drag thumbnails to change the order. Numbers on each thumbnail show its position in the output.</p>'
if(is(34,0,42,5,17))h+='<p>Drag file names to reorder them, or use Earlier and Later.</p>'
if(i===29)h+=field('highlightColor','Highlight color','#ffdf00','color')+select('opacity','Opacity (%)',[35,20,50,65])
if(is(6,28,52))h='<p>Click the page to position your item. Review the result before downloading.</p>'+h
if(is(29,30))h='<p>Drag on the page to mark a rectangle.</p>'+h
if(i===29)h+='<p>Only the selected page receives the highlight.</p>'
if(i===24)h+='<p>This clears the editable title, author, subject and keywords only. Revision provenance is retained; this is not secure redaction or removal of all metadata, attachments or comments.</p>'
if(i===22)h+='<p>Review the document properties and dimensions for each page.</p>'
if(i===42)h+='<p>Compares extracted text at the same page numbers. The report skips pages with no extractable text. Put the original first and the revised PDF second.</p>'
if(i===16||i===41)h+=select('textFont','Typeface',['Helvetica','Times-Roman','Courier'])+select('pointSize','Text size',[12,10,14,16,18])

if(is(2,25,26,47))h+='<p>Output will be image-only. Text selection, links and form behavior will be lost.</p>'+select('scale','Resolution in DPI',i===2?[96,72,144]:[144,96,216])
if(i===30)h+=select('scale','Resolution in DPI',[144,96,216])+'<p id=redactionScope>This masks one area on one page and creates an image-only copy of every page. Text selection, links and form fields will be lost. Check all pages for repeated information before sharing, and keep the original.</p>'
if(is(16,41,52,11,33))h+='<p>Use standard Western European text. Unsupported characters may fail.</p>'
if(is(40,43,42))h+='<p>Text only. Layout, images and scanned content are excluded.</p>'
if(i===41)h+='<p>Plain text only. For original layout, images, or languages such as Urdu, use Word’s own PDF export.</p>'
$('opts').innerHTML=h
if(is(46,47)){
 $('password').autocomplete=i===46?'new-password':'off'
 if($('again'))$('again').autocomplete='new-password'
}
const scope=({13:'cropScope',27:'resizeScope',30:'redactionScope'})[i]
if(scope)$('go').setAttribute('aria-describedby',scope);else $('go').removeAttribute('aria-describedby')
if($('extra')){
 $('extraChoose').onclick=()=>$('extra').click()
 $('extra').onchange=()=>$('filename').textContent=$('extra').files[0]?.name||''
}
if(i===6){let p=$('pad'),c=p.getContext('2d');c.lineWidth=5;c.lineCap='round';let pt=e=>[e.offsetX*900/p.clientWidth,e.offsetY*240/p.clientHeight];p.onpointerdown=e=>{p.setPointerCapture(e.pointerId);c.beginPath();c.moveTo(...pt(e))};p.onpointermove=e=>{if(p.hasPointerCapture(e.pointerId)){c.lineTo(...pt(e));c.stroke();p.dataset.signed=1}};p.onpointerup=()=>{invalidate();overlay()};$('erase').onclick=()=>{c.clearRect(0,0,900,240);delete p.dataset.signed;invalidate();overlay()}}
initDesk(i);$('modal').showModal()}
function pages(s,n){if(s.trim().toLowerCase()==='all')return Array.from({length:n},(_,i)=>i)
let total=0;return s.split(',').flatMap(r=>{let m=r.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/),a=+m?.[1],b=+(m?.[2]||a);if(!(a>=1&&b>=a&&b<=n))throw Error('Enter pages from 1 to '+n);check((total+=b-a+1)<=20000,'Select at most 20,000 pages.');return Array.from({length:b-a+1},(_,i)=>i+a-1)})}
function check(ok,msg){if(!ok)throw Error(msg)}
function save(data,ext){let blob=data instanceof Blob?data:new Blob([data],{type:ext==='pdf'?'application/pdf':'application/octet-stream'});url=URL.createObjectURL(blob);let a=document.createElement('a');a.href=url;a.className='download';a.download=nameFor(ext);a.textContent='Download '+ext.toUpperCase()+' · '+formatSize(blob.size);$('out').append(a);$('status').textContent='Ready.';resultReady(blob,ext)}
const wordNamespaces=new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main','http://purl.oclc.org/ooxml/wordprocessingml/main'])
const wordRevisions=new Set(('ins del delText delInstrText moveFrom moveTo moveFromRangeStart moveFromRangeEnd moveToRangeStart moveToRangeEnd customXmlInsRangeStart customXmlInsRangeEnd customXmlDelRangeStart customXmlDelRangeEnd customXmlMoveFromRangeStart customXmlMoveFromRangeEnd customXmlMoveToRangeStart customXmlMoveToRangeEnd pPrChange rPrChange sectPrChange tblPrChange tblPrExChange tblGridChange trPrChange tcPrChange cellIns cellDel cellMerge numberingChange').split(' '))
const wordConflictRevisions=new Set(('conflictIns conflictDel customXmlConflictInsertionRangeStart customXmlConflictInsertionRangeEnd customXmlConflictDeletionRangeStart customXmlConflictDeletionRangeEnd').split(' '))
function cleanWordText(xml){
 const doc=new DOMParser().parseFromString(xml,'application/xml'),root=doc.documentElement,ns=root?.namespaceURI
 check(!doc.doctype&&root?.localName==='document'&&wordNamespaces.has(ns),'This file is not a supported Word document.')
 const body=Array.from(root.children).find(n=>n.namespaceURI===ns&&n.localName==='body')
 check(body,'This Word document has no readable main content.')
 const hasRevision=Array.from(body.getElementsByTagName('*')).some(n=>
  wordNamespaces.has(n.namespaceURI)&&wordRevisions.has(n.localName)||
  n.namespaceURI==='http://schemas.microsoft.com/office/word/2010/wordml'&&wordConflictRevisions.has(n.localName))
 check(!hasRevision,'This file contains tracked changes. In Word, accept or reject them, then save a clean copy and try again.')
 return Array.from(body.getElementsByTagNameNS(ns,'p'),p=>p.textContent).join('\n')
}
const escapeXML=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
async function readPDF(f,password){let lib=await import(assets.pdf);lib.GlobalWorkerOptions.workerSrc=assets.worker;return lib.getDocument({data:await f.arrayBuffer(),password,isEvalSupported:false,useSystemFonts:true,useWasm:false}).promise}
// Match the viewer's visible rectangle, not the raw width and height of the MediaBox.
function visiblePageBounds(page){
 const media=page.getMediaBox(),crop=page.getCropBox()
 const outer={left:media.x,bottom:media.y,right:media.x+media.width,top:media.y+media.height}
 const inner={left:Math.max(outer.left,crop.x),bottom:Math.max(outer.bottom,crop.y),
  right:Math.min(outer.right,crop.x+crop.width),top:Math.min(outer.top,crop.y+crop.height)}
 return inner.right>inner.left&&inner.top>inner.bottom?inner:outer
}
function cropVisiblePage(page,points,pageNumber){
 if(points===0)return
 const unit=page.node.lookup(PDFLib.PDFName.of('UserUnit'))
 const value=unit instanceof PDFLib.PDFNumber?unit.asNumber():1
 const margin=points/(Number.isFinite(value)&&value>0?value:1)
 const {left,bottom,right,top}=visiblePageBounds(page)
 const width=right-left,height=top-bottom
 check(2*margin<Math.min(width,height),'Page '+pageNumber+': margin must be smaller than half the visible width and height.')
 page.setCropBox(left+margin,bottom+margin,width-2*margin,height-2*margin)
}
async function fitPdfToPaper(source,target,size,degrees){
 if(source.catalog.get(PDFLib.PDFName.of('AcroForm')))source.getForm().flatten()
 for(const page of source.getPages()){
  const sheet=target.addPage(size)
  if(!page.node.Contents())continue
  const bounds=visiblePageBounds(page)
  check(bounds.right>bounds.left&&bounds.top>bounds.bottom,'The PDF contains an invalid page size.')
  const form=await target.embedPage(page,bounds)
  const angle=((page.getRotation().angle%360)+360)%360
  const turn=angle%90===0?angle:0
  const sideways=turn===90||turn===270
  const [viewWidth,viewHeight]=sideways?[form.height,form.width]:[form.width,form.height]
  const scale=Math.min(size[0]/viewWidth,size[1]/viewHeight)
  const width=viewWidth*scale,height=viewHeight*scale
  const left=(size[0]-width)/2,bottom=(size[1]-height)/2
  // PDF /Rotate is clockwise; drawPage uses counterclockwise angles and a lower-left origin.
  const x=left+(turn===180||turn===270?width:0)
  const y=bottom+(turn===90||turn===180?height:0)
  sheet.drawPage(form,{x,y,xScale:scale,yScale:scale,rotate:degrees(-turn)})
 }
}
async function run(i,list,signal){
check(!unavailable.has(i),'This tool is not available.')
if(i===39){
 check(list.length,'Choose a file first.')
 signal.throwIfAborted()
 const range=val('range'),scale=(num('scale')||144)/72
 const text=await recognizePdf({file:list[0],assets,scale,signal,
  selectPages:n=>pages(range,n),
  progress:(message,completed,total)=>{
   $('status').textContent=message
   $('percent').hidden=false
   if(total){$('percent').max=total;$('percent').value=completed}
   else $('percent').removeAttribute('value')
  }})
 signal.throwIfAborted()
 return save(text,'txt')
}
const optionalEngine=({40:['docx','docx'],49:['docx','docx'],50:['PptxGenJS','pptx']})[i]
if(optionalEngine&&!window[optionalEngine[0]])await new Promise((resolve,reject)=>{
 const s=document.createElement('script')
 s.src='/pdf-studio/'+optionalEngine[1]+'.js'
 s.onload=resolve
 s.onerror=()=>reject(Error('Could not load the conversion engine. Check your connection and try again.'))
 document.head.append(s)
})

check(list.length,'Choose a file first.');let is=(...a)=>a.includes(i),f=list[0],{PDFDocument:D,degrees,rgb}=window.PDFLib||{}
check(D,'PDF library unavailable. Check your internet connection and reload.')
let d=await D.create(),zip=window.JSZip&&new JSZip(),finish=async()=>{check(d.getPageCount(),'Keep at least one page.');save(await d.save(),'pdf')},pack=async()=>save(await zip.generateAsync({type:'blob'}),'zip'),load=async file=>D.load(await file.arrayBuffer(),{updateMetadata:false}),img=async file=>{check(file,'Select an image.');let bytes=await file.arrayBuffer();return new Uint8Array(bytes)[0]===137?d.embedPng(bytes):d.embedJpg(bytes)}
if(i===3){check(editor,'Open a PDF first.');return finishEditor(editor)}
if(i===47)check(val('password').length>0,'Enter the document password.')
if(i===46||i===48){
 const source=await D.load(await f.arrayBuffer(),{updateMetadata:false,throwOnInvalidObject:true})
 check(source.getPageCount()>0,'Choose a PDF with at least one page.')
 const engine=await import('./pdf-security.mjs')
 if(i===46){
  const password=val('password')
  check(password===val('again'),'Passwords do not match.')
  const result=await engine.protect(source,password)
  // Require a password challenge and successful readback before offering the file.
  const blob=new Blob([result],{type:'application/pdf'})
  let required=false
  try{const open=await readPDF(blob);await open.destroy()}
  catch(error){if(error.name!=='PasswordException')throw error;required=true}
  check(required,'The verification reader did not require a password.')
  const reopened=await readPDF(blob,password)
  try{check(reopened.numPages===source.getPageCount(),'Page count changed during encryption.')}
  finally{await reopened.destroy()}
  return save(blob,'pdf')
 }
 const certificate=$('certificate').files[0],key=$('keyfile').files[0]
 check(certificate&&key,'Choose a certificate and private key.')
 check(certificate.size<=65536&&key.size<=65536,'Each PEM file must be at most 64 KB.')
 const signed=await engine.signDoc(source,await certificate.text(),await key.text())
 return save(signed,'pdf')
}
if(i===51){let z=await JSZip.loadAsync(f),manifest=z.file('word/folio.json');check(manifest,'Use an original ToolsHub layout DOCX.');let info=JSON.parse(await manifest.async('string'));check(Array.isArray(info)&&info.length<=1000,'Invalid layout.');for(let [name,w,h] of info){check(name.startsWith('word/media/')&&w>0&&h>0&&w<=14400&&h<=14400,'Invalid page.');let m=await d.embedPng(await z.file(name).async('uint8array'));d.addPage([w,h]).drawImage(m,{width:w,height:h})}return finish()}
if(is(5,17)){for(let file of list){let m=await img(file),pad=num('padding'),auto=m.scaleToFit(595,842),[w,h]=val('paper')==='Letter'?[612,792]:val('paper')==='A4'?[595,842]:[auto.width+2*pad,auto.height+2*pad],size=m.scaleToFit(w-2*pad,h-2*pad);d.addPage([w,h]).drawImage(m,{...size,x:(w-size.width)/2,y:(h-size.height)/2})}return finish()}
if(is(16,41)){let str;if(i===16)str=await f.text();else{let z=await JSZip.loadAsync(f),part=z.file('word/document.xml');check(part,'Choose a supported Word document (.docx).');str=cleanWordText(await part.async('string'))}
let font=await d.embedFont(val('textFont')||'Helvetica'),pt=num('pointSize')||12,p,y=0
const textLines=str.replaceAll('\r','').replaceAll('\t','    ').split('\n')
if(i===41){
 const chars=new Set(font.getCharacterSet())
 check(textLines.every(line=>Array.from(line,c=>c.codePointAt(0)).every(c=>chars.has(c))),'This document includes characters this converter cannot display. Use Word’s own PDF export to preserve the language and layout.')
}
for(let l of textLines){do{if(y<45){p=d.addPage();y=790}let k=Math.min(l.length,100);while(font.widthOfTextAtSize(l.slice(0,k),pt)>505)k--;p.drawText(l.slice(0,k),{x:42,y,font,size:pt});y-=pt+5;l=l.slice(k)}while(l)}return finish()}
if(is(9,19))check(val('range').trim(),'Select at least one page.')
if(is(0,34,42))check(i===0?list.length>=2:list.length===2,'Choose '+(i===0?'at least ':'')+'two PDFs.')
if(is(0,34)){let sets=[];for(let file of list){let src=await load(file);sets.push(await d.copyPages(src,src.getPageIndices()))}if(i===0)sets.flat().forEach(p=>d.addPage(p));else for(let j=0;j<Math.max(...sets.map(s=>s.length));j++)for(let s of sets)if(s[j])d.addPage(s[j]);return finish()}
if(is(2,4,14,15,25,26,30,31,38,40,42,43,45,47,49,50)){
let lines=[],frames=[]
for(let file of list){let src=await readPDF(file,i===47?val('password'):undefined),texts=[];try{
if(i===45){let items=Object.values(await src.getAttachments()||{});check(items.length,'No embedded files found.');items.forEach((v,j)=>zip.file(j+'-'+v.filename.replace(/[\\/:]/g,'_'),v.content));return pack()}
if(i===30)check(Number.isInteger(num('page'))&&num('page')>=1&&num('page')<=src.numPages,'Invalid page.')
let wanted=pages($('range')?val('range'):'all',src.numPages)
for(let [order,pageNo] of wanted.entries()){let j=pageNo+1;if($('percent')){$('percent').hidden=false;$('percent').max=wanted.length;$('percent').value=order+1}$('status').textContent='Processing '+(order+1)+' of '+wanted.length;let p=await src.getPage(j)
if(is(15,38,40,42,43)){
 const text=(await pageTextContent(p)).items.map(x=>(x.str||'')+(x.hasEOL?'\n':' ')).join('').trim()
 texts.push(i===43?{pageNumber:j,text}:text)
 continue
}
let scale=(num('scale')||144)/72,v=p.getViewport({scale}),c=document.createElement('canvas');check(v.width*v.height<32000000,'Page too large. Try a lower resolution.');c.width=Math.ceil(v.width);c.height=Math.ceil(v.height);let ctx=c.getContext('2d');await p.render({canvasContext:ctx,viewport:v}).promise
if(is(49,50)){frames.push([c.toDataURL('image/png'),v.width/scale,v.height/scale]);c.width=0;p.cleanup();continue}
if(i===25){let pixels=ctx.getImageData(0,0,c.width,c.height),a=pixels.data;for(let k=0;k<a.length;k+=4)a[k]=a[k+1]=a[k+2]=.299*a[k]+.587*a[k+1]+.114*a[k+2];ctx.putImageData(pixels,0,0)}
if(i===30&&j===num('page')){check(!p.rotate,'Use an unrotated page.');let [x,y,w,h]=box(c.width,c.height);ctx.fillStyle='black';ctx.fillRect(Math.floor(x),Math.floor(y),Math.ceil(w)+1,Math.ceil(h)+1)}
let ext=i===14?'png':i===31?'webp':'jpeg',blob=await new Promise(r=>c.toBlob(r,'image/'+ext,num('quality')/100||(i===2?.62:.94)));check(blob?.type==='image/'+ext,'Image format unavailable.')
if(is(4,14,31))zip.file(String(order+1).padStart(4,'0')+'-page-'+j+'.'+ext,blob);else{let width=v.width/scale,height=v.height/scale;d.addPage([width,height]).drawImage(await d.embedJpg(await blob.arrayBuffer()),{width,height})}c.width=0;p.cleanup()}
lines.push(texts)}finally{await src.destroy()}}
if(i===49){
const {Document,Paragraph,Packer,ImageRun}=docx,sections=frames.map(([data,w,h])=>({properties:{page:{size:{width:Math.round(w*20),height:Math.round(h*20)},margin:{top:0,bottom:0,left:0,right:0,header:0,footer:0}}},children:[new Paragraph({spacing:{before:0,after:0},children:[new ImageRun({type:'png',data,transformation:{width:w*4/3,height:h*4/3},floating:{horizontalPosition:{relative:'page',offset:0},verticalPosition:{relative:'page',offset:0},behindDocument:true}})]})]}))
let z=await JSZip.loadAsync(await Packer.toBlob(new Document({sections}))),map=new Map()
for(let name in z.files)if(name.startsWith('word/media/')&&name.endsWith('.png'))map.set(await z.file(name).async('base64'),name)
let index=frames.map(([data,w,h])=>[map.get(data.split(',')[1]),w,h]);check(index.every(x=>x[0]),'Page export failed.')
z.file('word/folio.json',JSON.stringify(index));let types=await z.file('[Content_Types].xml').async('string');z.file('[Content_Types].xml',types.replace('</Types>','<Default Extension="json" ContentType="application/json"/></Types>'));return save(await z.generateAsync({type:'blob'}),'docx')}
if(i===50){let ppt=new PptxGenJS(),W=10,H=Math.min(50,Math.max(1,W*frames[0][2]/frames[0][1]));ppt.defineLayout({name:'Folio',width:W,height:H});ppt.layout='Folio';for(let [data,w,h] of frames){let s=Math.min(W/w,H/h);ppt.addSlide().addImage({data,x:(W-w*s)/2,y:(H-h*s)/2,w:w*s,h:h*s})}return save(await ppt.write({outputType:'blob'}),'pptx')}
if(is(4,14,31))return pack()
if(is(2,25,26,30,47)){await finish();if(i===2&&desk?.blob){let diff=(1-desk.blob.size/f.size)*100;$('status').textContent='Original '+formatSize(f.size)+' · '+(diff>0?diff.toFixed(1)+'% smaller.':'Output is larger. Try a lower resolution or keep the original.')};return}
let t=lines[0]
if(i===43){
 const rows=t.flatMap(({pageNumber,text})=>text?text.split('\n').map(line=>
  pageNumber+',"'+line.replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"'):[])
 check(rows.length,'No readable text found. For a scan, try OCR with a higher resolution.')
 return save('Page,Text\r\n'+rows.join('\r\n'),'csv')
}
let str=t.join('\n\n')
if(i===42)return save('PDF text comparison\nExtracted text only; images and layout were not compared. OCR was not run. Pages are paired by page number.\n\n'+Array.from({length:Math.max(t.length,lines[1].length)},(_,j)=>{
let a=t[j],b=lines[1][j],title='Page '+(j+1)+' · '
if(a===undefined||b===undefined){
 const text=a??b
 return title+(a===undefined?'Page added in second PDF':'Page removed from second PDF')+(text?'\n'+text:'\nNo extractable text on this page.')
}
if(!a&&!b)return title+'Not compared: no extractable text in either page.'
if(!a||!b)return title+'Not compared: no extractable text in the '+(!a?'first':'second')+' PDF.\nExtracted text from the '+(!a?'second':'first')+' PDF:\n'+(a||b)
if(a===b)return title+'Extracted text matches'
let left=a.split('\n'),right=b.split('\n')
return title+'Extracted text changed\n'+Array.from({length:Math.max(left.length,right.length)},(_,k)=>left[k]===right[k]?'':'Line '+(k+1)+'\n− '+(left[k]??'')+'\n+ '+(right[k]??'')).filter(Boolean).join('\n')
}).join('\n\n'),'txt')
if(!str.trim())throw Error('No readable text found. For a scan, try OCR with a higher resolution.')
if(i===38)return save('<meta charset=utf-8><pre>'+escapeXML(str)+'</pre>','html')
if(i===40){let {Document,Paragraph,Packer}=docx;return save(await Packer.toBlob(new Document({sections:[{children:str.split('\n').map(text=>new Paragraph({text}))}]})),'docx')}
return save(str,'txt')}
let src=await load(f),n=src.getPageCount(),all=src.getPageIndices(),ids=pages($('range')?val('range'):'all',n)
if($('page'))check(Number.isInteger(num('page'))&&num('page')>0&&num('page')<=n,'Invalid page.')
if(is(1,37)){let ranges=i===1?ids.map(k=>[k]):val('range').split(',').map(s=>pages(s,n));for(let [k,r] of ranges.entries()){let doc=await D.create();(await doc.copyPages(src,r)).forEach(p=>doc.addPage(p));zip.file('part-'+(k+1)+'.pdf',await doc.save())}return pack()}
if(is(8,9,10,18,19,35,36)){if(i===9)ids=all.filter(k=>!ids.includes(k));if(i===18)ids=all.reverse();if(i===19)ids=all.flatMap(k=>ids.includes(k)?[k,k]:[k]);if(is(35,36))ids=all.filter(k=>k%2===i-35);for(let k of ids)d.addPage((await d.copyPages(src,[k]))[0]);return finish()}
if(i===27){await fitPdfToPaper(src,d,PDFLib.PageSizes[val('paper')],degrees);return finish()}
d=src
if(i===22){let reader=await readPDF(f);try{let pre=document.createElement('pre');pre.textContent=await describeMetadata(reader,d,f)+'\n\nPage dimensions\n'+d.getPages().map((p,j)=>(j+1)+': '+p.getWidth().toFixed(1)+' × '+p.getHeight().toFixed(1)+' pt, '+p.getRotation().angle+'°').join('\n');$('out').append(pre);$('status').textContent='';return}finally{await reader.destroy()}}
if(i===20){let p=d.getPage(num('page')-1);d.insertPage(num('page'),[p.getWidth(),p.getHeight()])}
if(i===21){check(d.getForm().getFields().length,'No form fields found.');d.getForm().flatten()}
if(is(23,24)){unsignedOnly(d);const data=i===23?{title:val('meta'),author:val('author'),subject:val('subject'),keywords:val('keywords')}:{title:'',author:'',subject:'',keywords:''};const changed=i===23?Object.keys(data).filter(k=>data[k]!==desk?.sourceMeta?.[k]):Object.keys(data);const warning=recordRevision(d,data,i===23?'Descriptive metadata edited':'Descriptive metadata cleared',PDFLib,changed);await finish();if(warning)$('status').textContent=warning;return}
if(i===32){let fields=d.getForm().getFields();check(fields.length,'No form fields found.');return save(JSON.stringify(Object.fromEntries(fields.map(x=>[x.getName(),x.getText?.()??x.isChecked?.()??x.getSelected?.()??''])),null,2),'json')}
if(i===33){let data=JSON.parse(val('values'));check(data&&typeof data==='object'&&!Array.isArray(data)&&Object.keys(data).length,'Enter a JSON object with field names.');for(let [k,v] of Object.entries(data)){let form=d.getForm();if(typeof v==='boolean')form.getCheckBox(k)[v?'check':'uncheck']();else form.getTextField(k).setText(String(v))}}
if(i===44){let file=$('extra').files[0];check(file,'Choose an attachment.');await d.attach(await file.arrayBuffer(),file.name)}
for(let k of new Set(ids)){let p=d.getPage(k),W=p.getWidth(),H=p.getHeight()
if(i===7)p.setRotation(degrees((p.getRotation().angle+num('angle'))%360))
if(i===13){
 const margin=num('margin')
 check(val('margin').trim()&&Number.isFinite(margin)&&margin>=0,'Enter a non-negative margin in points.')
 cropVisiblePage(p,margin,k+1)
}
if(i===12){const size=num('size'),start=num('firstNumber'),label=val('prefix')+String(start+Array.from(new Set(ids)).indexOf(k)),font=await d.embedFont('Helvetica'),tw=font.widthOfTextAtSize(label,size);check(Number.isInteger(start)&&start>=0&&size>0&&tw+36<W&&size+36<H,'Check numbering and font size.');p.drawText(label,{font,x:val('placement').endsWith('right')?W-18-tw:(W-tw)/2,y:val('placement').startsWith('Top')?H-size-18:18,size,color:rgb(...val('color').slice(1).match(/../g).map(x=>parseInt(x,16)/255))})}
if(is(52,11,6,28,29)&& (i===11||k+1===num('page'))){
check(!p.getRotation().angle,'Use an unrotated page.')
let [x,y,width,height]=box(W,H)
if(is(52,11)){let size=num('size'),text=val('txt'),color=rgb(...val('color').slice(1).match(/../g).map(x=>parseInt(x,16)/255));check(text&&size>0,'Enter text and a positive font size.');let font=await d.embedFont('Helvetica'),tw=font.widthOfTextAtSize(text,size);if(i===11){x=(W-tw)/2;y=H/2}check(x>=0&&x+tw<=W&&y+size<=H,'Text does not fit. Reduce the size.');p.drawText(text,{x,y:H-y-size,font,size,color,opacity:i===11?num("opacity")/100:1})}
if(is(6,28)){if(i===6)check($('pad').dataset.signed,'Draw your signature first.');let m=i===6?await d.embedPng($('pad').toDataURL()):await img($('extra').files[0]);height=m.height*width/m.width;check(y+height<=H,'Image exceeds page height.');p.drawImage(m,{x,y:H-y-height,width,height})}
if(i===29)p.drawRectangle({x,y:H-y-height,width,height,color:rgb(...val('highlightColor').slice(1).match(/../g).map(t=>parseInt(t,16)/255)),opacity:num('opacity')/100})}}
return finish()}
function box(W,H){let x=num('x'),y=num('y'),w=num('w'),h=num('h');check(x>=0&&y>=0&&x+w<=100&&y+h<=100&&(!$('w')||w>0)&&(!$('h')||h>0),'Check position and dimensions.');return [x*W/100,y*H/100,w*W/100,h*H/100]}
$('go').onclick=async()=>{
 clear()
 if(desk){invalidate();$('modal').classList.add('working');$('studio').inert=true;$('details').inert=true;$('side').scrollTop=$('side').scrollHeight}
 const controller=job===39?new AbortController():null
 const go=$('go'),close=$('close'),stop=$('stopOcr'),modal=$('modal')
 $('status').textContent='Working…'
 go.disabled=close.disabled=true
 for(let id of ['drop','files','opts'])$(id).inert=true
 const cancel=()=>{
  if(!controller||controller.signal.aborted)return
  stop.disabled=true
  $('status').textContent='Stopping OCR…'
  controller.abort()
 }
 modal.oncancel=e=>{e.preventDefault();cancel()}
 if(controller){
  stop.hidden=false;stop.disabled=false;stop.onclick=cancel;stop.focus()
 }
 try{await run(job,list,controller?.signal)}
 catch(e){$('status').textContent=controller?.signal.aborted?'OCR stopped. No output created. You can start again.':e.message||String(e)}
 finally{
  if(desk){modal.classList.remove('working');$('studio').inert=false;$('details').inert=false;$('percent').hidden=true;$('side').scrollTop=$('side').scrollHeight}
  for(let id of ['drop','files','opts'])$(id).inert=false
  for(let id of ['password','again','keyfile','certificate'])if($(id))$(id).value=''
  if($('passwordNote'))$('passwordNote').textContent=''
  go.disabled=close.disabled=false
  stop.hidden=true;stop.disabled=false;stop.onclick=null
  modal.oncancel=null
  if(controller)go.focus()
 }
}

const isStudio=()=>!!$('studio')
const commonLocales=Array.from(navigator.languages||[]).flatMap(tag=>{
 try{return Intl.getCanonicalLocales(tag)}catch{return []}
})
const sizeNumbers=[1,2].map(n=>new Intl.NumberFormat(commonLocales,{minimumFractionDigits:n,maximumFractionDigits:n}))
const formatSize=n=>n>1048576?sizeNumbers[1].format(n/1048576)+' MB':sizeNumbers[0].format(Math.max(.1,n/1024))+' KB'
const slug=i=>pdfToolSlug(catalog[i][0])
const el=(tag,txt,cls)=>{const item=document.createElement(tag);if(txt!=null)item.textContent=txt;if(cls)item.className=cls;return item}
const action=(label,fn,cls)=>{let item=el('button',label,cls);item.onclick=fn;return item}
const supported=i=>[5,17].includes(i)?'JPEG or PNG images':i===16?'Text file':i===41||i===51?'Word document (.docx)':[34,42].includes(i)?'Two PDFs':i===0?'Two or more PDFs':'PDF document'
let desk=null,session=0,renderCount=0,nextFile=null
function resetDesk(){
 session++;renderCount++
 if(desk){desk.watch?.disconnect();desk.render?.cancel();desk.reader?.destroy();desk.images.forEach(x=>URL.revokeObjectURL(x));desk=null}
 if(!isStudio())return
 $('modal').classList.remove('loaded','collection','working')
 $('studio').hidden=true;$('viewer').replaceChildren();$('strip').replaceChildren();$('filelist').replaceChildren()
 $('after').hidden=true;$('before').hidden=true;$('continue').hidden=true
 $('go').disabled=false;$('go').hidden=false
}
function initDesk(i){
 if(!isStudio())return
 resetDesk()
 $('modal').classList.toggle('editingTool',i===3)
 $('hint').textContent=supported(i)+' · Processed on your device'
 $('go').textContent=i===22?'Inspect document':catalog[i][0]
 $('go').disabled=true;$('go').hidden=i===3
 $('pickLabel').textContent='Choose '+($('pick').multiple?'files':'file')+' or drop here'
 $('modal').classList.add('collection')
 $('nametag').value=''
 $('optionsWrap').hidden=i!==3
 $('details').hidden=true
 $('side').scrollTop=0
 if(window.parent!==window)parent.postMessage({pdfTool:slug(i)},location.origin)
}
function fileRow(f,i){
 const r=el('div',null,'fileRow'),b=action(f.name,()=>showSource(i),'filename')
 b.title=f.name;b.dir='auto';b.append(el('small',formatSize(f.size)))
 b.setAttribute('aria-current',String(i===desk.index&&!desk.result))
 r.append(b)
 if(i>0)r.append(action('Earlier',()=>moveFile(i,i-1)))
 if(i<list.length-1)r.append(action('Later',()=>moveFile(i,i+1)))
 let close=action('×',()=>{list.splice(i,1);showFiles()});close.setAttribute('aria-label','Remove '+f.name);r.append(close)
 r.draggable=true;r.ondragstart=ev=>ev.dataTransfer.setData('text/x-file',String(i))
 r.ondragover=ev=>ev.preventDefault();r.ondrop=ev=>{ev.preventDefault();const v=ev.dataTransfer.getData('text/x-file');if(v!==''&&Number.isInteger(+v)&&list[+v])moveFile(+v,i)}
 return r
}
function moveFile(a,b){list.splice(b,0,list.splice(a,1)[0]);showFiles()}
function listFiles(){$('filelist').replaceChildren(...list.map(fileRow))}
function startDesk(){
 resetDesk()
 $('files').replaceChildren();$('go').disabled=!list.length;$('optionsWrap').hidden=!list.length
 $('modal').classList.toggle('loaded',!!list.length)
 $('modal').classList.toggle('collection',!list.length)
 $('studio').hidden=!list.length;$('details').hidden=!list.length
 if(!list.length){$('optionsWrap').hidden=true;$('pickLabel').textContent='Choose files or drop here';return}
 desk={index:0,page:1,images:[],result:false,reader:null,count:0,dirty:false}
 $('pickLabel').textContent=$('pick').multiple?'Add files':'Replace file'
 $('nametag').value=(list[0].name.replace(/\.[^.]+$/,'')+'-'+slug(job)).slice(0,130)
 $('totalBytes').textContent=list.length+' file'+(list.length===1?'':'s')+' · '+formatSize(list.reduce((t,f)=>t+f.size,0))
 $('percent').hidden=true
 if([23,33].includes(job))$('go').disabled=true
 $('side').scrollTop=0
 $('viewScale').value='0'
 $('optionsWrap').hidden=false
 if(job===33){$('formPanel').replaceChildren();$('values').value='{}'}
 if(job===48){$('keyfile').value='';$('certificate').value=''}
 if(job===46||job===47){$('password').value='';if($('again'))$('again').value='';if($('passwordNote'))$('passwordNote').textContent=''}
 if(job===23)for(let id of ['meta','subject','author'])$(id).value=''
 if($('page'))$('page').value=1
 if($('range'))$('range').value=[9,19,37].includes(job)?'':'all'
 showSource(0)
}
function nameFor(ext){
 let name=isStudio()&&job!==3?val('nametag').trim():''
 if(!name)name=(list[0]?.name||'document').replace(/\.[^.]+$/,'')+'-'+slug(job)
 return name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(new RegExp('\\.'+ext+'$','i'),'')+'.'+ext
}
function setMessage(s){$('viewer').replaceChildren(el('p',s,'viewMessage'))}
function inputFlags(){
 const d=desk
 $('before').hidden=!d?.blob;$('after').hidden=!d?.blob
 $('before').classList.toggle('selected',!d?.result)
 $('after').classList.toggle('selected',!!d?.result)
 $('knobs').hidden=!d?.count;$('strip').hidden=!d?.count
 $('pickPage').max=d?.count||1;$('pickPage').value=d?.page||1
 $('length').textContent=' / '+(d?.count||0)
 $('prevPage').disabled=!d||d.page<=1;$('nextPage').disabled=!d||d.page>=d.count
 $('selectPages').hidden=!!d?.result||!$('range')||!d?.count
 $('caption').textContent=d?.result?'Output preview':list[d?.index]?.name||''
}
async function showSource(index,output=false){
 let d=desk;if(!d||!list[index]||output&&!d.blob)return
 let ver=++session;renderCount++
 d.watch?.disconnect();d.render?.cancel();d.reader?.destroy();d.reader=null;d.paper=null
 d.images.forEach(u=>URL.revokeObjectURL(u));d.images=[]
 d.result=output;d.index=index;d.count=0
 listFiles();inputFlags();$('strip').replaceChildren();$('viewer').replaceChildren()
 const file=output?d.blob:list[index],ext=output?d.ext:file.name.split('.').at(-1).toLowerCase()
 setMessage('Opening preview…')
 try{
 if(ext==='pdf'){
  if(output&&job===46){setMessage('Password protection applied. Download and reopen with your password to verify.');return}
  if(!output&&job===47){setMessage('Enter the document password to create and preview an unlocked copy.');return}
  const reader=await readPDF(file)
  if(ver!==session){reader.destroy();return}
  d.reader=reader;d.count=reader.numPages
  if(!output&&!d.initialized){
   d.initialized=true
   if(job===23){const doc=await PDFLib.PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false});const {metadata}=await reader.getMetadata(),m=descriptiveMetadata(doc,metadata),report=await describeMetadata(reader,doc,file);if(ver!==session)return
    d.sourceMeta=m;$('meta').value=m.title;$('author').value=m.author;$('subject').value=m.subject;$('keywords').value=m.keywords;$('sourceMetadata').textContent=report}
   if(job===33){await buildForm(file,ver);if(ver!==session)return}
   if(job===45){const files=await reader.getAttachments();if(ver!==session)return
    $('attachmentNames').textContent=Object.values(files||{}).map(z=>z.filename+' · '+formatSize(z.content.length)).join('\n')||'No embedded files found.'}
  }
  if(ver!==session)return
  if([23,33].includes(job)&&!output&&!$('modal').classList.contains?.('working'))$('go').disabled=false
  d.page=Math.min(d.count,d.page||1)
  inputFlags();await drawView(d.page);if(ver===session)thumbnails(ver)
  return
 }
 if(['jpg','jpeg','png','webp'].includes(ext)){
  const img=el('img');img.alt='Image preview';img.src=URL.createObjectURL(file);d.images.push(img.src);$('viewer').replaceChildren(img);return
 }
 if(['zip','pptx','docx'].includes(ext)){
  let zip=await JSZip.loadAsync(file);if(ver!==session)return
  let wrap=el('div',null,'archive')
  let items=Object.values(zip.files).filter(f=>!f.dir)
  if(ext==='docx'&&zip.file('word/document.xml')){
   let xml=await zip.file('word/document.xml').async('string')
   const para=job===41&&!output?cleanWordText(xml):Array.from(new DOMParser().parseFromString(xml,'application/xml').getElementsByTagNameNS('*','p'),x=>x.textContent).join('\n')
   if(ver!==session)return
   if(para.trim())wrap.append(el('pre',para.slice(0,50000)))
  }
  if(ext!=='zip')items=items.filter(f=>/\/media\/.*\.(png|jpg|jpeg)$/i.test(f.name))
  for(let item of items.slice(0,200)){
   let row=el('div',null,'archiveItem');row.append(el('span',item.name))
   if(ext==='zip')row.append(action('Save file',async()=>{let blob=await item.async('blob'),a=el('a');a.download=item.name.split('/').at(-1);a.href=URL.createObjectURL(blob);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)}))
   wrap.append(row)
   if(/\.(png|jpe?g|webp)$/i.test(item.name)&&job!==45&&wrap.querySelectorAll('img').length<6){
    let img=el('img');img.alt=item.name;let blob=await item.async('blob');if(ver!==session)return
    img.src=URL.createObjectURL(blob);d.images.push(img.src);wrap.append(img)
   }
  }
  if(items.length>200)wrap.append(el('p','Preview limited to 200 items. The download includes all files.'))
  if(ver===session)$('viewer').replaceChildren(wrap);return
 }
 const t=await file.slice(0,150000).text();if(ver===session)$('viewer').replaceChildren(el('pre',t||'No text detected.','textResult'))
 }catch(err){if(ver===session)setMessage('Preview unavailable. '+(err.message||'Check your input.'))}
}
async function buildForm(file,ver){
 let doc=await PDFLib.PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false})
 if(ver!==session)return
 let panel=$('formPanel'),data=Object.create(null);panel.replaceChildren()
 for(let f of doc.getForm().getFields()){
  if(f.isReadOnly()||!(f instanceof PDFLib.PDFTextField||f instanceof PDFLib.PDFCheckBox))continue
  let label=el('label',f.getName()),field=el('input'),name=f.getName()
  if(f instanceof PDFLib.PDFCheckBox){field.type='checkbox';field.checked=data[name]=f.isChecked()}
  else{field.type=f.isPassword()?'password':'text';field.value=data[name]=f.getText()||''}
  field.oninput=()=>{data[name]=field.type==='checkbox'?field.checked:field.value;$('values').value=JSON.stringify(data)}
  label.append(field);panel.append(label)
 }
 $('values').value=JSON.stringify(data)
 if(!panel.children.length)panel.append(el('p','No editable text fields or checkboxes found.'))
}
async function drawView(number){
 const d=desk,version=++renderCount
 if(!d?.reader)return
 const n=Math.max(1,Math.min(d.count,Math.floor(number)||1))
 d.render?.cancel();d.page=n;inputFlags()
 if($('page')&&!d.result)$('page').value=n
 try{
 const p=await d.reader.getPage(n);if(version!==renderCount)return
 const base=p.getViewport({scale:1}),cw=Math.max(260,$('viewer').clientWidth-42),scale=Math.min(num('viewScale')||Math.min(2,cw/base.width),5500/Math.max(base.width,base.height))
 const v=p.getViewport({scale}),ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(14000000/(v.width*v.height))),paper=el('div',null,'sheet'),c=el('canvas')
 paper.style.width=v.width+'px';paper.style.height=v.height+'px';c.width=Math.ceil(v.width*ratio);c.height=Math.ceil(v.height*ratio)
 d.render=p.render({canvasContext:c.getContext('2d'),viewport:v,transform:[ratio,0,0,ratio,0,0]})
 await d.render.promise;if(version!==renderCount)return
 paper.append(c);$('viewer').replaceChildren(paper);$('viewer').scrollTo(0,0)
 d.base=base;d.paper=paper
 if(!d.result&&$('x')&&!p.rotate){
  paper.classList.add('placing')
  const point=e=>{let b=paper.getBoundingClientRect();return [e.clientX-b.left,e.clientY-b.top].map((v,i)=>Math.max(0,Math.min(100,Math.round(v*1000/(i?b.height:b.width))/10)))}
  let origin
  paper.onpointerdown=e=>{if(e.button!==0||$('go').disabled)return;origin=point(e);paper.setPointerCapture(e.pointerId);$('x').value=origin[0];$('y').value=origin[1];if($('page'))$('page').value=n;invalidate();overlay()}
  paper.onpointermove=e=>{if(!origin||!$('h'))return;let [x,y]=point(e);$('x').value=Math.min(origin[0],x);$('y').value=Math.min(origin[1],y);$('w').value=Math.abs(origin[0]-x).toFixed(1);$('h').value=Math.abs(origin[1]-y).toFixed(1);overlay()}
  paper.onpointerup=paper.onpointercancel=()=>{origin=null}
 }
 overlay();markSelection()
 }catch(e){if(version===renderCount)setMessage(e.message)}
}
function overlay(){
 let d=desk;if(!d?.paper||d.result||!d.paper.isConnected)return
 let paper=d.paper;paper.querySelector('.mark')?.remove()
 let mark=el('div',null,'mark'),s=mark.style
 if($('x')){
  s.left=num('x')+'%';s.top=num('y')+'%';s.width=(num('w')||10)+'%';s.height=(num('h')||4)+'%'
  if(job===30)s.background='black'
  if(job===29){s.background=val('highlightColor');s.opacity=num('opacity')/100}
  if(job===6){let img=el('img');img.src=$('pad').toDataURL();s.height='auto';mark.append(img)}
  if(job===28&&$('extra').files[0]){let img=el('img');let u=URL.createObjectURL($('extra').files[0]);img.onload=img.onerror=()=>URL.revokeObjectURL(u);img.src=u;s.height='auto';mark.append(img)}
  if(job===52){s.width='auto';s.height='auto';mark.textContent=val('txt')||'Text';s.fontSize=num('size')*paper.clientWidth/d.base.width+'px';s.color=val('color')}
 }else if(job===13){
  const margin=num('margin')
  if(!selectedIds().includes(d.page-1)||!(margin>0&&2*margin<Math.min(d.base.width,d.base.height)))return
  s.inset=margin*paper.clientWidth/d.base.width+'px';s.boxShadow='0 0 0 9999px #07173766'
 }
 else if(job===11){mark.textContent=val('txt');s.left='50%';s.top='50%';s.transform='translate(-50%,-50%)';s.opacity=num('opacity')/100;s.color=val('color');s.fontSize=num('size')*paper.clientWidth/d.base.width+'px'}
 else return
 paper.append(mark)
}

function selectedIds(){try{return pages(val('range'),desk.count)}catch{return []}}
function assignIds(ids){
 $('range').value=ids.map(x=>x+1).join(',');invalidate();markSelection()
}
function markSelection(){
 const d=desk;if(!d)return
 const ids=selectedIds()
 for(let btn of $('strip').children){
  let n=Number(btn.dataset.page)
  btn.classList.toggle('current',n===d.page)
  btn.classList.toggle('chosen',!d.result&&ids.includes(n-1))
  if(btn.lastChild?.tagName==='SMALL')btn.lastChild.textContent=job===8&&!d.result?ids.flatMap((k,j)=>k===n-1?[j+1]:[]).join(', '):''
 }
 $('selectedCount').textContent=ids.length+' selected'
}
async function thumbnails(ver){
 const d=desk
 const rail=$('strip')
 rail.replaceChildren()
 const loadThumb=async b=>{try{
  if(ver!==session)return
  const pg=await d.reader.getPage(+b.dataset.page)
  const base=pg.getViewport({scale:1}),v=pg.getViewport({scale:132/Math.max(base.width,base.height)})
  let c=el('canvas');c.width=Math.ceil(v.width);c.height=Math.ceil(v.height)
  await pg.render({canvasContext:c.getContext('2d'),viewport:v}).promise
  if(ver===session)b.prepend(c)
 }catch{}}
 d.watch?.disconnect()
 d.watch=new IntersectionObserver(entries=>{for(let entry of entries)if(entry.isIntersecting){d.watch.unobserve(entry.target);loadThumb(entry.target)}},{root:rail,rootMargin:'200px'})
 for(let n=1;n<=d.count;n++){
  let b=action('Page '+n,()=>{if(!d.result&&$('range')){
   let ids=selectedIds(),k=n-1;assignIds(ids.includes(k)?ids.filter(x=>x!==k):ids.concat(k))
  }drawView(n)})
  b.dataset.page=n;b.append(el('small',''))
  if(job===8&&!d.result){
   b.draggable=true;b.ondragstart=e=>e.dataTransfer.setData('text/x-page',String(n))
   b.ondragover=e=>e.preventDefault()
   b.ondrop=e=>{e.preventDefault();let a=+e.dataTransfer.getData('text/x-page')-1,ids=selectedIds();if(a<0||a===n-1||!ids.includes(a)||!ids.includes(n-1))return
    let pos=ids.indexOf(n-1);ids.splice(ids.indexOf(a),1);ids.splice(pos,0,a);assignIds(ids)}
  }
  rail.append(b);d.watch.observe(b)
 }
 markSelection()
}
function invalidate(){
 if(!desk)return
 if(desk.blob){
  const wasResult=desk.result
  desk.blob=null;clear();$('continue').hidden=true
  if(wasResult)showSource(desk.index);else inputFlags()
 }
}
function resultReady(blob,ext){
 if(!desk)return
 desk.blob=blob;desk.ext=ext
 $('continue').hidden=ext!=='pdf'||job===46||job===48
 $('percent').hidden=true
 showSource(desk.index,true)
}
function enhance(){
 if(!isStudio())return
 $('prevPage').onclick=()=>drawView(desk.page-1)
 $('nextPage').onclick=()=>drawView(desk.page+1)
 $('pickPage').onchange=()=>drawView(num('pickPage'))
 $('viewScale').onchange=()=>drawView(desk.page)
 $('before').onclick=()=>showSource(desk.index)
 $('after').onclick=()=>showSource(desk.index,true)
 $('opts').addEventListener('input',e=>{if(!desk)return;invalidate();overlay();if(job===46)$('passwordNote').textContent=!val('password')?'':!(/^[\x20-\x7e]{10,127}$/.test(val('password')))?'Use 10–127 printable ASCII characters.':val('password')===val('again')?'Passwords match.':'Repeat the same password.';if(e.target.id==='range')markSelection()})
 $('opts').addEventListener('change',e=>{if(!desk)return;if(e.target.id==='page')drawView(num('page'));else overlay()})
 $('nametag').oninput=()=>{let a=$('out').querySelector('a');if(a&&desk?.ext)a.download=nameFor(desk.ext)}
 $('selectPages').onclick=e=>{
  if(!desk||!e.target.dataset.take)return
  let rule=e.target.dataset.take,all=Array.from({length:desk.count},(_,i)=>i),ids=selectedIds()
  if(rule==='all')assignIds(all)
  if(rule==='none')assignIds([])
  if(rule==='odd'||rule==='even')assignIds(all.filter(i=>i%2===(rule==='odd'?0:1)))
  if(rule==='reverse')assignIds(ids.reverse())
  if(rule==='invert')assignIds(all.filter(i=>!ids.includes(i)))
 }
 $('continue').onchange=()=>{
  let s=$('continue');if(!s.value||!desk?.blob)return
  nextFile={i:Number(s.value),f:new File([desk.blob],nameFor('pdf'),{type:'application/pdf'})}
  s.value='';$('modal').close()
 }
 for(let [i,[label]] of catalog.entries())if(!unavailable.has(i)&&![5,16,17,41,51].includes(i))$('continue').add(new Option(label,String(i)))
 $('modal').addEventListener('close',()=>{
  if(nextFile){let {i,f}=nextFile;nextFile=null;openTool(i);add([f])}
  else if(window.parent!==window)parent.postMessage({pdfTool:''},location.origin)
 })
 const init=new URLSearchParams(location.search)
 const idx=catalog.findIndex((x,i)=>slug(i)===init.get('tool'))
 if(init.get('search')){$('q').value=init.get('search');render()}
 if(idx>=0)openTool(idx)
}
enhance()



// Signal interactive startup only after the directory and deep link are initialized.
document.documentElement.dataset.pdfWorkspaceReady='true'
if(window.parent!==window)parent.postMessage({pdfWorkspaceReady:true},location.origin)
