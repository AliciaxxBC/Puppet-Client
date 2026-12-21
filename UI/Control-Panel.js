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
  let targetNameEl=null, targetMetaEl=null, targetPillEl=null, detailBody=null, detailTitle=null, detailDescription=null, backButton=null;
  const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
  function selected(){return featureApi?.getSelectedParticipant?.()||null;}
  function updateTarget(){
    if(!targetNameEl)return;
    const p=selected();
    if(p){
      targetNameEl.textContent=p.label||p.id;
      targetMetaEl.textContent="Player ID "+p.id+" · "+(p.bonded?"Verified connection":"Tether not verified");
      targetPillEl.textContent=p.bonded?"Connected":"Not verified";
      targetPillEl.className="pc-pill "+(p.bonded?"pc-pill--ok":"pc-pill--warn");
    }else{
      targetNameEl.textContent="No Puppet selected";
      targetMetaEl.textContent="Select a Puppet on Dashboard or in Tethering.";
      targetPillEl.textContent="No target";
      targetPillEl.className="pc-pill pc-pill--muted";
    }
    if(targetNameEl.title!==undefined)targetNameEl.title=targetNameEl.textContent||"";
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
          make("span","","Preparing the control modules.")
        );
      }else if(optionalError){
        empty.append(
          make("strong","","Controls could not load"),
          make("span","",optionalError)
        );
        const retry=make("button","pc-button pc-button--compact pc-control-retry","Retry loading controls");
        retry.type="button";retry.addEventListener("click",()=>loadOptionalControls(true));
        empty.appendChild(retry);
      }else{
        empty.append(
          make("strong","",controls.size?"No controls match":"No controls available"),
          make("span","",controls.size?"Try another search.":"Controls appear here when the feature modules load.")
        );
      }
      grid.appendChild(empty);return;
    }
    for(const item of items){
      const b=make("button","pc-control-card");
      b.type="button";
      b.dataset.control=item.id;
      b.title="Open "+item.title;
      b.setAttribute("aria-label","Open "+item.title);
      const top=make("span","pc-control-card-top");
      const arrow=make("span","pc-control-card-arrow","›");
      arrow.setAttribute?.("aria-hidden","true");
      top.append(make("span","pc-control-card-title",item.title),arrow);
      b.append(top,make("span","pc-control-card-description",item.description||"Open control"));
      b.addEventListener("click",()=>open(item.id));
      grid.appendChild(b);
    }
  }
  function close(){
    const returning=!!(detailView&&!detailView.hidden);
    try{activeCleanup?.();}catch(e){console.error("[Puppet Client Control] Cleanup failed:",e);}
    activeCleanup=null;activeControl=null;
    if(detailBody)detailBody.replaceChildren();
    if(detailView)detailView.hidden=true;
    if(indexView)indexView.hidden=false;
    render();
    if(returning)search?.focus?.();
  }
  function open(id){
    const item=controls.get(String(id));if(!item||!featureApi)return;
    close();activeControl=item.id;indexView.hidden=true;detailView.hidden=false;
    detailTitle.textContent=item.title;detailDescription.textContent=item.description||"";
    if(detailDescription.hidden!==undefined)detailDescription.hidden=!item.description;
    backButton?.focus?.();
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
      .pc-control-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 4px 4px 0}
      .pc-control-heading{font-size:15px;font-weight:700;letter-spacing:-.015em;color:var(--pc-text);margin:0;line-height:1.2}
      .pc-control-intro{color:var(--pc-text-3);font-size:12px;line-height:1.4;margin:0}
      .pc-control-head{display:flex;align-items:baseline;gap:8px;min-width:0;margin:0 0 6px}
      .pc-control-head .pc-control-intro{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-target-panel{padding:8px 10px!important;margin:0 0 6px!important;display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"name pill" "meta pill";align-items:center;column-gap:10px;row-gap:1px;min-width:0;background:var(--pc-sheen),radial-gradient(120% 170% at 0% 0%,rgba(var(--pc-accent-rgb),.15),transparent 62%),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));border:1px solid var(--pc-border-accent);border-radius:var(--pc-radius-md);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-card)}
      .pc-control-target-top{grid-area:pill;display:flex;align-items:center;gap:7px;margin:0;min-width:0}
      .pc-control-target-top .pc-kicker{display:none}
      .pc-control-target-name{grid-area:name;font-size:13px;font-weight:700;letter-spacing:-.012em;line-height:1.3;color:var(--pc-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-target-meta{grid-area:meta;font-size:11.5px;line-height:1.4;color:var(--pc-text-2);margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-search{width:100%;min-height:var(--pc-control-h);box-sizing:border-box;background:var(--pc-well-bg);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);padding:0 11px;font:500 12.5px/1.3 var(--pc-font);outline:none;margin:0 0 6px;box-shadow:var(--pc-shadow-inset);transition:border-color var(--pc-ease),box-shadow var(--pc-ease),background-color var(--pc-ease)}
      .pc-control-search:hover{border-color:var(--pc-border-accent)}
      .pc-control-search:focus{border-color:var(--pc-accent);background:var(--pc-well);box-shadow:var(--pc-ring),var(--pc-shadow-inset)}
      .pc-control-search::placeholder{color:var(--pc-text-3);opacity:.9}
      .pc-control-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .pc-control-card{position:relative;min-width:0;text-align:left;display:flex;flex-direction:column;gap:5px;padding:12px 14px 12px 15px;background:var(--pc-sheen),var(--pc-card-bg);color:var(--pc-text);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);cursor:pointer;font:inherit;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.045),0 1px 2px rgba(var(--pc-ink-rgb),.24);transition:background-color var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease),transform var(--pc-ease)}
      .pc-control-card::before{content:"";position:absolute;left:0;top:8px;bottom:8px;width:3px;border-radius:0 3px 3px 0;background:linear-gradient(180deg,var(--pc-accent-text),var(--pc-accent));opacity:0;transition:opacity var(--pc-ease)}
      .pc-control-card:hover{background:var(--pc-sheen),linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-2));border-color:var(--pc-border-accent);box-shadow:var(--pc-shadow-raised);transform:translateY(-1px)}
      .pc-control-card:hover::before,.pc-control-card:focus-visible::before{opacity:1}
      .pc-control-card:active{background:var(--pc-surface-active);transform:none;box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.45)}
      .pc-control-card:focus-visible{outline:none;border-color:var(--pc-accent);box-shadow:var(--pc-ring),var(--pc-shadow-card)}
      .pc-control-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .pc-control-card-title{font-size:13.5px;font-weight:600;letter-spacing:-.008em;color:var(--pc-text);line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pc-control-card-arrow{flex:0 0 auto;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;border:1px solid var(--pc-border-soft);background:var(--pc-well);color:var(--pc-text-3);font-size:15px;line-height:1;opacity:.9;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.04);transition:color var(--pc-ease),background var(--pc-ease),border-color var(--pc-ease),transform var(--pc-ease),opacity var(--pc-ease)}
      .pc-control-card:hover .pc-control-card-arrow,.pc-control-card:focus-visible .pc-control-card-arrow{opacity:1;color:var(--pc-accent-soft);background:var(--pc-accent-tint-strong);border-color:var(--pc-border-accent);transform:translateX(2px)}
      .pc-control-card-description{font-size:12px;line-height:1.5;color:var(--pc-text-2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .pc-control-empty{grid-column:1/-1;padding:22px 16px;background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.06),transparent 60%),var(--pc-well-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);box-shadow:var(--pc-shadow-inset)}
      .pc-control-retry{margin-top:4px;justify-self:start;min-height:28px}
      .pc-control-error{margin:0;border-left:3px solid var(--pc-danger)}
      .pc-control-detail{display:grid;gap:12px;min-width:0}
      .pc-control-detail-head{display:grid;gap:4px;min-width:0;padding-bottom:2px}
      .pc-control-back{justify-self:start;margin:0 0 2px -8px;min-height:28px;color:var(--pc-text-2)}
      .pc-control-back:hover:not(:disabled){color:var(--pc-text);background:rgba(var(--pc-soft-rgb),.07);border-color:var(--pc-border-soft);box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .pc-control-detail-title{font-size:21px;font-weight:700;letter-spacing:-.018em;color:var(--pc-text);margin:0;line-height:1.22}
      .pc-control-detail-description{font-size:12px;line-height:1.5;color:var(--pc-text-2);margin:0;max-width:64ch}
      .pc-control-detail-inner{display:grid;gap:8px;min-width:0}
      .pc-control-detail-body{display:grid;gap:8px;min-width:0}
      @media(forced-colors:active){.pc-control-card:focus-visible,.pc-control-search:focus,.pc-control-retry:focus-visible{outline:2px solid Highlight;outline-offset:2px}}
      @media(max-width:560px){.pc-control-head{margin-bottom:5px}.pc-control-head{flex-wrap:wrap;row-gap:2px}.pc-control-target-panel{gap:2px 8px}.pc-control-target-name{font-size:13px}.pc-control-target-meta{font-size:11px}.pc-control-grid{gap:8px}.pc-control-card{padding:12px}}
      @media(max-width:420px){.pc-control-grid{grid-template-columns:1fr}.pc-control-card{padding:11px 12px 11px 14px}.pc-control-head .pc-control-intro{white-space:normal}}
      @media (prefers-reduced-motion:reduce){.pc-control-card,.pc-control-card::before,.pc-control-card-arrow,.pc-control-search,.pc-control-toggle,.pc-control-field input,.pc-control-field select{transition:none}}
    `;
    return style;
  }

  function mount(apiRef,workspace){
    featureApi=apiRef;
    const style=buildStyle();
    document.head.appendChild(style);
    indexView=make("section","pc-control-index");
    const head=make("div","pc-control-head");
    head.append(make("h1","pc-control-heading","Control"),make("p","pc-control-intro","Choose a control for the selected Puppet."));
    const targetPanel=make("section","pc-card pc-control-target-panel");
    const targetTop=make("div","pc-control-target-top");
    targetTop.append(make("span","pc-kicker","Current target"));
    targetPillEl=make("span","No target","pc-pill pc-pill--muted");
    targetPillEl.dataset.targetState="";
    targetTop.appendChild(targetPillEl);
    targetNameEl=make("div","No Puppet selected","pc-control-target-name");
    targetMetaEl=make("p","Select a Puppet on Dashboard or in Tethering.","pc-control-target-meta");
    targetMetaEl.setAttribute("aria-live","polite");
    targetPanel.append(targetNameEl,targetMetaEl,targetTop);
    search=make("input","pc-control-search");search.type="search";search.placeholder="Search controls…";search.setAttribute("aria-label","Search controls");search.addEventListener("input",render);search.addEventListener("keydown",event=>{if(event&&event.key==="Escape"&&search.value){search.value="";render();}});
    grid=make("div","pc-control-grid");
    gridScroll=make("div","pc-control-scroll");
    gridScroll.appendChild(grid);
    indexView.append(head,targetPanel,search,gridScroll);
    workspace.classList?.add?.("pc-control-workspace");
    detailView=make("section","pc-control-detail");detailView.hidden=true;
    const detailHead=make("div","pc-control-detail-head");
    backButton=make("button","pc-button pc-button--ghost pc-button--compact pc-control-back","← All controls");
    backButton.type="button";backButton.title="Back to all controls";backButton.addEventListener("click",close);
    detailTitle=make("h1","pc-control-detail-title");
    detailDescription=make("p","pc-control-detail-description");
    detailHead.append(backButton,detailTitle,detailDescription);
    detailBody=make("div","pc-control-detail-inner");
    detailView.append(detailHead,detailBody);workspace.append(indexView,detailView);
    updateTarget();render();
    const off=apiRef.onSelectionChange(updateTarget);
    const offStatus=apiRef.onParticipantStatus?.(updateTarget);
    return()=>{close();off?.();offStatus?.();style.remove();workspace.classList?.remove?.("pc-control-workspace");featureApi=null;indexView=detailView=grid=gridScroll=search=detailBody=detailTitle=detailDescription=targetNameEl=targetMetaEl=targetPillEl=backButton=null;};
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
