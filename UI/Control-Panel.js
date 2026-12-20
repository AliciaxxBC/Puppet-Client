/* Puppet Client Control Panel: searchable, alphabetical control catalogue. */
(() => {
  "use strict";
  const ROOT=window, STYLE_ID="pc-control-panel-style";
  ROOT.PuppetClientControlPanel?.stop?.();
  const controls=new Map();
  const puppeteer=ROOT.PuppetClientPuppeteer;
  let unregisterFeature=null, activeControl=null, activeCleanup=null, api=null;
  let featureApi=null, indexView=null, detailView=null, grid=null, gridScroll=null, search=null;
  let optionalLoading=false, optionalError="";
  function loadOptionalControls(force=false){
    if(optionalLoading||controls.size)return;
    if(optionalError&&!force)return;
    const runtime=ROOT.PuppetClientRuntime;
    if(!runtime||typeof runtime.loadOptionalBundles!=="function")return;
    optionalLoading=true;optionalError="";render();
    let pending;
    try{pending=runtime.loadOptionalBundles();}
    catch(error){optionalLoading=false;optionalError=String(error?.message||error);render();return;}
    Promise.resolve(pending).then(()=>{
      optionalLoading=false;optionalError="";render();
    }).catch(error=>{
      optionalLoading=false;optionalError=String(error?.message||error);render();
    });
  }
  let targetNameEl=null, targetMetaEl=null, targetPillEl=null, detailBody=null, detailTitle=null, detailDescription=null;
  const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
  function selected(){return featureApi?.getSelectedParticipant?.()||null;}
  function updateTarget(){
    if(!targetNameEl)return;
    const p=selected();
    if(p){
      targetNameEl.textContent=p.label||p.id;
      targetMetaEl.textContent="Player ID "+p.id+" · "+(p.bonded?"Verified connection · Connected":"Tether not verified");
      targetPillEl.textContent=p.bonded?"Connected":"Not verified";
      targetPillEl.className="pc-pill "+(p.bonded?"pc-pill--ok":"pc-pill--warn");
    }else{
      targetNameEl.textContent="No Puppet selected";
      targetMetaEl.textContent="Choose one on Dashboard, or press Open Control in Tethering.";
      targetPillEl.textContent="No target";
      targetPillEl.className="pc-pill pc-pill--muted";
    }
  }
  function render(){
    if(!grid)return;
    const q=String(search?.value||"").trim().toLocaleLowerCase();
    const items=[...controls.values()].filter(x=>[x.title,x.description,...x.keywords].join(" ").toLocaleLowerCase().includes(q)).sort((a,b)=>a.title.localeCompare(b.title));
    grid.replaceChildren();
    if(!items.length){
      const empty=make("div","pc-empty pc-control-empty");
      if(optionalLoading){
        empty.append(
          make("strong","","Loading controls…"),
          make("span","","Downloading and verifying the optional control bundle.")
        );
      }else if(optionalError){
        empty.append(
          make("strong","","Controls could not load"),
          make("span","",optionalError)
        );
        const retry=make("button","pc-button pc-button--compact","Retry loading controls");
        retry.type="button";retry.addEventListener("click",()=>loadOptionalControls(true));
        empty.appendChild(retry);
      }else{
        empty.append(
          make("strong","",controls.size?"No controls match your search":"No controls available"),
          make("span","",controls.size?"Try a different word, or press Escape to clear the search.":"Controls appear here after the feature modules load.")
        );
      }
      grid.appendChild(empty);return;
    }
    for(const item of items){
      const b=make("button","pc-control-card");
      b.type="button";
      b.dataset.control=item.id;
      b.title="Open "+item.title;
      const top=make("span","pc-control-card-top");
      top.append(make("span","pc-control-card-title",item.title),make("span","pc-control-card-arrow","›"));
      b.append(top,make("span","pc-control-card-description",item.description||"Open control"));
      b.addEventListener("click",()=>open(item.id));
      grid.appendChild(b);
    }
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
    const back=make("button","pc-button pc-button--ghost pc-button--compact pc-control-back","← All controls");
    back.type="button";
    back.addEventListener("click",close);
    detailBody.appendChild(back);
    const mountPoint=make("div","pc-control-detail-body");detailBody.appendChild(mountPoint);
    const context=Object.freeze({
      getSelectedParticipant:selected,getParticipants:()=>featureApi.getParticipants(),
      sendCommand:(command,payload,participantId)=>featureApi.sendCommand(command,payload,participantId),
      onResponse:fn=>featureApi.onResponse(fn),onSelectionChange:fn=>featureApi.onSelectionChange(fn),
      onParticipantStatus:fn=>featureApi.onParticipantStatus(fn),
      getSetting:(key,fallback,id)=>featureApi.getControlSetting?featureApi.getControlSetting(item.id,key,fallback,id):featureApi.getSetting(key,fallback,id),
      setSetting:(key,value,id)=>featureApi.setControlSetting?featureApi.setControlSetting(item.id,key,value,id):featureApi.setSetting(key,value,id),
      getControlStatus:(controlId,id)=>featureApi.getControlStatus?featureApi.getControlStatus(controlId||item.id,id):null,
      getControlState:(controlId,id)=>featureApi.getControlState?featureApi.getControlState(controlId||item.id,id):null,
      getLibrary:()=>{
        const own=featureApi.getLibrary(item.id);
        if(own&&Array.isArray(own.items)&&own.items.length)return own;
        // Compatibility: early 0.11 builds stored the Text Overlay library under
        // the Control feature key. Read it once and move it to the control's key.
        if(item.id!=="control"){
          const legacy=featureApi.getLibrary("control");
          if(legacy&&Array.isArray(legacy.items)&&legacy.items.length){
            try{featureApi.setLibrary(legacy,item.id);}catch{}
            return legacy;
          }
        }
        return own;
      },
      setLibrary:value=>featureApi.setLibrary(value,item.id),
      setStatus:message=>featureApi.setStatus(message)
    });
    try{const result=item.mount(context,mountPoint);if(typeof result==="function")activeCleanup=result;else if(result?.unmount)activeCleanup=()=>result.unmount();}
    catch(e){console.error("[Puppet Client Control] Open failed:",e);mountPoint.appendChild(make("p","pc-notice pc-notice--error pc-control-error","Could not open this control: "+(e.message||e)));}
  }

  function buildStyle(){
    const style=make("style");style.id=STYLE_ID;
    style.textContent = `
      .pc-control-workspace{height:100%;min-height:0;display:flex;flex-direction:column}
      .pc-control-index{flex:1;min-height:0;display:flex;flex-direction:column;gap:0;min-width:0}
      .pc-control-head,.pc-control-target-panel,.pc-control-search{flex:0 0 auto}
      .pc-control-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 2px 2px 0;scrollbar-width:thin;scrollbar-color:var(--pc-border-strong) transparent}
      .pc-control-heading{font-size:15px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);margin:0;line-height:1.15}
      .pc-control-intro{color:var(--pc-text-3);font-size:10.5px;line-height:1.35;margin:0}
      .pc-control-head{display:flex;align-items:baseline;gap:8px;min-width:0;margin:0 0 6px}
      .pc-control-head .pc-kicker{flex:0 0 auto}
      .pc-control-head .pc-control-intro{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-target-panel{padding:8px 10px!important;margin:0 0 6px!important;display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
      .pc-control-target-top{display:flex;align-items:center;gap:7px;margin:0;flex:0 0 auto}
      .pc-control-target-top .pc-kicker{display:none}
      .pc-control-target-name{font-size:13px;font-weight:700;letter-spacing:-.01em;line-height:1.2;color:var(--pc-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 120px}
      .pc-control-target-meta{font-size:10px;line-height:1.3;color:var(--pc-text-3);margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 140px}
      .pc-control-search{width:100%;min-height:var(--pc-control-h);box-sizing:border-box;background:var(--pc-bg-sidebar);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);padding:0 10px;font:11.5px/1.3 var(--pc-font);outline:none;margin:0 0 6px;transition:border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-control-search:focus{border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      .pc-control-search::placeholder{color:var(--pc-text-3)}
      .pc-control-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .pc-control-card{min-width:0;text-align:left;display:flex;flex-direction:column;gap:4px;padding:11px 12px;background:var(--pc-surface-1);color:var(--pc-text);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);cursor:pointer;font:inherit;transition:background var(--pc-ease),border-color var(--pc-ease)}
      .pc-control-card:hover{background:var(--pc-surface-2);border-color:var(--pc-border-accent)}
      .pc-control-card:active{background:var(--pc-surface-active)}
      .pc-control-card:focus-visible{outline:none;border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      .pc-control-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .pc-control-card-title{font-size:12.5px;font-weight:700;color:var(--pc-text);line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pc-control-card-arrow{flex:0 0 auto;color:var(--pc-text-3);font-size:14px;line-height:1;transition:color var(--pc-ease),transform var(--pc-ease)}
      .pc-control-card:hover .pc-control-card-arrow{color:var(--pc-accent-text);transform:translateX(2px)}
      .pc-control-card-description{font-size:11px;line-height:1.45;color:var(--pc-text-3);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .pc-control-empty{grid-column:1/-1}
      .pc-control-error{margin:0}
      .pc-control-detail{display:grid;gap:0;min-width:0}
      .pc-control-detail-title{font-size:20px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);margin:0 0 3px;line-height:1.25}
      .pc-control-detail-description{font-size:11.5px;line-height:1.5;color:var(--pc-text-3);margin:0 0 10px}
      .pc-control-detail-body{display:grid;gap:8px;min-width:0}
      .pc-control-back{justify-self:start;margin:0;color:var(--pc-text-2)}
      .pc-control-field{display:grid;gap:5px;min-width:0}
      .pc-control-field label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .pc-control-field input[type=number],.pc-control-field input[type=text],.pc-control-field select{width:100%;min-height:var(--pc-control-h);box-sizing:border-box;background:var(--pc-bg-sidebar);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);padding:7px 10px;font:12px/1.4 var(--pc-font);outline:none;transition:border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-control-field input:focus,.pc-control-field select:focus{border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      .pc-control-field input:disabled,.pc-control-field select:disabled{opacity:.45;cursor:not-allowed}
      .pc-control-toggle{display:flex;flex-direction:row-reverse;align-items:center;justify-content:space-between;gap:10px;color:var(--pc-text);font-size:12px;font-weight:600;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;padding:10px 11px;margin:0;cursor:pointer}
      .pc-control-toggle input{flex:0 0 auto;margin:0}
      .pc-control-value{color:var(--pc-accent-text);font-weight:700;font-variant-numeric:tabular-nums}
      .pc-control-scale{display:flex;justify-content:space-between;color:var(--pc-text-3);font-size:10px;margin-top:2px}
      .pc-control-multiplier{background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);padding:10px 11px;color:var(--pc-accent-text);text-align:center;font-size:11.5px;font-weight:600;line-height:1.4}
      .pc-control-note{font-size:11px;color:var(--pc-text-3);line-height:1.5;margin:0}
      .pc-control-state{font-size:11.5px;color:var(--pc-text-2);line-height:1.45;min-height:17px;margin:0}
      .pc-control-target{display:flex;align-items:center;gap:8px;min-height:34px;padding:8px 10px;background:var(--pc-bg-sidebar);border:1px solid var(--pc-border);border-left:2px solid var(--pc-border-accent);border-radius:var(--pc-radius-sm);color:var(--pc-text-2);font-size:11px;line-height:1.45;overflow-wrap:anywhere}
      .pc-control-detail-title{font-size:15px!important;margin:0 0 2px!important}
      .pc-control-detail-description{font-size:10.5px!important;margin:0 0 6px!important}
      @media(max-width:560px){.pc-control-head{margin-bottom:5px}.pc-control-target-panel{gap:5px 7px}.pc-control-target-name{font-size:12.5px}.pc-control-target-meta{flex-basis:100%;white-space:normal}}
      @media(max-width:420px){.pc-control-grid{grid-template-columns:1fr}.pc-control-card{padding:10px 11px}.pc-control-target-name{font-size:12px}.pc-control-head .pc-control-intro{display:none}}
    `;
    return style;
  }

  function mount(apiRef,workspace){
    featureApi=apiRef;
    const style=buildStyle();
    document.head.appendChild(style);
    indexView=make("section","pc-control-index");
    const head=make("div","pc-control-head");
    head.append(make("h1","pc-control-heading","Control"),make("p","pc-control-intro","Search and open controls for your selected Puppet."));
    const targetPanel=make("section","pc-card pc-card--accent pc-control-target-panel");
    const targetTop=make("div","pc-control-target-top");
    targetTop.append(make("span","pc-kicker","Current target"));
    targetPillEl=make("span","No target","pc-pill pc-pill--muted");
    targetPillEl.dataset.targetState="";
    targetTop.appendChild(targetPillEl);
    targetNameEl=make("div","No Puppet selected","pc-control-target-name");
    targetMetaEl=make("p","Choose one on Dashboard, or press Open Control in Tethering.","pc-control-target-meta");
    targetMetaEl.setAttribute("aria-live","polite");
    targetPanel.append(targetTop,targetNameEl,targetMetaEl);
    search=make("input","pc-control-search");search.type="search";search.placeholder="Search controls…";search.setAttribute("aria-label","Search controls");search.addEventListener("input",render);search.addEventListener("keydown",event=>{if(event&&event.key==="Escape"&&search.value){search.value="";render();}});
    grid=make("div","pc-control-grid");
    gridScroll=make("div","pc-control-scroll");
    gridScroll.appendChild(grid);
    indexView.append(head,targetPanel,search,gridScroll);
    workspace.classList?.add?.("pc-control-workspace");
    detailView=make("section","pc-control-detail");detailView.hidden=true;
    detailTitle=make("h1","pc-control-detail-title");detailDescription=make("p","pc-control-detail-description");detailBody=make("div","pc-control-detail-inner");
    detailView.append(detailTitle,detailDescription,detailBody);workspace.append(indexView,detailView);
    updateTarget();render();
    const off=apiRef.onSelectionChange(updateTarget);
    const offStatus=apiRef.onParticipantStatus?.(updateTarget);
    return()=>{close();off?.();offStatus?.();style.remove();workspace.classList?.remove?.("pc-control-workspace");featureApi=null;indexView=detailView=grid=gridScroll=search=detailBody=detailTitle=detailDescription=targetNameEl=targetMetaEl=targetPillEl=null;};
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
  unregisterFeature=puppeteer.registerFeature({id:"control",title:"Control",mount,activate:()=>loadOptionalControls()});
  console.info("[Puppet Client Control] Workspace ready.");
})();
