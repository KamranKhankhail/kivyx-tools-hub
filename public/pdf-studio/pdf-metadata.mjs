// Descriptive properties may be revised; publishing a changed file records
// the revision. Source creation details and unrelated XMP history are retained.
const NS = {
  rdf:'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  dc:'http://purl.org/dc/elements/1.1/',
  pdf:'http://ns.adobe.com/pdf/1.3/',
  xmp:'http://ns.adobe.com/xap/1.0/',
  mm:'http://ns.adobe.com/xap/1.0/mm/',
  evt:'http://ns.adobe.com/xap/1.0/sType/ResourceEvent#',
  th:'https://toolshub.kivyx.com/ns/pdf/1.0/',
  xml:'http://www.w3.org/XML/1998/namespace',
};
const editorName='ToolsHub PDF Editor';
const fields={title:'Title',author:'Author',subject:'Subject',keywords:'Keywords'};
function safe(get){try{return get()}catch{return undefined}}
export function descriptiveMetadata(doc,xmp){
  const xmpKeys={title:'dc:title',author:'dc:creator',subject:'dc:description',keywords:'pdf:keywords'};
  const text=v=>typeof v==='string'?v:Array.isArray(v)?v.filter(x=>typeof x==='string').join('; '):'';
  return Object.fromEntries(Object.entries(fields).map(([key,label])=>[key,safe(()=>doc['get'+label]())||text(safe(()=>xmp?.get(xmpKeys[key])))||'']));
}
export async function describeMetadata(reader,doc,original){
  const {info,metadata}=await reader.getMetadata();
  const rows=[['File',original?.name||'PDF'],['File size',original?.size??'Unknown'],['Pages',reader.numPages]];
  for(const [key,value] of Object.entries(info||{}))rows.push([key,typeof value==='object'?JSON.stringify(value):String(value)]);
  const dictionary=safe(()=>doc.getInfoDict().entries())||[];
  const source=Object.fromEntries(dictionary.map(([key,value])=>[key.toString(),safe(()=>value.decodeText())??value.toString()]));
  const xmp=safe(()=>metadata?.getAll())||{};
  const raw=safe(()=>metadata?.getRaw())||'';
  return rows.map(([k,v])=>k+': '+v).join('\n')+
    '\n\nDocument Info dictionary (source)\n'+(Object.keys(source).length?JSON.stringify(source,null,2):'None')+
    '\n\nXMP properties (source)\n'+(Object.keys(xmp).length?JSON.stringify(xmp,null,2):'None readable')+
    (raw?'\n\nRaw XMP packet (source)\n'+raw:'');
}
function element(xml,ns,name,text){
  const el=xml.createElementNS(NS[ns],name);
  if(text!==undefined)el.textContent=String(text);
  return el;
}
function add(xml,root,ns,name,text){
  const el=element(xml,ns,name,text);root.append(el);return el;
}
function cleanProperty(descriptions,ns,local){
  // Change only the actual top-level property, never historical nested events.
  for(const d of descriptions){
    d.removeAttributeNS(NS[ns],local);
    for(const c of Array.from(d.children))
      if(c.namespaceURI===NS[ns]&&c.localName===local)c.remove();
  }
}
function updateXmp(doc,values,now,operation,PDFLib,changedKeys){
  const {PDFName,PDFRawStream}=PDFLib;
  let current;
  try{current=doc.catalog.lookup(PDFName.of('Metadata'))}
  catch{return 'Source XMP could not be updated safely; it was retained. The PDF Info revision is recorded.'}
  let xml;
  if(current){
    try{
      if(!(current instanceof PDFRawStream))throw Error('Unsupported metadata stream');
      const data=PDFLib.decodePDFRawStream(current).decode();
      if(data.length>4000000)throw Error('Metadata packet too large');
      xml=new DOMParser().parseFromString(new TextDecoder('utf-8',{fatal:true}).decode(data),'application/xml');
      if(xml.doctype||xml.getElementsByTagName('parsererror').length)throw Error('Unrecognized XMP');
    }catch{return 'Source XMP could not be updated safely; it was retained. The PDF Info revision is recorded.'}
  }else{
    xml=new DOMParser().parseFromString('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="'+NS.rdf+'"/></x:xmpmeta>','application/xml');
  }
  const root=xml.getElementsByTagNameNS(NS.rdf,'RDF')[0];
  if(!root)return 'Source XMP could not be updated safely; it was retained. The PDF Info revision is recorded.';
  const descriptions=Array.from(root.children).filter(x=>x.namespaceURI===NS.rdf&&x.localName==='Description'&&!x.getAttributeNS(NS.rdf,'about')&&!x.getAttributeNS(NS.rdf,'nodeID'));
  const main=element(xml,'rdf','rdf:Description');
  main.setAttributeNS(NS.rdf,'rdf:about','');
  root.append(main);
  const fields=[
    ...[
      ['title','dc','title',values.title,'Alt'],['author','dc','creator',values.author,'Seq'],
      ['subject','dc','description',values.subject,'Alt'],['keywords','pdf','Keywords',values.keywords,null],
    ].filter(([key])=>!current||changedKeys.includes(key)).map(([, ...property])=>property),
    ['pdf','Producer',editorName,null],['xmp','ModifyDate',now.toISOString(),null],
    ['xmp','MetadataDate',now.toISOString(),null],['th','LastRevision',operation,null],
  ];
  for(const [ns,local,value,arrayType] of fields){
    cleanProperty(descriptions,ns,local);
    if(!value)continue;
    const prop=add(xml,main,ns,ns+':'+local);
    if(arrayType){
      const array=add(xml,prop,'rdf','rdf:'+arrayType);
      const li=add(xml,array,'rdf','rdf:li',value);
      if(arrayType==='Alt')li.setAttributeNS(NS.xml,'xml:lang','x-default');
    }else prop.textContent=value;
  }
  // Preserve the existing source history; append a real edit event.
  let history=descriptions.flatMap(d=>Array.from(d.children)).find(c=>c.namespaceURI===NS.mm&&c.localName==='History');
  let seq=history?.getElementsByTagNameNS(NS.rdf,'Seq')[0];
  if(!history){history=add(xml,main,'mm','xmpMM:History');seq=add(xml,history,'rdf','rdf:Seq')}
  if(seq){
    const li=add(xml,seq,'rdf','rdf:li');
    li.setAttributeNS(NS.rdf,'rdf:parseType','Resource');
    add(xml,li,'evt','stEvt:action','edited');
    add(xml,li,'evt','stEvt:when',now.toISOString());
    add(xml,li,'evt','stEvt:softwareAgent',editorName);
    add(xml,li,'evt','stEvt:changed',operation);
  }
  const output=new XMLSerializer().serializeToString(xml);
  doc.catalog.set(PDFName.of('Metadata'),doc.context.register(
    doc.context.stream(new TextEncoder().encode(output),{Type:'Metadata',Subtype:'XML'})
  ));
  return '';
}
export function recordRevision(doc,descriptive,operation,PDFLib,changedKeys=Object.keys(fields)){
  const {PDFName,PDFHexString}=PDFLib,now=new Date();
  const info=doc.getInfoDict();
  for(const [key,label] of Object.entries(fields)){
    if(!changedKeys.includes(key))continue;
    const value=String(descriptive[key]||'');
    if(value)info.set(PDFName.of(label),PDFHexString.fromText(value));
    else info.delete(PDFName.of(label));
  }
  // The Creator and CreationDate describe the source. Never allow users to
  // backdate modifications or set the revised file's producer to the source.
  const priorProducer=safe(()=>doc.getProducer()),priorModified=info.lookup(PDFName.of('ModDate'));
  if(priorProducer&&priorProducer!==editorName&&!info.has(PDFName.of('ToolsHubSourceProducer')))info.set(PDFName.of('ToolsHubSourceProducer'),PDFHexString.fromText(priorProducer));
  const priorDate=safe(()=>priorModified?.decodeText());
  if(priorDate&&!info.has(PDFName.of('ToolsHubSourceModificationDate')))info.set(PDFName.of('ToolsHubSourceModificationDate'),PDFHexString.fromText(priorDate));
  doc.setProducer(editorName);
  doc.setModificationDate(now);
  info.set(PDFName.of('ToolsHubRevision'),PDFHexString.fromText(operation));
  return updateXmp(doc,descriptive,now,operation,PDFLib,changedKeys);
}
