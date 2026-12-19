/* Puppet Client Luck control: browser interface-side settings and command sender. */
(() => {
  "use strict";
  const ROOT=window;
  if(!ROOT.PuppetClientControlPanel){console.error("[Puppet Client Luck] Control panel is not loaded.");return;}
  ROOT.PuppetClientControlPanel.registerControl({
    id:"luck",title:"Luck",description:"Adjust the selected Puppet's outgoing dice-roll weighting.",
    keywords:["dice","rolls","random","probability","boost","penalty"],
    mount(context,workspace){
      let enabled=false,luck=0,selectedId=null;
      const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
      const toggle=make("input","pc-toggle");
      toggle.type="checkbox";
      const number=make("input","pc-input");
      number.type="number";number.min="-99";number.max="10000";number.step="1";number.value="0";
      number.setAttribute("aria-label","Luck setting");
      const valueLabel=make("span","pc-control-value","0");
      const multiplier=make("div","pc-control-multiplier");
      const status=make("p","pc-feature-status pc-control-state","");
      const target=make("div","pc-control-target","No Puppet selected.");
      const shell=make("div","pc-feature pc-luck");
      const card=make("section","pc-feature-card");
      const head=make("div","pc-feature-head");
      head.append(
        make("div","pc-feature-kicker","Dice weighting"),
        make("h2","pc-feature-title","Luck"),
        make("p","pc-feature-desc","Adjust the selected Puppet's outgoing dice-roll weighting.")
      );
      const enableLabel=make("label","pc-control-toggle");
      enableLabel.append(toggle,make("span","","Enable luck control"));
      const valueField=make("div","pc-control-field");
      const label=make("label","");label.append("Luck setting · ",valueLabel);
      valueField.append(label,number);
      const scale=make("div","pc-control-scale");scale.append(make("span","","-99"),make("span","","0 = Fair"),make("span","","+10,000"));
      valueField.append(scale);
      card.append(head,enableLabel,valueField,multiplier,make("p","pc-control-note","Positive values favour higher dice results. Negative values favour lower results. A value of 0 keeps normal fair rolls."),status);
      shell.append(target,card);
      workspace.append(shell);

      function update(){
        toggle.checked=enabled;number.value=String(luck);valueLabel.textContent=luck>0?"+"+luck:String(luck);
        const m=1+luck/100;
        multiplier.textContent=luck===0?"Effective luck: 1.00× · Fair dice rolls":
          "Effective luck: "+m.toFixed(2)+"× · "+(m>=1?"best of "+m.toFixed(2)+" dice":"worst of "+(1/m).toFixed(1)+" dice");
        const peer=context.getSelectedParticipant();
        target.textContent=peer?"Controlling: "+(peer.label||peer.id)+" · ID "+peer.id:"No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        toggle.disabled=number.disabled=!peer||!peer.bonded;
      }
      function normaliseState(value){
        if(!value||typeof value!=="object")return {enabled:false,luck:0};
        const raw=Number(value.luck);
        return {enabled:value.enabled===true,luck:Number.isFinite(raw)?Math.max(-99,Math.min(10000,Math.trunc(raw))):0};
      }
      function sendState(peer,save=true){
        if(!peer||!peer.bonded){status.textContent="Select a verified Puppet tether on Dashboard first.";return;}
        const payload={enabled,luck};
        if(save)context.setSetting("state",payload,peer.id);
        status.textContent="Sending luck settings…";
        try{context.sendCommand("luck.set",payload,peer.id);}
        catch(error){status.textContent="Could not send: "+(error.message||error);}
      }
      function persistedStatus(peer){
        const info=context.getControlStatus?.("luck",peer.id);
        if(!info||info.status==="none")return "No saved Luck state on this Puppet yet.";
        if(info.status==="pending")return "Saved locally — pending delivery to the Puppet.";
        if(info.status==="failed")return "Last Luck change failed: "+(info.error||"not applied")+".";
        return info.label+" · revision "+info.revision+".";
      }
      function loadFor(peer,applySaved){
        selectedId=peer?.id||null;
        const saved=peer?context.getSetting("state",null,peer.id):null;
        const state=normaliseState(saved);
        enabled=state.enabled;luck=state.luck;update();
        if(!peer)status.textContent="Choose a Puppet to control.";
        else if(!peer.bonded)status.textContent="The Puppet tether is not verified. Settings will apply when it reconnects.";
        else status.textContent=persistedStatus(peer);
      }
      toggle.addEventListener("change",()=>{
        enabled=toggle.checked;update();sendState(context.getSelectedParticipant());
      });
      number.addEventListener("change",()=>{
        const parsed=Number(number.value);
        luck=number.value.trim()===""?0:Math.max(-99,Math.min(10000,Number.isFinite(parsed)?Math.trunc(parsed):0));
        update();sendState(context.getSelectedParticipant());
      });
      const offSelection=context.onSelectionChange(peer=>loadFor(peer,true));
      const offResponse=context.onResponse(message=>{
        if(message.command!=="luck.set"||String(message.from)!==String(selectedId))return;
        if(message.status==="ok"){
          status.textContent="Luck settings saved and confirmed on Puppet.";
        }else if(["queued","pending","timeout"].includes(message.status)){
          status.textContent="Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
        }else{
          status.textContent="Puppet could not apply settings: "+(message.error?.message||message.status||"unknown error");
        }
      });
      loadFor(context.getSelectedParticipant(),true);
      return()=>{offSelection?.();offResponse?.();};
    }
  });
  console.info("[Puppet Client Luck] browser interface control registered.");
})();
