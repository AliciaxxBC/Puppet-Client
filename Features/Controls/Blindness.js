/* Puppet Client Blindness control: persistent overlay settings for the selected Puppet. */
(() => {
  "use strict";
  const ROOT=window;
  if(!ROOT.PuppetClientControlPanel){console.error("[Puppet Client Blindness] Control panel unavailable.");return;}
  ROOT.PuppetClientControlPanel.registerControl({
    id:"blindness",title:"Blindness",
    description:"Apply persistent blur and blackout overlays to the Puppet's room and/or chat.",
    keywords:["blindness","blur","blackout","overlay","opacity","obscure","screen"],
    mount(context,workspace){
      const state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      let selectedId=null,lastBonded=false;
      const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
      const root=el("div","pc-blindness"),target=el("div","pc-control-target","No Puppet selected."),status=el("p","pc-control-state","Choose a Puppet.");
      const controls={};
      const previews={};
      const previewBase="https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Features/Controls/assets/";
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
        .pc-blindness{display:grid;gap:12px;color:#f8eaf2}
        .lb-card{background:#171019;border:1px solid #63334f;border-radius:10px;padding:13px;display:grid;gap:10px}
        .lb-heading{font-size:14px;font-weight:800;color:#ff9bcc}
        .lb-toggle-row,.lb-value-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .lb-toggle{accent-color:#e879b1;width:18px;height:18px}
        .lb-coverage{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}
        .lb-choice{border:1px solid #68415a;border-radius:7px;padding:8px 4px;background:#100c11;color:#eacddd;cursor:pointer;font-size:11px}
        .lb-choice[aria-pressed=true]{background:#512541;border-color:#ff9bcc;color:#fff}
        .lb-range{width:100%;accent-color:#e879b1}
        .lb-number{width:76px;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:7px}
        .lb-caption{font-size:11px;color:#ad98a7;line-height:1.45}
        .lb-preview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
        .lb-preview-card{position:relative;min-width:0;aspect-ratio:1.42;overflow:hidden;border:1px solid #68415a;border-radius:8px;background:#0c0b10}
        .lb-preview-image{display:block;width:100%;height:100%;object-fit:cover;object-position:center}
        .lb-preview-blur{position:absolute;inset:0;pointer-events:none;-webkit-backdrop-filter:blur(0);backdrop-filter:blur(0)}
        .lb-preview-darken{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .12s ease}
        .lb-preview-label{position:absolute;left:8px;top:8px;padding:4px 8px;border-radius:6px;background:rgba(16,12,17,.88);color:#fff;font-size:10px;font-weight:800;letter-spacing:.04em;pointer-events:none}
        @media(max-width:360px){.lb-preview-grid{gap:6px}.lb-preview-label{left:5px;top:5px;padding:3px 6px;font-size:9px}}
      `;
      function field(label,control){const wrap=el("div","");const l=el("div","lb-value-row");l.append(el("span","lb-heading",label),control);wrap.append(l);return wrap;}
      function makeToggle(key,label,desc){
        const row=el("label","lb-toggle-row"),copy=el("div","");copy.append(el("div","lb-heading",label),el("div","lb-caption",desc));
        const input=el("input","lb-toggle");input.type="checkbox";input.checked=state[key];input.addEventListener("change",()=>{state[key]=input.checked;refreshPreviews();send(true);});controls[key]=input;row.append(copy,input);return row;
      }
      function makeCoverage(key){
        const wrap=el("div","lb-coverage");
        for(const [value,label] of [["room","Room"],["chat","Chat"],["both","Both"]]){
          const b=el("button","lb-choice",label);b.type="button";b.setAttribute("aria-pressed",String(state[key]===value));
          b.addEventListener("click",()=>{state[key]=value;for(const x of wrap.children)x.setAttribute("aria-pressed",String(x===b));refreshPreviews();send(true);});wrap.append(b);
        }return wrap;
      }
      function makePercent(key,label,max=100){
        const wrap=el("div","");const head=el("div","lb-value-row");head.append(el("span","lb-heading",label));
        const number=el("input","lb-number");number.type="number";number.min="0";number.max=String(max);number.step="1";number.value=String(state[key]);number.setAttribute("aria-label",label+" percentage");head.append(number);
        const range=el("input","lb-range");range.type="range";range.min="0";range.max=String(max);range.step="1";range.value=String(state[key]);
        const set=v=>{const n=Math.max(0,Math.min(max,Math.round(Number(v)||0)));state[key]=n;range.value=String(n);number.value=String(n);refreshPreviews();};
        range.addEventListener("input",()=>{set(range.value);});range.addEventListener("change",()=>send(true));
        number.addEventListener("input",()=>{if(number.value!=="")set(number.value);});
        number.addEventListener("change",()=>{set(number.value);send(true);});
        wrap.append(head,range);return wrap;
      }
      const blur=el("section","lb-card");blur.append(el("div","lb-heading","Blur"),makeToggle("blurEnabled","Enable blur","Applies a backdrop blur to the selected area."),field("Coverage",makeCoverage("blurCoverage")),makePercent("blurStrength","Blur strength"));
      const previewSection=el("section","lb-card lb-preview-section");
      previewSection.append(el("div","lb-heading","What the Puppet sees"));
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
      const blackout=el("section","lb-card");blackout.append(el("div","lb-heading","Blackout"),makeToggle("blackoutEnabled","Enable blackout","Adds a black overlay; percentage controls its opacity."),field("Coverage",makeCoverage("blackoutCoverage")),makePercent("blackoutOpacity","Blackout opacity"));
      root.append(target,blur,previewSection,blackout,status,el("p","lb-caption","Effects remain active on the Puppet until changed or disabled by the Puppeteer. Overlays are click-through. Room/chat bounds use a fixed 50/50 screen split."));
      workspace.append(style,root);
      refreshPreviews();
      function payload(){return {...state};}
      function update(){
        const p=context.getSelectedParticipant();target.textContent=p?"Controlling: "+(p.label||p.id)+" · ID "+p.id:"No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        const disabled=!p||!p.bonded;for(const c of Object.values(controls))c.disabled=disabled;
      }
      function send(save){
        const p=context.getSelectedParticipant();if(!p||!p.bonded){status.textContent="Select a verified Puppet tether first.";return;}
        if(save)context.setSetting("state",payload(),p.id);
        status.textContent="Sending Blindness settings…";
        try{context.sendCommand("blindness.set",payload(),p.id);}catch(e){status.textContent="Could not send settings: "+(e.message||e);}
      }
      function load(p){
        selectedId=p?.id||null;lastBonded=!!p?.bonded;
        const saved=p?context.getSetting("state",null,p.id):null;
        Object.assign(state,{blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100});
        if(saved){Object.assign(state,{blurEnabled:saved.blurEnabled===true,blackoutEnabled:saved.blackoutEnabled===true,blurCoverage:["room","chat","both"].includes(saved.blurCoverage)?saved.blurCoverage:"room",blackoutCoverage:["room","chat","both"].includes(saved.blackoutCoverage)?saved.blackoutCoverage:"room",blurStrength:Math.max(0,Math.min(100,Number(saved.blurStrength)||0)),blackoutOpacity:Math.max(0,Math.min(100,Number(saved.blackoutOpacity)||0))});}
        for(const k of Object.keys(controls))controls[k].checked=state[k];
        const ranges=root.querySelectorAll(".lb-range");const nums=root.querySelectorAll(".lb-number");
        ranges[0].value=String(state.blurStrength);nums[0].value=String(state.blurStrength);ranges[1].value=String(state.blackoutOpacity);nums[1].value=String(state.blackoutOpacity);
        for(const group of root.querySelectorAll(".lb-coverage")){const key=group===blur.querySelector(".lb-coverage")?"blurCoverage":"blackoutCoverage";for(const b of group.children)b.setAttribute("aria-pressed",String(b.textContent.toLowerCase()===state[key]));}
        update();
        refreshPreviews();
        if(p?.bonded){send(false);status.textContent=saved?"Restoring saved Blindness settings…":"Applying current Blindness settings…";}
        else status.textContent=p?"Puppet tether not verified. Settings will apply when connected.":"Choose a Puppet.";
      }
      const off=context.onSelectionChange(load),offResponse=context.onResponse(m=>{if(m.command==="blindness.set"&&String(m.from)===String(selectedId))status.textContent=m.status==="ok"?"Blindness settings applied on Puppet.":"Could not apply Blindness: "+(m.error?.message||m.status);});
      const offStatus=context.onParticipantStatus(p=>{if(p?.id===selectedId&&!!p.bonded!==lastBonded)load(p);});
      load(context.getSelectedParticipant());
      return()=>{offStatus?.();off?.();offResponse?.();style.remove();};
    }
  });
  console.info("[Puppet Client Blindness] browser interface control registered.");
})();