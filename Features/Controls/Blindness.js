/* Puppet Client Blindness control: persistent overlay settings plus optional Timed Blindness. */
(() => {
  "use strict";
  const ROOT=window;
  if(!ROOT.PuppetClientControlPanel){console.error("[Puppet Client Blindness] Control panel unavailable.");return;}
  ROOT.PuppetClientControlPanel.registerControl({
    id:"blindness",title:"Blindness",
    description:"Apply persistent blur and blackout overlays to the Puppet's room and/or chat, with an optional countdown timer.",
    keywords:["blindness","blur","blackout","overlay","opacity","obscure","screen","timer","countdown","timed"],
    mount(context,workspace){
      const TIMER=ROOT.PuppetClientBlindnessTimer;
      if(!TIMER){console.error("[Puppet Client Blindness] Shared timer model unavailable.");return()=>{};}
      const state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      const draft={enabled:false,durationMs:TIMER.LIMITS.DEFAULT_DURATION_MS,preset:"classic",style:TIMER.presetStyle("classic"),savedPresets:[],savedPresetName:null};
      let selectedId=null,lastBonded=false,attachedTimer=null,remoteTimerState=null,pendingTimerId=null,pendingTimerCancel=false,pendingTimerStatus=null,lastTimerError=null,statusTicker=null;
      const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
      const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
      const root=el("div","pc-feature pc-blindness"),target=el("div","pc-control-target","No Puppet selected."),status=el("p","pc-feature-status pc-control-state","Choose a Puppet.");
      const controls={};
      const previews={};
      const coverageGroups={};
      const percentControls={};
      const timerInputs=[];
      const previewBase="https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Features/Controls/assets/";
      const positionLabels={"top-left":"Top left","top-center":"Top centre","top-right":"Top right","middle-left":"Middle left","center":"Centre","middle-right":"Middle right","bottom-left":"Bottom left","bottom-center":"Bottom centre","bottom-right":"Bottom right"};
      function refreshPreviews(){
        const subBlurPx=(state.blurStrength/100)*(state.blurStrength/100)*30;
        for(const area of ["room","chat"]){
          const preview=previews[area];
          if(!preview)continue;
          const blurApplies=state.blurEnabled&&state.blurStrength>0&&(state.blurCoverage==="both"||state.blurCoverage===area);
          const darkenApplies=state.blackoutEnabled&&state.blackoutOpacity>0&&(state.blackoutCoverage==="both"||state.blackoutCoverage===area);
          const width=preview.card.clientWidth;
          const height=preview.card.clientHeight;
          const imageWidth=preview.image.naturalWidth;
          const imageHeight=preview.image.naturalHeight;
          const coverScale=width>0&&height>0&&imageWidth>0&&imageHeight>0
            ?Math.max(width/imageWidth,height/imageHeight):0;
          const previewBlurPx=subBlurPx*coverScale;
          preview.blur.style.backdropFilter=blurApplies&&previewBlurPx>0?"blur("+previewBlurPx+"px)":"none";
          preview.blur.style.webkitBackdropFilter=blurApplies&&previewBlurPx>0?"blur("+previewBlurPx+"px)":"none";
          preview.darken.style.opacity=darkenApplies?String(state.blackoutOpacity/100):"0";
        }
      }
      const style=el("style");
      style.textContent=`
        .pc-blindness{display:grid;gap:10px;min-width:0}
        .lb-card{display:grid;gap:10px;min-width:0}
        .lb-heading{font-size:11.5px;font-weight:700;color:var(--pc-text)}
        .lb-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer}
        .lb-toggle-row .lb-heading{font-size:12px;font-weight:700}
        .lb-value-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .lb-coverage{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
        .lb-coverage .pc-button{width:100%}
        #pc-puppeteer .lb-number{width:78px;flex:0 0 78px;text-align:right}
        .lb-caption{font-size:10.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .lb-preview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
        .lb-preview-card{position:relative;min-width:0;aspect-ratio:1.42;overflow:hidden;border:1px solid var(--pc-border-strong);border-radius:8px;background:#0c0b10}
        .lb-preview-image{display:block;width:100%;height:100%;object-fit:cover;object-position:center}
        .lb-preview-blur{position:absolute;inset:0;pointer-events:none;-webkit-backdrop-filter:blur(0);backdrop-filter:blur(0)}
        .lb-preview-darken{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .12s ease}
        .lb-preview-label{position:absolute;left:8px;top:8px;padding:3px 7px;border-radius:5px;background:rgba(11,9,14,.82);border:1px solid rgba(255,255,255,.08);color:var(--pc-text);font-size:9.5px;font-weight:700;letter-spacing:.05em;pointer-events:none}
        .tb-section{display:grid;gap:9px;min-width:0}
        .tb-duration-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px}
        .tb-duration-grid .pc-button{width:100%;padding:6px 3px;font-size:10px}
        .tb-duration-grid .pc-button[aria-pressed="true"]{border-color:var(--pc-accent,#c084fc);background:var(--pc-surface-3)}
        .tb-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
        .tb-select{min-width:0;flex:1 1 120px}
        .tb-custom-duration{display:flex;align-items:center;gap:6px}
        .tb-custom-duration input{width:74px;text-align:right}
        .tb-preview{position:relative;height:96px;overflow:hidden;border:1px solid var(--pc-border-strong);border-radius:8px;background:linear-gradient(135deg,#0b0a0e 0%,#1d1424 48%,#07070a 100%)}
        .tb-preview::before{content:"";position:absolute;inset:-18%;background:radial-gradient(circle at 30% 35%,rgba(192,132,252,.38),transparent 42%),radial-gradient(circle at 72% 62%,rgba(244,114,182,.25),transparent 46%);filter:blur(12px);opacity:.9}
        .tb-preview-timer{position:absolute;z-index:1;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:.05em;line-height:1.1;white-space:nowrap;padding:4px 9px;border-radius:9px;max-width:calc(100% - 10px);overflow:hidden;text-overflow:ellipsis}
        .tb-preview-caption{position:absolute;right:7px;bottom:6px;z-index:1;font-size:8.5px;letter-spacing:.08em;text-transform:uppercase;color:rgba(255,255,255,.55);pointer-events:none}
        .tb-details{border:1px solid var(--pc-border);border-radius:8px;background:var(--pc-surface-2);padding:8px 10px}
        .tb-details summary{cursor:pointer;font-size:11.5px;font-weight:700;color:var(--pc-text)}
        .tb-details-grid{display:grid;gap:8px;margin-top:9px}
        .tb-color{width:44px;height:26px;padding:0;border:1px solid var(--pc-border);border-radius:6px;background:transparent}
        .tb-size{display:flex;align-items:center;gap:6px}
        .tb-size input[type=range]{flex:1;min-width:0}
        .tb-size input[type=number]{width:58px;text-align:right}
        .tb-actions{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px}
        .tb-actions .pc-button{width:100%}
        .tb-status{font-size:10.5px;line-height:1.45;color:var(--pc-text-2);margin:0;min-height:1.4em}
        .tb-status[data-timer-state="failed"]{color:#ff9c9c}
        .tb-status[data-timer-state="expired"]{color:#ffd28a}
        .tb-error{font-size:10px;line-height:1.4;color:#ff9c9c;margin:0;min-height:0}
        @media(max-width:360px){.lb-preview-grid{gap:6px}.lb-preview-label{left:5px;top:5px;padding:2px 5px;font-size:9px}.tb-duration-grid{gap:3px}.tb-duration-grid .pc-button{font-size:9px;padding:5px 2px}}
      `;
      function field(label,control){const wrap=el("div","");const l=el("div","lb-value-row");l.append(el("span","lb-heading",label),control);wrap.append(l);return wrap;}
      function markTimerInput(node){timerInputs.push(node);return node;}
      function visualActive(){return state.blurEnabled===true||state.blackoutEnabled===true;}
      function savePrefs(){
        const p=context.getSelectedParticipant();if(!p)return;
        const duration=TIMER.validateDuration(draft.durationMs);
        context.setSetting("timerPrefs",{
          enabled:draft.enabled===true,
          durationMs:duration.ok?duration.durationMs:TIMER.LIMITS.DEFAULT_DURATION_MS,
          preset:TIMER.PRESET_NAMES.includes(draft.preset)?draft.preset:"classic",
          style:clone(draft.style),
          savedPresets:clone(draft.savedPresets),
          savedPresetName:draft.savedPresetName
        },p.id);
      }
      function loadPrefs(p){
        draft.enabled=false;draft.durationMs=TIMER.LIMITS.DEFAULT_DURATION_MS;draft.preset="classic";
        draft.style=TIMER.presetStyle("classic");draft.savedPresets=[];draft.savedPresetName=null;
        const saved=p?context.getSetting("timerPrefs",null,p.id):null;
        if(!saved||typeof saved!=="object")return;
        draft.enabled=saved.enabled===true;
        const duration=TIMER.validateDuration(saved.durationMs);
        if(duration.ok)draft.durationMs=duration.durationMs;
        if(Array.isArray(saved.savedPresets)){
          const seen=new Set();
          for(const item of saved.savedPresets){
            if(draft.savedPresets.length>=TIMER.LIMITS.MAX_SAVED_PRESETS)break;
            if(!item||typeof item!=="object")continue;
            const name=typeof item.name==="string"?item.name.trim().slice(0,TIMER.LIMITS.MAX_PRESET_NAME_CHARS):"";
            if(!name||seen.has(name.toLowerCase()))continue;
            const checked=TIMER.validateStyle(item.style,TIMER.PRESETS.custom.style);
            if(!checked.ok)continue;
            seen.add(name.toLowerCase());draft.savedPresets.push({name,style:checked.style});
          }
        }
        const presetName=TIMER.PRESET_NAMES.includes(saved.preset)?saved.preset:"classic";
        if(presetName==="custom"){
          const checked=TIMER.validateStyle(saved.style,TIMER.PRESETS.custom.style);
          draft.style=checked.ok?checked.style:TIMER.presetStyle("custom");
          draft.preset="custom";
          const match=draft.savedPresets.find(item=>item.name===saved.savedPresetName);
          draft.savedPresetName=match?match.name:null;
        }else{
          draft.preset=presetName;draft.style=TIMER.presetStyle(presetName);
        }
      }
      function makeToggle(key,label,desc,onChange){
        const row=el("label","lb-toggle-row"),copy=el("div","");copy.append(el("div","lb-heading",label),el("div","lb-caption",desc));
        const input=el("input","pc-toggle lb-toggle");input.type="checkbox";input.checked=state[key];
        input.addEventListener("change",()=>{state[key]=input.checked;if(onChange)onChange();refreshPreviews();send(true);});controls[key]=input;
        row.append(copy,input);
        return row;
      }
      function makeCoverage(key){
        const wrap=el("div","lb-coverage");coverageGroups[key]=wrap;
        for(const [value,label] of [["room","Room"],["chat","Chat"],["both","Both"]]){
          const b=el("button","pc-button pc-button--compact lb-choice",label);b.type="button";b.setAttribute("aria-pressed",String(state[key]===value));
          b.addEventListener("click",()=>{state[key]=value;for(const x of wrap.children)x.setAttribute("aria-pressed",String(x===b));refreshPreviews();send(true);});wrap.append(b);
        }return wrap;
      }
      function makePercent(key,label,max=100){
        const wrap=el("div","pc-control-field");const head=el("div","lb-value-row");head.append(el("span","lb-heading",label));
        const number=el("input","pc-input lb-number");number.type="number";number.min="0";number.max=String(max);number.step="1";number.value=String(state[key]);number.setAttribute("aria-label",label+" percentage");head.append(number);
        const range=el("input","pc-range lb-range");range.type="range";range.min="0";range.max=String(max);range.step="1";range.value=String(state[key]);range.setAttribute("aria-label",label);
        const set=v=>{const n=Math.max(0,Math.min(max,Math.round(Number(v)||0)));state[key]=n;range.value=String(n);number.value=String(n);refreshPreviews();};
        range.addEventListener("input",()=>{set(range.value);});range.addEventListener("change",()=>send(true));
        number.addEventListener("input",()=>{if(number.value!=="")set(number.value);});
        number.addEventListener("change",()=>{set(number.value);send(true);});
        wrap.append(head,range);percentControls[key]={range,number};return wrap;
      }
      const blur=el("section","pc-feature-card lb-card");
      const blurHead=el("div","pc-feature-head");blurHead.append(el("div","pc-feature-kicker","Visual overlay"),el("h2","pc-feature-title","Blur"));
      blur.append(blurHead,makeToggle("blurEnabled","Enable blur","Applies a backdrop blur to the selected area."),field("Coverage",makeCoverage("blurCoverage")),makePercent("blurStrength","Blur strength"));
      const previewSection=el("section","pc-feature-card lb-card lb-preview-section");
      const previewHead=el("div","pc-feature-head");previewHead.append(el("div","pc-feature-kicker","Preview"),el("h2","pc-feature-title","What the Puppet sees"));
      previewSection.append(previewHead);
      const previewGrid=el("div","lb-preview-grid");
      for(const [area,label,file] of [["room","ROOM","pc-blindness-room.webp"],["chat","CHAT","pc-blindness-chat.webp"]]){
        const card=el("div","lb-preview-card");
        const image=el("img","lb-preview-image");
        image.src=previewBase+file;
        image.alt=area==="room"?"Room view preview":"Chat view preview";
        image.loading="lazy";
        const blur=el("div","lb-preview-blur");
        const darken=el("div","lb-preview-darken");
        const tag=el("div","lb-preview-label",label);
        card.append(image,blur,darken,tag);
        image.addEventListener("load",refreshPreviews,{once:true});
        previewGrid.append(card);
        previews[area]={card,image,blur,darken};
      }
      previewSection.append(previewGrid,el("div","lb-caption","These previews mirror the selected Puppet's Room and Chat blur and blackout settings."));
      const blackout=el("section","pc-feature-card lb-card");
      const blackoutHead=el("div","pc-feature-head");blackoutHead.append(el("div","pc-feature-kicker","Visual overlay"),el("h2","pc-feature-title","Blackout"));
      blackout.append(blackoutHead,makeToggle("blackoutEnabled","Enable blackout","Adds a black overlay; percentage controls its opacity."),field("Coverage",makeCoverage("blackoutCoverage")),makePercent("blackoutOpacity","Blackout opacity"));

      // Optional Timed Blindness section. Draft changes never send commands or
      // start a timer; only Apply/Update Timer sends a new timer operation.
      const timerSection=el("section","pc-feature-card lb-card tb-section");
      const timerHead=el("div","pc-feature-head");timerHead.append(el("div","pc-feature-kicker","Optional countdown"),el("h2","pc-feature-title","Timed Blindness"));
      timerSection.append(timerHead);

      const timerToggleCopy=el("div","");timerToggleCopy.append(el("div","lb-heading","Enable timer"),el("div","lb-caption","Adds a readable countdown over Black or Blur. The Puppet enforces expiry; blindness remains indefinite without a timer."));
      const timerToggle=markTimerInput(el("input","pc-toggle lb-toggle"));timerToggle.type="checkbox";timerToggle.setAttribute("aria-label","Enable Timed Blindness timer");
      const timerToggleRow=el("label","lb-toggle-row");timerToggleRow.append(timerToggleCopy,timerToggle);
      timerSection.append(timerToggleRow);

      const durationButtons=[];
      const durationPresets=[[30000,"30s"],[60000,"1m"],[300000,"5m"],[600000,"10m"],[1800000,"30m"]];
      const durationGrid=el("div","tb-duration-grid");
      for(const [ms,label] of durationPresets){
        const b=markTimerInput(el("button","pc-button pc-button--compact",label));b.type="button";b.setAttribute("aria-pressed","false");
        b.addEventListener("click",()=>{draft.durationMs=ms;timerError.textContent="";customDuration.value=String(Math.round(ms/1000));refreshTimerControls();refreshTimerPreview();savePrefs();});
        durationButtons.push({ms,button:b});durationGrid.append(b);
      }
      timerSection.append(durationGrid);
      const customDuration=markTimerInput(el("input","pc-input"));customDuration.type="number";customDuration.min="1";customDuration.max="86400";customDuration.step="1";customDuration.value=String(Math.round(draft.durationMs/1000));customDuration.setAttribute("aria-label","Custom timer duration in seconds");
      const customDurationRow=el("div","tb-row");const customWrap=el("div","tb-custom-duration");customWrap.append(el("span","lb-caption","Custom (seconds)"),customDuration);
      const durationLabel=el("span","lb-caption","5 minutes");customDurationRow.append(customWrap,durationLabel);
      customDuration.addEventListener("input",()=>{
        const seconds=Number(customDuration.value);
        draft.durationMs=Number.isFinite(seconds)&&seconds>0?Math.round(seconds*1000):null;
        timerError.textContent="";refreshTimerControls();refreshTimerPreview();if(TIMER.validateDuration(draft.durationMs).ok)savePrefs();
      });
      timerSection.append(customDurationRow);

      const appearanceSelect=markTimerInput(el("select","pc-input tb-select"));appearanceSelect.setAttribute("aria-label","Timer appearance preset");
      const appearanceRow=el("div","tb-row");appearanceRow.append(el("span","lb-heading","Appearance"),appearanceSelect);
      timerSection.append(appearanceRow);

      const timerPreview=el("div","tb-preview");
      const timerPreviewText=el("div","tb-preview-timer","04:59");
      timerPreview.append(timerPreviewText,el("div","tb-preview-caption","Live preview · not active"));
      timerSection.append(timerPreview);

      const customDetails=el("details","tb-details"),customSummary=el("summary","","Custom appearance");
      customDetails.append(customSummary);
      const customGrid=el("div","tb-details-grid");
      const colorInput=markTimerInput(el("input","tb-color"));colorInput.type="color";colorInput.value=draft.style.color;colorInput.setAttribute("aria-label","Timer text colour");
      const sizeRange=markTimerInput(el("input"));sizeRange.type="range";sizeRange.min=String(TIMER.LIMITS.MIN_FONT_SIZE);sizeRange.max=String(TIMER.LIMITS.MAX_FONT_SIZE);sizeRange.step="1";sizeRange.value=String(draft.style.fontSize);sizeRange.setAttribute("aria-label","Timer text size");
      const sizeNumber=markTimerInput(el("input","pc-input"));sizeNumber.type="number";sizeNumber.min=String(TIMER.LIMITS.MIN_FONT_SIZE);sizeNumber.max=String(TIMER.LIMITS.MAX_FONT_SIZE);sizeNumber.step="1";sizeNumber.value=String(draft.style.fontSize);sizeNumber.setAttribute("aria-label","Timer text size number");
      const sizeWrap=el("div","tb-size");sizeWrap.append(sizeRange,sizeNumber);
      const placementSelect=markTimerInput(el("select","pc-input"));placementSelect.setAttribute("aria-label","Timer placement");
      for(const position of TIMER.POSITIONS){const option=el("option","",positionLabels[position]);option.value=position;placementSelect.append(option);}
      const backgroundInput=markTimerInput(el("input"));backgroundInput.type="checkbox";backgroundInput.checked=draft.style.background!==false;backgroundInput.setAttribute("aria-label","Timer backing");
      const outlineInput=markTimerInput(el("input"));outlineInput.type="checkbox";outlineInput.checked=draft.style.outline!==false;outlineInput.setAttribute("aria-label","Timer outline");
      const saveNameInput=markTimerInput(el("input","pc-input"));saveNameInput.type="text";saveNameInput.maxLength=TIMER.LIMITS.MAX_PRESET_NAME_CHARS;saveNameInput.placeholder="Preset name";saveNameInput.setAttribute("aria-label","Saved preset name");
      const savePresetButton=markTimerInput(el("button","pc-button pc-button--compact","Save preset"));savePresetButton.type="button";
      const saveWrap=el("div","tb-row");saveWrap.append(saveNameInput,savePresetButton);
      customGrid.append(field("Text colour",colorInput),field("Text size",sizeWrap),field("Placement",placementSelect),field("Backing",backgroundInput),field("Outline / shadow",outlineInput),saveWrap);
      customDetails.append(customGrid);
      const timerError=el("p","tb-error","");customDetails.append(timerError);
      timerSection.append(customDetails);

      function currentPlacementStyle(position){
        const map={
          "top-left":["10px","left","10px","0"],
          "top-center":["10px","left","50%","translateX(-50%)"],
          "top-right":["10px","right","10px","0"],
          "middle-left":["50%","left","10px","translateY(-50%)"],
          "center":["50%","left","50%","translate(-50%,-50%)"],
          "middle-right":["50%","right","10px","translateY(-50%)"],
          "bottom-left":["auto","left","10px","0"],
          "bottom-center":["auto","left","50%","translateX(-50%)"],
          "bottom-right":["auto","right","10px","0"]
        };
        const entry=map[position]||map["top-center"];
        return entry;
      }
      function refreshTimerPreview(){
        const checked=TIMER.validateStyle(draft.style,TIMER.PRESETS.custom.style);
        const previewStyle=checked.ok?checked.style:TIMER.PRESETS.classic.style;
        const validDuration=Number.isFinite(draft.durationMs)&&draft.durationMs>0;
        const sample=validDuration?Math.max(0,draft.durationMs-1000):0;
        timerPreviewText.textContent=validDuration?TIMER.formatCountdown(sample):"--:--";
        timerPreviewText.style.color=previewStyle.color;
        timerPreviewText.style.fontSize=Math.max(12,Math.round(previewStyle.fontSize*0.55))+"px";
        timerPreviewText.style.background=previewStyle.background?"rgba(8,7,12,.72)":"transparent";
        timerPreviewText.style.textShadow=previewStyle.outline?"0 1px 3px #000, 0 0 6px rgba(0,0,0,.95)":"none";
        timerPreviewText.style.border=previewStyle.background?"1px solid rgba(255,255,255,.14)":"1px solid transparent";
        const placement=currentPlacementStyle(previewStyle.position);
        timerPreviewText.style.top=placement[0];
        timerPreviewText.style.right=placement[1]==="right"?placement[2]:"auto";
        timerPreviewText.style.left=placement[1]==="left"?placement[2]:"auto";
        if(previewStyle.position==="top-center"||previewStyle.position==="bottom-center"||previewStyle.position==="center"){
          timerPreviewText.style.left="50%";
        }
        timerPreviewText.style.transform=placement[3];
        if(previewStyle.position==="bottom-left"||previewStyle.position==="bottom-right"||previewStyle.position==="bottom-center"){
          timerPreviewText.style.bottom="10px";
        }else{
          timerPreviewText.style.bottom="auto";
        }
        if(previewStyle.position==="top-left"||previewStyle.position==="top-center"||previewStyle.position==="top-right"){
          timerPreviewText.style.top="10px";
        }else if(previewStyle.position==="center"||previewStyle.position==="middle-left"||previewStyle.position==="middle-right"){
          timerPreviewText.style.top="50%";
        }else{
          timerPreviewText.style.top="auto";
        }
      }
      function syncCustomInputs(){
        colorInput.value=/^#[0-9a-f]{6}$/i.test(draft.style.color)?draft.style.color:"#ffffff";
        sizeRange.value=String(draft.style.fontSize);sizeNumber.value=String(draft.style.fontSize);
        placementSelect.value=draft.style.position;
        backgroundInput.checked=draft.style.background===true;outlineInput.checked=draft.style.outline===true;
      }
      function refreshAppearanceOptions(){
        while(appearanceSelect.firstChild)appearanceSelect.removeChild(appearanceSelect.firstChild);
        for(const name of TIMER.PRESET_NAMES){
          const option=el("option","",TIMER.PRESETS[name].label);option.value="preset:"+name;appearanceSelect.append(option);
        }
        for(const saved of draft.savedPresets){
          const option=el("option","","Saved · "+saved.name);option.value="saved:"+saved.name;appearanceSelect.append(option);
        }
        if(draft.preset==="custom"&&draft.savedPresetName&&draft.savedPresets.some(item=>item.name===draft.savedPresetName)){
          appearanceSelect.value="saved:"+draft.savedPresetName;
        }else{
          appearanceSelect.value="preset:"+draft.preset;
        }
      }
      function setCustomStyle(patch){
        const next={...draft.style,...patch};
        const checked=TIMER.validateStyle(next,TIMER.PRESETS.custom.style);
        if(!checked.ok){
          timerError.textContent=checked.errors[0]||"Timer appearance is invalid.";
          syncCustomInputs();
          return false;
        }
        timerError.textContent="";
        draft.style=checked.style;draft.preset="custom";draft.savedPresetName=null;
        syncCustomInputs();refreshAppearanceOptions();refreshTimerPreview();savePrefs();
        return true;
      }
      appearanceSelect.addEventListener("change",()=>{
        const value=appearanceSelect.value;
        if(value.startsWith("saved:")){
          const name=value.slice(6),saved=draft.savedPresets.find(item=>item.name===name);
          if(saved){draft.style=clone(saved.style);draft.preset="custom";draft.savedPresetName=name;}
        }else if(value.startsWith("preset:")){
          const name=value.slice(7);
          if(TIMER.PRESET_NAMES.includes(name)){
            draft.preset=name;
            draft.savedPresetName=null;
            if(name!=="custom")draft.style=TIMER.presetStyle(name);
            else if(!draft.style)draft.style=TIMER.presetStyle("custom");
          }
        }
        timerError.textContent="";syncCustomInputs();refreshTimerPreview();savePrefs();
      });
      colorInput.addEventListener("change",()=>setCustomStyle({color:colorInput.value}));
      sizeRange.addEventListener("input",()=>{sizeNumber.value=sizeRange.value;setCustomStyle({fontSize:Number(sizeRange.value)});});
      sizeNumber.addEventListener("change",()=>{sizeRange.value=sizeNumber.value;setCustomStyle({fontSize:Number(sizeNumber.value)});});
      placementSelect.addEventListener("change",()=>setCustomStyle({position:placementSelect.value}));
      backgroundInput.addEventListener("change",()=>setCustomStyle({background:backgroundInput.checked}));
      outlineInput.addEventListener("change",()=>setCustomStyle({outline:outlineInput.checked}));
      savePresetButton.addEventListener("click",()=>{
        const name=saveNameInput.value.trim();
        if(!name){timerError.textContent="Enter a preset name to save.";return;}
        if(name.length>TIMER.LIMITS.MAX_PRESET_NAME_CHARS){timerError.textContent="Preset names can be up to "+TIMER.LIMITS.MAX_PRESET_NAME_CHARS+" characters.";return;}
        const checked=TIMER.validateStyle(draft.style,TIMER.PRESETS.custom.style);
        if(!checked.ok){timerError.textContent=checked.errors[0]||"Timer appearance is invalid.";return;}
        const existingIndex=draft.savedPresets.findIndex(item=>item.name.toLowerCase()===name.toLowerCase());
        if(existingIndex>=0){draft.savedPresets[existingIndex]={name,style:checked.style};}
        else{
          if(draft.savedPresets.length>=TIMER.LIMITS.MAX_SAVED_PRESETS){timerError.textContent="You can save up to "+TIMER.LIMITS.MAX_SAVED_PRESETS+" presets.";return;}
          draft.savedPresets.push({name,style:checked.style});
        }
        draft.preset="custom";draft.savedPresetName=name;timerError.textContent="Saved preset “"+name+"”.";saveNameInput.value="";
        refreshAppearanceOptions();savePrefs();
      });

      const timerStatus=el("p","tb-status","Timer optional — configure it here, then apply Black or Blur and press Apply Timer.");
      timerStatus.setAttribute("role","status");timerStatus.dataset.timerState="configuring";
      const applyTimerButton=markTimerInput(el("button","pc-button pc-button--primary","Apply Timer"));applyTimerButton.type="button";
      const cancelTimerButton=markTimerInput(el("button","pc-button pc-button--compact","Remove Timer"));cancelTimerButton.type="button";
      const timerActions=el("div","tb-actions");timerActions.append(applyTimerButton,cancelTimerButton);
      timerSection.append(timerActions,timerStatus,el("p","lb-caption","Applying a timer starts the countdown only after the Puppet accepts it. Removing a timer leaves active blindness in place. Manual removal, Safeword or release clears both."));

      root.append(target,blur,previewSection,blackout,timerSection,status,el("p","pc-feature-note lb-caption","Effects remain active on the Puppet until changed or disabled by the Puppeteer. Overlays are click-through. Room/chat bounds use a fixed 50/50 screen split."));
      workspace.append(style,root);
      refreshPreviews();
      refreshAppearanceOptions();
      syncCustomInputs();
      refreshTimerPreview();

      function resetTicker(){
        if(statusTicker!==null&&ROOT.clearInterval){ROOT.clearInterval(statusTicker);statusTicker=null;}
      }
      function ensureTicker(){
        const active=remoteTimerState&&remoteTimerState.status==="active"&&Number.isFinite(remoteTimerState.deadlineAt);
        if(!active){resetTicker();return;}
        if(statusTicker!==null||!ROOT.setInterval)return;
        statusTicker=ROOT.setInterval(()=>refreshTimerStatus(true),1000);
      }
      function setTimerStatus(label,detail,tone){
        const stateName=String(tone||label||"configuring").toLowerCase().replace(/[^a-z]+/g,"-");
        timerStatus.dataset.timerState=stateName;
        timerStatus.textContent=detail||label;
      }
      function refreshTimerStatus(tickOnly){
        const p=context.getSelectedParticipant();
        const info=p?context.getControlStatus?.("blindness",p.id):null;
        if(!p){setTimerStatus("No Puppet","Choose a Puppet to configure a timer.","configuring");return;}
        if(!p.bonded){setTimerStatus("Puppet disconnected","Puppet disconnected — timer settings are saved; the Puppet enforces any existing timer when it reconnects.","disconnected");return;}
        if(lastTimerError){
          setTimerStatus("Failed","Timer failed: "+lastTimerError,"failed");return;
        }
        if(pendingTimerStatus){
          setTimerStatus(pendingTimerStatus.label,pendingTimerStatus.detail,pendingTimerStatus.tone);return;
        }
        if(pendingTimerId){
          setTimerStatus("Awaiting confirmation","Sending timer — awaiting confirmation from the Puppet.","awaiting-confirmation");return;
        }
        if(remoteTimerState){
          if(remoteTimerState.status==="active"){
            const deadline=Number(remoteTimerState.deadlineAt);
            const remaining=Number.isFinite(deadline)?Math.max(0,deadline-Date.now()):null;
            const timerStyle=attachedTimer&&attachedTimer.preset?TIMER.PRESETS[attachedTimer.preset]?.label:"";
            const remainingText=remaining===null?"Active timer":remaining>0?"~"+TIMER.formatCountdown(remaining)+" remaining":"Finishing on Puppet…";
            setTimerStatus("Active","Timer active on Puppet · "+remainingText+(timerStyle?" · "+timerStyle:"")+".",remaining===0?"active":"active");
            ensureTicker();return;
          }
          if(remoteTimerState.status==="expired"){setTimerStatus("Expired","Timer expired — the Puppet removed the associated blindness.","expired");return;}
          if(remoteTimerState.status==="cancelled"){setTimerStatus("Cancelled","Timer cancelled — blindness remains active and indefinite.","cancelled");return;}
        }
        if(attachedTimer){
          if(info?.status==="pending"){setTimerStatus("Awaiting confirmation","Timer sent — waiting for the Puppet to confirm activation.","awaiting-confirmation");return;}
          if(info?.status==="failed"){setTimerStatus("Failed","Timer rejected by the Puppet: "+(info.error||"not applied")+".","failed");return;}
          if(info?.status==="confirmed"&&info.enabled){setTimerStatus("Active","Timer confirmed on Puppet; waiting for its next status update.","active");return;}
          setTimerStatus("Awaiting confirmation","Timer pending Puppet confirmation.","awaiting-confirmation");return;
        }
        if(info?.status==="failed"&&!tickOnly){setTimerStatus("Failed","Last Blindness change failed: "+(info.error||"not applied")+".","failed");return;}
        if(!draft.enabled){setTimerStatus("Configuring","Timer disabled — blindness remains indefinite, exactly as before.","configuring");return;}
        setTimerStatus("Configuring",visualActive()?"Timer configured. Press Apply Timer to attach it to the active blindness.":"Timer configured. Apply Black or Blur blindness first, then press Apply Timer.","configuring");
      }
      function refreshTimerControls(){
        timerToggle.checked=draft.enabled===true;
        const valid=Number.isFinite(draft.durationMs)&&draft.durationMs>0;
        const duration=TIMER.validateDuration(draft.durationMs);
        durationLabel.textContent=valid?(duration.ok?TIMER.formatDurationLabel(draft.durationMs):duration.error):"Enter a duration";
        for(const entry of durationButtons)entry.button.setAttribute("aria-pressed",String(draft.durationMs===entry.ms));
        if(document.activeElement!==customDuration){
          const seconds=valid?Math.round(draft.durationMs/1000):"";
          if(customDuration.value!==String(seconds))customDuration.value=String(seconds);
        }
        applyTimerButton.textContent=attachedTimer?"Update Timer":"Apply Timer";
        cancelTimerButton.disabled=!attachedTimer;
      }
      function update(){
        const p=context.getSelectedParticipant();target.textContent=p?"Controlling: "+(p.label||p.id)+" · ID "+p.id:"No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        const disabled=!p||!p.bonded;
        for(const c of Object.values(controls))c.disabled=disabled;
        for(const c of timerInputs)c.disabled=disabled;
        if(disabled)cancelTimerButton.disabled=true;
      }
      function payload(){
        const body={...state,timer:attachedTimer&&visualActive()?clone(attachedTimer):null};
        return body;
      }
      function send(save,options={}){
        const p=context.getSelectedParticipant();if(!p||!p.bonded){status.textContent="Select a verified Puppet tether first.";refreshTimerStatus();return false;}
        if(save)context.setSetting("state",{...state},p.id);
        status.textContent=options.status||"Sending Blindness settings…";
        refreshTimerControls();
        try{
          context.sendCommand("blindness.set",payload(),p.id);
          refreshTimerStatus();
          return true;
        }catch(e){
          status.textContent="Could not send settings: "+(e.message||e);
          if(options.timerAction){pendingTimerId=null;lastTimerError=e.message||String(e);refreshTimerStatus();}
          else if(pendingTimerCancel){pendingTimerCancel=false;pendingTimerStatus=null;lastTimerError=e.message||String(e);refreshTimerStatus();}
          return false;
        }
      }
      function applyTimer(){
        const p=context.getSelectedParticipant();if(!p||!p.bonded){setTimerStatus("Puppet disconnected","Select a verified Puppet tether first. Timer settings are saved locally.","disconnected");return;}
        savePrefs();lastTimerError=null;
        if(!draft.enabled){
          if(attachedTimer){cancelTimer();return;}
          setTimerStatus("Configuring","Timer is off. Enable the timer to configure a countdown.","configuring");return;
        }
        const duration=TIMER.validateDuration(draft.durationMs);
        if(!duration.ok){timerError.textContent=duration.error;setTimerStatus("Failed",duration.error,"failed");return;}
        const checked=TIMER.validateStyle(draft.style,TIMER.PRESETS.custom.style);
        if(!checked.ok){timerError.textContent=checked.errors[0]||"Timer appearance is invalid.";setTimerStatus("Failed",checked.errors[0]||"Timer appearance is invalid.","failed");return;}
        if(!visualActive()){setTimerStatus("Configuring","Apply Black or Blur blindness first, then apply the timer.","configuring");return;}
        const timer={enabled:true,id:TIMER.createTimerId(),durationMs:duration.durationMs,preset:draft.preset==="custom"?"custom":draft.preset,style:checked.style};
        attachedTimer=timer;pendingTimerId=timer.id;lastTimerError=null;timerError.textContent="";
        setTimerStatus("Awaiting confirmation","Sending timer — awaiting confirmation from the Puppet.","awaiting-confirmation");
        refreshTimerControls();
        send(true,{status:"Sending timed blindness settings…",timerAction:true});
      }
      function cancelTimer(){
        const p=context.getSelectedParticipant();if(!p||!p.bonded){setTimerStatus("Puppet disconnected","Select a verified Puppet tether first.","disconnected");return;}
        if(!attachedTimer){setTimerStatus("Cancelled","No timer is attached to this blindness session.","cancelled");return;}
        attachedTimer=null;pendingTimerId=null;pendingTimerCancel=true;lastTimerError=null;remoteTimerState=null;
        pendingTimerStatus={label:"Cancelled",detail:"Removing timer — blindness remains active.",tone:"cancelled"};
        refreshTimerControls();
        send(true,{status:"Removing timer; blindness remains active…",timerAction:false});
      }
      timerToggle.addEventListener("change",()=>{
        draft.enabled=timerToggle.checked;
        savePrefs();
        if(!draft.enabled&&attachedTimer){
          cancelTimer();
        }else{
          refreshTimerControls();refreshTimerStatus();
        }
      });
      applyTimerButton.addEventListener("click",applyTimer);
      cancelTimerButton.addEventListener("click",cancelTimer);

      function rememberRemoteTimer(p){
        const record=p?context.getControlState?.("blindness",p.id):null;
        const fromRecord=record&&record.payload&&record.payload.timerState;
        if(fromRecord&&typeof fromRecord==="object")remoteTimerState=clone(fromRecord);
        else remoteTimerState=null;
        return record;
      }
      function load(p){
        selectedId=p?.id||null;lastBonded=!!p?.bonded;
        resetTicker();
        const saved=p?context.getSetting("state",null,p.id):null;
        Object.assign(state,{blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100});
        if(saved){Object.assign(state,{blurEnabled:saved.blurEnabled===true,blackoutEnabled:saved.blackoutEnabled===true,blurCoverage:["room","chat","both"].includes(saved.blurCoverage)?saved.blurCoverage:"room",blackoutCoverage:["room","chat","both"].includes(saved.blackoutCoverage)?saved.blackoutCoverage:"room",blurStrength:Math.max(0,Math.min(100,Number(saved.blurStrength)||0)),blackoutOpacity:Math.max(0,Math.min(100,Number(saved.blackoutOpacity)||0))});}
        loadPrefs(p);
        lastTimerError=null;pendingTimerId=null;pendingTimerCancel=false;pendingTimerStatus=null;
        const record=rememberRemoteTimer(p);
        attachedTimer=null;
        const expiredOrCancelled=remoteTimerState&&(remoteTimerState.status==="expired"||remoteTimerState.status==="cancelled");
        if(record&&record.enabled===true&&record.payload){
          const savedTimer=TIMER.sanitiseTimer(record.payload.timer);
          if(savedTimer&&!expiredOrCancelled)attachedTimer=savedTimer;
        }
        if(expiredOrCancelled)attachedTimer=null;
        if(record&&record.enabled===true&&record.payload&&record.payload.timer&&!expiredOrCancelled){
          draft.enabled=true;
          const savedTimer=TIMER.sanitiseTimer(record.payload.timer);
          if(savedTimer){
            draft.durationMs=savedTimer.durationMs;draft.preset=savedTimer.preset;draft.style=clone(savedTimer.style);
            customDuration.value=String(Math.round(savedTimer.durationMs/1000));
          }
        }else if(expiredOrCancelled){
          draft.enabled=false;
        }
        for(const k of Object.keys(controls))controls[k].checked=state[k];
        if(percentControls.blurStrength){percentControls.blurStrength.range.value=String(state.blurStrength);percentControls.blurStrength.number.value=String(state.blurStrength);}
        if(percentControls.blackoutOpacity){percentControls.blackoutOpacity.range.value=String(state.blackoutOpacity);percentControls.blackoutOpacity.number.value=String(state.blackoutOpacity);}
        for(const key of ["blurCoverage","blackoutCoverage"]){
          const group=coverageGroups[key];if(!group)continue;
          for(const b of group.children)b.setAttribute("aria-pressed",String(b.textContent.toLowerCase()===state[key]));
        }
        refreshAppearanceOptions();syncCustomInputs();refreshTimerPreview();refreshTimerControls();
        update();
        refreshPreviews();
        refreshTimerStatus();
        if(!p)status.textContent="Choose a Puppet.";
        else if(!p.bonded)status.textContent="Puppet tether not verified. Settings will apply when connected.";
        else {
          const info=context.getControlStatus?.("blindness",p.id);
          status.textContent=!info||info.status==="none"?"No saved Blindness state on this Puppet yet.":
            info.status==="pending"?"Saved locally — pending delivery to the Puppet.":
            info.status==="failed"?"Last Blindness change failed: "+(info.error||"not applied")+".":
            info.label+" · revision "+info.revision+".";
        }
      }
      const off=context.onSelectionChange(load),offResponse=context.onResponse(m=>{
        if(m.command!=="blindness.set"||String(m.from)!==String(selectedId))return;
        if(m.status==="ok"){
          status.textContent="Blindness settings saved and confirmed on Puppet.";
          const result=m.result||{};
          pendingTimerCancel=false;pendingTimerStatus=null;
          if(Object.prototype.hasOwnProperty.call(result,"timerState")){
            pendingTimerId=null;lastTimerError=null;
            remoteTimerState=result.timerState&&typeof result.timerState==="object"?clone(result.timerState):null;
            if(remoteTimerState&&(remoteTimerState.status==="expired"||remoteTimerState.status==="cancelled"))attachedTimer=null;
          }else if(pendingTimerId){
            pendingTimerId=null;remoteTimerState={status:"active",timerId:attachedTimer?.id||null,deadlineAt:null};
          }
          refreshTimerControls();refreshTimerStatus();
        }else if(["queued","pending","timeout"].includes(m.status)){
          status.textContent="Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
          if(pendingTimerCancel){
            pendingTimerStatus={label:"Cancelled",detail:"Timer removal saved locally — awaiting Puppet confirmation. Blindness remains active.",tone:"cancelled"};
            refreshTimerStatus();
          }else{
            pendingTimerStatus=null;
            if(pendingTimerId)setTimerStatus("Awaiting confirmation","Saved locally — awaiting Puppet confirmation. Delivery retries automatically.","awaiting-confirmation");
          }
        }else{
          status.textContent="Could not apply Blindness: "+(m.error?.message||m.status);
          pendingTimerStatus=null;
          if(pendingTimerCancel){pendingTimerCancel=false;lastTimerError=m.error?.message||m.status||"rejected";refreshTimerControls();refreshTimerStatus();}
          else if(pendingTimerId||attachedTimer){
            pendingTimerId=null;lastTimerError=m.error?.message||m.status||"rejected";
            attachedTimer=null;refreshTimerControls();refreshTimerStatus();
          }
        }
      });
      const offStatus=context.onParticipantStatus(p=>{
        if(!p||p.id!==selectedId)return;
        const hasMeta=p.metadata&&Object.prototype.hasOwnProperty.call(p.metadata,"blindnessTimer");
        const meta=hasMeta?p.metadata.blindnessTimer:undefined;
        if(hasMeta&&(meta===null||meta===undefined)){
          if(!pendingTimerId){remoteTimerState=null;refreshTimerControls();refreshTimerStatus();}
        }else if(meta&&typeof meta==="object"){
          remoteTimerState=clone(meta);pendingTimerStatus=null;
          if(remoteTimerState.status==="expired"||remoteTimerState.status==="cancelled")attachedTimer=null;
          if(remoteTimerState.status==="active"&&attachedTimer===null&&p.bonded){
            const record=context.getControlState?.("blindness",p.id);
            const savedTimer=record&&record.enabled===true&&record.payload?TIMER.sanitiseTimer(record.payload.timer):null;
            if(savedTimer)attachedTimer=savedTimer;
          }
          refreshTimerControls();refreshTimerStatus();
        }
        if(!!p.bonded!==lastBonded)load(p);
        else refreshTimerStatus();
      });
      load(context.getSelectedParticipant());
      return()=>{resetTicker();offStatus?.();off?.();offResponse?.();style.remove();};
    }
  });
  console.info("[Puppet Client Blindness] browser interface control registered.");
})();
