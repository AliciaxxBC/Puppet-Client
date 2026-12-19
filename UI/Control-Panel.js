/* Puppet Client Control Panel: searchable, alphabetical control catalogue. */
(() => {
  "use strict";
  const ROOT=window, STYLE_ID="pc-control-panel-style";
  ROOT.PuppetClientControlPanel?.stop?.();
  const controls=new Map();
  const puppeteer=ROOT.PuppetClientPuppeteer;
  let unregisterFeature=null, activeControl=null, activeCleanup=null, api=null;
  let featureApi=null, indexView=null, detailView=null, grid=null, search=null;
  let selectedLabel=null, detailBody=null, detailTitle=null, detailDescription=null;
  const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
  function selected(){return featureApi?.getSelectedParticipant?.()||null;}
  function updateTarget(){
    if(!selectedLabel)return;
    const p=selected();
    selectedLabel.textContent=p
      ? "Target Puppet: "+(p.label||p.id)+" · ID "+p.id+(p.bonded?" · verified tether":" · tether not verified")
      : "Target Puppet: none selected — choose one on Dashboard, or press Open Control in Tethering.";
  }
  function render(){
    if(!grid)return;
    const q=String(search?.value||"").trim().toLocaleLowerCase();
    const items=[...controls.values()].filter(x=>[x.title,x.description,...x.keywords].join(" ").toLocaleLowerCase().includes(q)).sort((a,b)=>a.title.localeCompare(b.title));
    grid.replaceChildren();
    if(!items.length){grid.appendChild(make("p","pc-control-empty",controls.size?"No controls match your search.":"No controls have been added yet."));return;}
    for(const item of items){const b=make("button","pc-control-card");b.type="button";b.append(make("span","pc-control-card-title",item.title),make("span","pc-control-card-description",item.description||"Open control"));b.addEventListener("click",()=>open(item.id));grid.appendChild(b);}
  }
  function close(){
    try{activeCleanup?.();}catch(e){console.error("[Puppet Client Control] Cleanup failed:",e);}
    activeCleanup=null;activeControl=null;
    if(detailBody)detailBody.replaceChildren();
    if(detailView)detailView.hidden=true;
    if(indexView)indexView.hidden=false;
    render();
  }
  function open(id){
    const item=controls.get(String(id));if(!item||!featureApi)return;
    close();activeControl=item.id;indexView.hidden=true;detailView.hidden=false;
    detailTitle.textContent=item.title;detailDescription.textContent=item.description;
    const back=make("button","pc-button pc-control-back","← All controls");back.type="button";back.addEventListener("click",close);detailBody.appendChild(back);
    const mountPoint=make("div","pc-control-detail-body");detailBody.appendChild(mountPoint);
    const context=Object.freeze({
      getSelectedParticipant:selected,getParticipants:()=>featureApi.getParticipants(),
      sendCommand:(command,payload,participantId)=>featureApi.sendCommand(command,payload,participantId),
      onResponse:fn=>featureApi.onResponse(fn),onSelectionChange:fn=>featureApi.onSelectionChange(fn),
      onParticipantStatus:fn=>featureApi.onParticipantStatus(fn),
      getSetting:(key,fallback,id)=>featureApi.getSetting(key,fallback,id),
      setSetting:(key,value,id)=>featureApi.setSetting(key,value,id),
      getLibrary:()=>featureApi.getLibrary(),
      setLibrary:value=>featureApi.setLibrary(value),
      setStatus:message=>featureApi.setStatus(message)
    });
    try{const result=item.mount(context,mountPoint);if(typeof result==="function")activeCleanup=result;else if(result?.unmount)activeCleanup=()=>result.unmount();}
    catch(e){console.error("[Puppet Client Control] Open failed:",e);mountPoint.appendChild(make("p","pc-control-error","Could not open this control: "+(e.message||e)));}
  }
  function mount(apiRef,workspace){
    featureApi=apiRef;
    const style=make("style");style.id=STYLE_ID;
    style.textContent = `
      .pc-control-heading{font-size:20px;font-weight:800;color:#ff9bcc;margin:0 0 5px}
      .pc-control-intro{color:#bba5b3;font-size:12px;margin:0 0 14px}
      .pc-control-target{color:#ffd2e8;background:#211421;border:1px solid #63334f;border-radius:8px;padding:9px 11px;font-size:12px;margin:0 0 13px}
      .pc-control-search{width:100%;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:8px;padding:11px 12px;font:inherit;outline:none;margin:0 0 13px}
      .pc-control-search:focus{border-color:#ff8fc6}
      .pc-control-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .pc-control-card{min-width:0;text-align:left;display:flex;flex-direction:column;gap:6px;padding:13px;background:#171019;color:#f8eaf2;border:1px solid #512b43;border-radius:10px;cursor:pointer}
      .pc-control-card:hover{background:#291522;border-color:#e879b1}
      .pc-control-card-title{font-size:14px;font-weight:800;color:#ff9bcc}
      .pc-control-card-description{font-size:11px;line-height:1.4;color:#bba5b3}
      .pc-control-empty,.pc-control-error{color:#c6aebe;font-size:12px;padding:12px}
      .pc-control-detail-title{font-size:20px;font-weight:800;color:#ff9bcc;margin:0 0 4px}
      .pc-control-detail-description{font-size:12px;color:#bba5b3;margin:0 0 12px}
      .pc-control-field{display:grid;gap:6px;margin:13px 0}
      .pc-control-field label{font-size:12px;color:#d9c4d1}
      .pc-control-field input[type=number]{width:100%;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:10px;font:inherit}
      .pc-control-toggle{display:flex;align-items:center;gap:9px;color:#f5dce9;font-size:13px;margin:13px 0}
      .pc-control-toggle input{accent-color:#ed78b3;width:16px;height:16px}
      .pc-control-value{color:#ff9bcc;font-weight:800}
      .pc-control-scale{display:flex;justify-content:space-between;color:#9e8998;font-size:10px;margin-top:5px}
      .pc-control-multiplier{background:#211421;border:1px solid #63334f;border-radius:8px;padding:11px;color:#ffb5d8;text-align:center;font-size:12px;margin-top:12px}
      .pc-control-note{font-size:11px;color:#a9909e;line-height:1.5;margin:10px 0}
      .pc-control-state{font-size:12px;color:#ffb5d8;min-height:18px;margin:10px 0}
      .pc-control-back{margin-bottom:12px}
      @media(max-width:460px){.pc-control-grid{gap:7px}.pc-control-card{padding:10px}.pc-control-card-title{font-size:12px}.pc-control-card-description{font-size:10px}}
    `;
    document.head.appendChild(style);
    indexView=make("section");
    indexView.append(make("h1","pc-control-heading","Control"),make("p","pc-control-intro","Search and open controls for your selected Puppet."));
    selectedLabel=make("div","pc-control-target");selectedLabel.setAttribute("aria-live","polite");indexView.appendChild(selectedLabel);
    search=make("input","pc-control-search");search.type="search";search.placeholder="Search your controls…";search.setAttribute("aria-label","Search controls");search.addEventListener("input",render);search.addEventListener("keydown",event=>{if(event&&event.key==="Escape"&&search.value){search.value="";render();}});indexView.appendChild(search);
    grid=make("div","pc-control-grid");indexView.appendChild(grid);
    detailView=make("section");detailView.hidden=true;
    detailTitle=make("h1","pc-control-detail-title");detailDescription=make("p","pc-control-detail-description");detailBody=make("div");
    detailView.append(detailTitle,detailDescription,detailBody);workspace.append(indexView,detailView);
    updateTarget();render();
    const off=apiRef.onSelectionChange(updateTarget);
    const offStatus=apiRef.onParticipantStatus?.(updateTarget);
    return()=>{close();off?.();offStatus?.();style.remove();featureApi=null;indexView=detailView=grid=search=selectedLabel=detailBody=detailTitle=detailDescription=null;};
  }
  function registerControl(def){
    if(!def||typeof def.id!=="string"||!/^[a-z0-9][a-z0-9._-]*$/i.test(def.id))throw new TypeError("Control requires a valid id.");
    if(typeof def.mount!=="function")throw new TypeError("Control requires mount(context, workspace).");
    if(controls.has(def.id))throw new Error("Duplicate control: "+def.id);
    controls.set(def.id,{id:def.id,title:String(def.title||def.id),description:String(def.description||""),keywords:Array.isArray(def.keywords)?def.keywords.map(String):[],mount:def.mount});render();
    return()=>unregisterControl(def.id);
  }
  function unregisterControl(id){id=String(id);if(!controls.has(id))return false;if(activeControl===id)close();controls.delete(id);render();return true;}
  function stop(){close();unregisterFeature?.();unregisterFeature=null;controls.clear();document.getElementById(STYLE_ID)?.remove();if(ROOT.PuppetClientControlPanel===api)delete ROOT.PuppetClientControlPanel;}
  if(!puppeteer||typeof puppeteer.registerFeature!=="function"){console.error("[Puppet Client Control] Puppeteer core unavailable.");return;}
  api=Object.freeze({registerControl,unregisterControl,getControls:()=>[...controls.values()].map(({mount,...x})=>({...x})),stop});
  ROOT.PuppetClientControlPanel=api;
  unregisterFeature=puppeteer.registerFeature({id:"control",title:"Control",mount});
  console.info("[Puppet Client Control] Workspace ready.");
})();