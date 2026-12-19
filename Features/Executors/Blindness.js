/* Puppet Client Blindness executor: persistent, click-through screen overlays. */
(() => {
  "use strict";
  const ROOT=window;
  const LAYERS=ROOT.PuppetClientLayers||{};
  const BLINDNESS_Z=Number(LAYERS.BLINDNESS)||2147483000;
  if(!ROOT.PuppetClientPuppetFeatures){console.error("[Puppet Client Blindness] Puppet composer unavailable.");return;}
  ROOT.PuppetClientPuppetFeatures.registerModule({
    id:"blindness",
    register(Puppet){
      let state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      let style=null,blurLayer=null,blackoutLayer=null,closed=false,unregister=null;
      const validCoverage=v=>["room","chat","both"].includes(v)?v:"room";
      function getRegions(){
        const width=window.innerWidth,height=window.innerHeight,split=Math.round(width/2);
        return {
          room:{left:0,top:0,width:split,height},
          chat:{left:split,top:0,width:width-split,height}
        };
      }
      function render(){
        if(closed||!blurLayer||!blackoutLayer)return;
        const regions=getRegions();
        blurLayer.style.display=state.blurEnabled&&state.blurStrength>0?"block":"none";
        const br=state.blurCoverage==="both"?{left:0,top:0,width:window.innerWidth,height:window.innerHeight}:regions[state.blurCoverage];
        if(br)Object.assign(blurLayer.style,{left:br.left+"px",top:br.top+"px",width:br.width+"px",height:br.height+"px",backdropFilter:"blur("+((state.blurStrength/100)*(state.blurStrength/100)*30)+"px)","-webkit-backdrop-filter":"blur("+((state.blurStrength/100)*(state.blurStrength/100)*30)+"px)"});
        blackoutLayer.style.display=state.blackoutEnabled&&state.blackoutOpacity>0?"block":"none";
        const kr=state.blackoutCoverage==="both"?{left:0,top:0,width:window.innerWidth,height:window.innerHeight}:regions[state.blackoutCoverage];
        if(kr)Object.assign(blackoutLayer.style,{left:kr.left+"px",top:kr.top+"px",width:kr.width+"px",height:kr.height+"px",backgroundColor:"rgba(0,0,0,"+(state.blackoutOpacity/100)+")"});
      }
      function mount(){
        if(blurLayer)return;
        style=document.createElement("style");style.textContent="#pc-blindness-blur,#pc-blindness-blackout{position:fixed;display:none;pointer-events:none!important;z-index:"+BLINDNESS_Z+";box-sizing:border-box;}#pc-blindness-blur{backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);transition:backdrop-filter .08s;}#pc-blindness-blackout{transition:background-color .08s;}";
        blurLayer=document.createElement("div");blurLayer.id="pc-blindness-blur";
        blackoutLayer=document.createElement("div");blackoutLayer.id="pc-blindness-blackout";
        document.documentElement.append(style,blurLayer,blackoutLayer);
        window.addEventListener("resize",render,true);
      }
      function unmount(){
        window.removeEventListener("resize",render,true);
        blurLayer?.remove();blackoutLayer?.remove();style?.remove();
        blurLayer=blackoutLayer=style=null;
      }
      unregister=Puppet.registerCommand("blindness.set",payload=>{
        if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new TypeError("Blindness settings must be an object.");
        if(typeof payload.blurEnabled!=="boolean"||typeof payload.blackoutEnabled!=="boolean")throw new TypeError("Effect toggles must be boolean.");
        const num=(v,name)=>{const n=Number(v);if(!Number.isFinite(n))throw new TypeError(name+" must be a number.");return Math.max(0,Math.min(100,Math.round(n)));};
        state={blurEnabled:payload.blurEnabled,blackoutEnabled:payload.blackoutEnabled,blurCoverage:validCoverage(payload.blurCoverage),blackoutCoverage:validCoverage(payload.blackoutCoverage),blurStrength:num(payload.blurStrength,"Blur strength"),blackoutOpacity:num(payload.blackoutOpacity,"Blackout opacity")};
        if(state.blurEnabled||state.blackoutEnabled){mount();render();}else unmount();
        return {...state};
      }, {
        controlId: "blindness",
        action: "set",
        defaultPayload: {
          blurEnabled: false, blackoutEnabled: false,
          blurCoverage: "room", blackoutCoverage: "room",
          blurStrength: 50, blackoutOpacity: 100
        }
      });
      return()=>{closed=true;unregister?.();unmount();};
    }
  });
  console.info("[Puppet Client Blindness] Puppet executor registered.");
})();