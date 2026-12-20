/* Puppet Client Blindness executor: persistent, click-through screen overlays
 * with optional Puppet-enforced Timed Blindness. Timer display and expiry are
 * separate concerns; expiry still runs if the countdown overlay cannot mount.
 */
(() => {
  "use strict";
  const ROOT=window;
  const LAYERS=ROOT.PuppetClientLayers||{};
  const BLINDNESS_Z=Number(LAYERS.BLINDNESS)||2147483000;
  const TIMER_Z=BLINDNESS_Z+1;
  const TIMER_MODEL=ROOT.PuppetClientBlindnessTimer||null;
  if(!ROOT.PuppetClientPuppetFeatures){console.error("[Puppet Client Blindness] Puppet composer unavailable.");return;}
  ROOT.PuppetClientPuppetFeatures.registerModule({
    id:"blindness",
    register(Puppet){
      const validCoverage=v=>["room","chat","both"].includes(v)?v:"room";
      const clone=value=>{try{return value==null?value:JSON.parse(JSON.stringify(value));}catch{return null;}};
      const setTimer=typeof ROOT.setTimeout==="function"?(fn,ms)=>ROOT.setTimeout(fn,ms):(typeof setTimeout==="function"?(fn,ms)=>setTimeout(fn,ms):null);
      const clearTimer=typeof ROOT.clearTimeout==="function"?id=>ROOT.clearTimeout(id):(typeof clearTimeout==="function"?id=>clearTimeout(id):null);
      const setTicker=typeof ROOT.setInterval==="function"?(fn,ms)=>ROOT.setInterval(fn,ms):(typeof setInterval==="function"?(fn,ms)=>setInterval(fn,ms):null);
      const clearTicker=typeof ROOT.clearInterval==="function"?id=>ROOT.clearInterval(id):(typeof clearInterval==="function"?id=>clearInterval(id):null);
      let state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      let style=null,blurLayer=null,blackoutLayer=null,timerLayer=null,closed=false,unregister=null,stopPresence=null;
      let activeSessionId=null,activeTimer=null,lastTimerState=null;
      let timerTimeout=null,timerInterval=null;
      let expiryInProgress=false;
      const usedTimerIds=new Set();
      function rememberTimerId(id){
        if(typeof id!=="string"||!id)return;
        usedTimerIds.delete(id);usedTimerIds.add(id);
        while(usedTimerIds.size>32)usedTimerIds.delete(usedTimerIds.values().next().value);
      }
      function isEndedTimerId(context,id){
        if(typeof id!=="string"||!id)return false;
        if(usedTimerIds.has(id))return true;
        try{
          const store=ROOT.PuppetClientAccountStore;
          const owner=context&&context.puppeteerId;
          if(store&&owner&&typeof store.getImposedControl==="function"){
            const record=store.getImposedControl(owner,"blindness");
            const ended=record&&record.payload&&record.payload.timerState;
            if(ended&&(ended.status==="expired"||ended.status==="cancelled")&&ended.timerId===id)return true;
          }
        }catch{}
        return false;
      }

      function nowMono(){
        try{
          if(ROOT.performance&&typeof ROOT.performance.now==="function"){
            const value=ROOT.performance.now();
            return Number.isFinite(value)?value:null;
          }
        }catch{}
        return null;
      }
      function remainingMs(timer){
        if(!timer)return 0;
        const wallRemaining=Math.max(0,timer.deadlineAt-Date.now());
        if(timer.monotonicDeadline!==null){
          const mono=nowMono();
          if(mono!==null)return Math.max(0,Math.min(Math.max(0,timer.monotonicDeadline-mono),wallRemaining));
        }
        return wallRemaining;
      }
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
        style=document.createElement("style");
        style.textContent="#pc-blindness-blur,#pc-blindness-blackout{position:fixed;display:none;pointer-events:none!important;z-index:"+BLINDNESS_Z+";box-sizing:border-box;}#pc-blindness-blur{backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);transition:backdrop-filter .08s;}#pc-blindness-blackout{transition:background-color .08s;}#pc-blindness-timer{position:fixed;pointer-events:none!important;box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:.05em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:calc(100vw - 24px);}";
        blurLayer=document.createElement("div");blurLayer.id="pc-blindness-blur";
        blackoutLayer=document.createElement("div");blackoutLayer.id="pc-blindness-blackout";
        document.documentElement.append(style,blurLayer,blackoutLayer);
        window.addEventListener("resize",render,true);
      }
      function removeTimerLayer(){
        try{timerLayer?.remove();}catch(error){console.warn("[Puppet Client Blindness] Timer overlay could not be removed.",error);}
        timerLayer=null;
      }
      function unmount(){
        try{window.removeEventListener("resize",render,true);}catch(error){console.warn("[Puppet Client Blindness] Resize cleanup failed.",error);}
        removeTimerLayer();
        for(const node of [blurLayer,blackoutLayer,style]){
          try{node?.remove?.();}catch(error){console.warn("[Puppet Client Blindness] Layer cleanup failed.",error);}
        }
        blurLayer=blackoutLayer=style=null;
      }
      function clearTimerSchedules(){
        if(timerTimeout!==null){if(clearTimer)clearTimer(timerTimeout);timerTimeout=null;}
        if(timerInterval!==null){if(clearTicker)clearTicker(timerInterval);timerInterval=null;}
      }
      function timerPlacement(position){
        switch(position){
          case "top-left":return {top:"12px",left:"12px",right:"auto",bottom:"auto",transform:"none"};
          case "top-right":return {top:"12px",left:"auto",right:"12px",bottom:"auto",transform:"none"};
          case "middle-left":return {top:"50%",left:"12px",right:"auto",bottom:"auto",transform:"translateY(-50%)"};
          case "center":return {top:"50%",left:"50%",right:"auto",bottom:"auto",transform:"translate(-50%,-50%)"};
          case "middle-right":return {top:"50%",left:"auto",right:"12px",bottom:"auto",transform:"translateY(-50%)"};
          case "bottom-left":return {top:"auto",left:"12px",right:"auto",bottom:"12px",transform:"none"};
          case "bottom-right":return {top:"auto",left:"auto",right:"12px",bottom:"12px",transform:"none"};
          case "bottom-center":return {top:"auto",left:"50%",right:"auto",bottom:"12px",transform:"translateX(-50%)"};
          case "top-center":
          default:return {top:"12px",left:"50%",right:"auto",bottom:"auto",transform:"translateX(-50%)"};
        }
      }
      function renderTimerOverlay(timer){
        if(!timer||!timerLayer||!timer.config||!timer.config.style)return;
        const appearance=timer.config.style;
        const placement=timerPlacement(appearance.position);
        const text=TIMER_MODEL.formatCountdown(remainingMs(timer));
        try{
          if(timerLayer.textContent!==text)timerLayer.textContent=text;
          Object.assign(timerLayer.style,{
            display:"block",position:"fixed",zIndex:String(TIMER_Z),pointerEvents:"none",
            color:appearance.color,fontSize:appearance.fontSize+"px",fontWeight:"800",
            fontVariantNumeric:"tabular-nums",letterSpacing:"0.05em",lineHeight:"1.1",
            whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",
            padding:"6px 12px",borderRadius:"12px",boxSizing:"border-box",
            maxWidth:"calc(100vw - 24px)",
            background:appearance.background?"rgba(8,7,12,.72)":"transparent",
            textShadow:appearance.outline?"0 2px 4px #000, 0 0 8px rgba(0,0,0,.95)":"none",
            border:appearance.background?"1px solid rgba(255,255,255,.16)":"1px solid transparent",
            ...placement
          });
        }catch(error){console.warn("[Puppet Client Blindness] Timer overlay could not render.",error);}
      }
      function mountTimerOverlay(timer){
        if(closed||!timer)return;
        try{
          if(!timerLayer){
            timerLayer=document.createElement("div");
            timerLayer.id="pc-blindness-timer";
            timerLayer.setAttribute("aria-hidden","true");
            document.documentElement.append(timerLayer);
          }
          renderTimerOverlay(timer);
        }catch(error){
          // Expiry must still run even when the visual countdown cannot mount.
          console.warn("[Puppet Client Blindness] Timer overlay could not mount.",error);
          timerLayer=null;
        }
      }
      function currentTimerState(){
        if(activeTimer){
          return {status:"active",timerId:activeTimer.id,sessionId:activeTimer.sessionId,durationMs:activeTimer.config.durationMs,startedAt:activeTimer.startedAt,deadlineAt:activeTimer.deadlineAt,remainingMs:Math.max(0,Math.ceil(remainingMs(activeTimer))),controlRevision:activeTimer.controlRevision};
        }
        return lastTimerState?clone(lastTimerState):null;
      }
      function publicTimerState(){
        return currentTimerState();
      }
      function persistedTimerState(){
        return currentTimerState();
      }
      function announceTimer(puppeteerId){
        try{
          if(puppeteerId&&typeof Puppet.announce==="function")Puppet.announce({},puppeteerId);
        }catch(error){console.warn("[Puppet Client Blindness] Timer presence announcement failed.",error);}
      }
      function writeControlPayload(context,nextPayload){
        const target=context&&context.controlPayload;
        if(!target||typeof target!=="object")return;
        for(const key of Object.keys(target))delete target[key];
        Object.assign(target,clone(nextPayload));
      }
      function schemaPayload(timerStateOverride){
        const timerState=timerStateOverride===undefined?persistedTimerState():timerStateOverride;
        return {
          ...state,
          timer:activeTimer?clone(activeTimer.config):null,
          timerState
        };
      }
      function resultState(){
        return {...state,timer:activeTimer?clone(activeTimer.config):null,timerState:persistedTimerState()};
      }
      function newSessionId(){
        return "bs-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,9);
      }
      function createTimer(config,sessionId,remaining,duration,startedAt,controlRevision,puppeteerId){
        const now=Date.now();
        const mono=nowMono();
        const clamped=Math.max(0,Math.min(remaining,duration));
        return {
          id:config.id,config:clone(config),sessionId,
          durationMs:duration,startedAt:Number.isFinite(startedAt)?startedAt:now-(duration-clamped),
          deadlineAt:now+clamped,
          monotonicDeadline:mono===null?null:mono+clamped,
          controlRevision:controlRevision===undefined?null:controlRevision,
          puppeteerId:puppeteerId||null
        };
      }
      function scheduleTimer(timer){
        clearTimerSchedules();
        const delay=Math.max(0,remainingMs(timer));
        if(setTimer)timerTimeout=setTimer(()=>onTimerTimeout(timer),delay);
        if(setTicker)timerInterval=setTicker(()=>onTimerTick(timer),1000);
      }
      function startTimer(config,sessionId,context){
        const timer=createTimer(config,sessionId,config.durationMs,config.durationMs,Date.now(),context&&context.controlRevision,context&&context.puppeteerId);
        rememberTimerId(timer.id);
        activeTimer=timer;lastTimerState=null;
        scheduleTimer(timer);
        mountTimerOverlay(timer);
        return timer;
      }
      function cancelActiveTimer(reason){
        if(!activeTimer)return false;
        const old=activeTimer;
        clearTimerSchedules();
        removeTimerLayer();
        activeTimer=null;
        lastTimerState={status:"cancelled",timerId:old.id,sessionId:old.sessionId,durationMs:old.config.durationMs,deadlineAt:old.deadlineAt,cancelledAt:Date.now(),reason:reason||"cancelled"};
        return true;
      }
      function persistExpiry(timer,expiredAt,timerState){
        let effectiveState=timerState;
        try{
          const store=ROOT.PuppetClientAccountStore;
          if(store&&typeof store.getImposedControl==="function"&&typeof store.saveImposedControl==="function"){
            const owner=timer.puppeteerId;
            const current=owner?store.getImposedControl(owner,"blindness"):null;
            if(current&&current.enabled===true&&current.payload&&current.payload.timerState){
              const persisted=current.payload.timerState;
              if(persisted.timerId===timer.id&&persisted.sessionId===timer.sessionId){
                const tombstoneRevision=current.revision+1;
                effectiveState={...timerState,controlRevision:tombstoneRevision};
                const nextPayload={...current.payload,blurEnabled:false,blackoutEnabled:false,timer:null,timerState:clone(effectiveState)};
                const nextRecord={...current,revision:tombstoneRevision,enabled:false,status:"disabled",applied:false,appliedAt:null,lastError:null,updatedAt:expiredAt,operationId:"timer-expire-"+String(timer.id).slice(0,80)+"-"+String(expiredAt).slice(-8),payload:nextPayload};
                store.saveImposedControl(nextRecord);
                try{
                  if(typeof store.appendControlHistory==="function"){
                    store.appendControlHistory({
                      id:"timer-expire-"+String(timer.id).slice(0,120)+"-"+String(expiredAt).slice(-8),
                      ts:expiredAt,controlId:"blindness",puppet:String(Puppet.id),puppeteer:String(owner),
                      relationshipId:current.relationshipId,revision:nextRecord.revision,
                      enabled:false,action:"clear",status:"disabled",operationId:nextRecord.operationId
                    });
                  }
                }catch(historyError){console.warn("[Puppet Client Blindness] Timer expiry history could not be recorded.",historyError);}
              }
            }
          }
        }catch(error){console.warn("[Puppet Client Blindness] Timer expiry state could not be saved; it will be retried on restore.",error);}
        return effectiveState;
      }
      function expireActiveTimer(timer,reason){
        if(closed||!timer||!activeTimer||activeTimer!==timer||activeTimer.id!==timer.id||activeTimer.sessionId!==timer.sessionId)return false;
        if(expiryInProgress)return false;
        expiryInProgress=true;
        try{
          clearTimerSchedules();
          activeTimer=null;
          activeSessionId=null;
          const expiredAt=Date.now();
          const timerState={status:"expired",timerId:timer.id,sessionId:timer.sessionId,durationMs:timer.config.durationMs,deadlineAt:timer.deadlineAt,expiredAt,remainingMs:0,reason:reason||"elapsed"};
          lastTimerState=timerState;
          state={...state,blurEnabled:false,blackoutEnabled:false};
          // Remove the effect and countdown independently so one DOM failure
          // cannot leave blindness stuck after the deadline has elapsed.
          try{render();}catch(error){console.warn("[Puppet Client Blindness] Timer expiry render cleanup failed.",error);}
          removeTimerLayer();
          unmount();
          try{Puppet.setControlApplied?.("blindness",false);}catch{}
          lastTimerState=persistExpiry(timer,expiredAt,timerState);
          announceTimer(timer.puppeteerId);
          return true;
        }finally{expiryInProgress=false;}
      }
      function onTimerTick(timer){
        if(closed||!activeTimer||activeTimer!==timer)return;
        if(remainingMs(timer)<=0){expireActiveTimer(timer,"elapsed");return;}
        renderTimerOverlay(timer);
      }
      function onTimerTimeout(timer){
        if(closed||!activeTimer||activeTimer!==timer)return;
        const remaining=remainingMs(timer);
        if(remaining>0){
          timerTimeout=setTimer(()=>onTimerTimeout(timer),remaining);
          renderTimerOverlay(timer);
          return;
        }
        expireActiveTimer(timer,"elapsed");
      }
      function validateTimerPayload(raw){
        if(raw===undefined||raw===null)return null;
        if(!TIMER_MODEL)throw new TypeError("Timed Blindness support is unavailable on this client.");
        const checked=TIMER_MODEL.validateTimer(raw);
        if(!checked.ok)throw new RangeError(checked.errors[0]||"Timed Blindness settings are invalid.");
        return checked.timer;
      }
      function validateVisual(payload){
        if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new TypeError("Blindness settings must be an object.");
        if(typeof payload.blurEnabled!=="boolean"||typeof payload.blackoutEnabled!=="boolean")throw new TypeError("Effect toggles must be boolean.");
        const num=(v,name)=>{const n=Number(v);if(!Number.isFinite(n))throw new TypeError(name+" must be a number.");return Math.max(0,Math.min(100,Math.round(n)));};
        return {blurEnabled:payload.blurEnabled,blackoutEnabled:payload.blackoutEnabled,blurCoverage:validCoverage(payload.blurCoverage),blackoutCoverage:validCoverage(payload.blackoutCoverage),blurStrength:num(payload.blurStrength,"Blur strength"),blackoutOpacity:num(payload.blackoutOpacity,"Blackout opacity")};
      }
      function recoverPersistedTimer(timerConfig,timerState){
        if(!timerConfig)return {ok:true,timer:null};
        const config=TIMER_MODEL?TIMER_MODEL.sanitiseTimer(timerConfig):null;
        if(!config)return {ok:false,reason:"invalid-timer-config"};
        if(!timerState||typeof timerState!=="object"||timerState.status!=="active"||timerState.timerId!==config.id){
          return {ok:false,reason:"invalid-timer-state",config};
        }
        const duration=config.durationMs;
        let deadline=Number(timerState.deadlineAt);
        if(!Number.isFinite(deadline)){
          const started=Number(timerState.startedAt);
          if(Number.isFinite(started))deadline=started+duration;
          else return {ok:false,reason:"missing-deadline",config};
        }
        let remaining=deadline-Date.now();
        if(!Number.isFinite(remaining))return {ok:false,reason:"invalid-deadline",config};
        if(remaining>duration)remaining=duration;
        if(remaining<=0)return {ok:false,reason:"elapsed",config,deadline};
        const sessionId=typeof timerState.sessionId==="string"&&/^[A-Za-z0-9._:-]{1,120}$/.test(timerState.sessionId)?timerState.sessionId:newSessionId();
        return {ok:true,config,remainingMs:remaining,sessionId,duration,deadlineAt:Number(timerState.deadlineAt)||deadline,startedAt:timerState.startedAt};
      }
      function restoreTimerExpired(context,recovery){
        activeTimer=null;activeSessionId=null;
        clearTimerSchedules();
        removeTimerLayer();
        state={...state,blurEnabled:false,blackoutEnabled:false};
        const expiredAt=Date.now();
        const config=recovery&&recovery.config;
        const timerId=config?config.id:null;
        const nextRevision=Number.isSafeInteger(context&&context.controlRevision)?context.controlRevision+1:null;
        lastTimerState={status:"expired",timerId,sessionId:null,durationMs:config?config.durationMs:null,deadlineAt:Number.isFinite(recovery&&recovery.deadline)?recovery.deadline:null,expiredAt,remainingMs:0,reason:recovery?recovery.reason:"elapsed",...(nextRevision!==null?{controlRevision:nextRevision}:{})};
        const nextPayload={...state,timer:null,timerState:lastTimerState};
        writeControlPayload(context,nextPayload);
        context?.markControlInactive?.("timer-expired");
        unmount();
        try{Puppet.setControlApplied?.("blindness",false);}catch{}
        announceTimer(context?.puppeteerId);
        return resultState();
      }
      unregister=Puppet.registerCommand("blindness.set",(payload,context)=>{
        const visual=validateVisual(payload);
        const requestedTimer=validateTimerPayload(payload.timer);
        const restoreMode=!!(context&&context.isRestore);
        const wantsVisual=visual.blurEnabled||visual.blackoutEnabled;
        const previousState=state;
        void previousState;

        if(restoreMode){
          // Restore/rollback replays saved state; it never starts a new timer
          // from the original duration. Expired or corrupt timer expiry means
          // the associated blindness is removed immediately.
          clearTimerSchedules();
          removeTimerLayer();
          state=visual;
          if(!wantsVisual){
            activeTimer=null;activeSessionId=null;lastTimerState=null;
            unmount();
            writeControlPayload(context,{...state,timer:null,timerState:null});
            return resultState();
          }
          if(payload.timerState&&typeof payload.timerState==="object"&&payload.timerState.status==="expired"&&!requestedTimer){
            // Fail closed if a corrupt enabled record carries an expired timer.
            return restoreTimerExpired(context,{reason:payload.timerState.reason||"elapsed",config:null,deadline:Number(payload.timerState.deadlineAt)||null});
          }
          if(requestedTimer){
            const recovery=recoverPersistedTimer(requestedTimer,payload.timerState);
            if(!recovery.ok){
              return restoreTimerExpired(context,recovery);
            }
            const sessionId=recovery.sessionId;
            activeSessionId=sessionId;
            const timer=createTimer(recovery.config,sessionId,recovery.remainingMs,recovery.duration,recovery.startedAt,context.controlRevision,context.puppeteerId);
            rememberTimerId(timer.id);
            activeTimer=timer;lastTimerState=null;
            mount();render();
            scheduleTimer(timer);mountTimerOverlay(timer);
            writeControlPayload(context,schemaPayload());
            return resultState();
          }
          activeTimer=null;activeSessionId=newSessionId();lastTimerState=null;
          mount();render();
          writeControlPayload(context,{...state,timer:null,timerState:null});
          return resultState();
        }

        if(!wantsVisual){
          const hadTimer=!!activeTimer;
          cancelActiveTimer("blindness-removed");
          if(!hadTimer)lastTimerState=null;
          activeSessionId=null;
          state=visual;
          clearTimerSchedules();
          removeTimerLayer();
          unmount();
          writeControlPayload(context,schemaPayload());
          return resultState();
        }

        const isTimerAdjustment=!!(requestedTimer&&requestedTimer.adjustMs!==undefined);
        if(isTimerAdjustment){
          if(!activeTimer||!activeTimer.sessionId||!(previousState.blurEnabled||previousState.blackoutEnabled)){
            throw new RangeError("There is no active Timed Blindness timer to adjust.");
          }
          if(activeTimer.sessionId!==activeSessionId)throw new RangeError("The active timer session is not valid.");
          if(requestedTimer.id===activeTimer.id)throw new RangeError("A timer adjustment needs a fresh timer operation ID.");
          if(isEndedTimerId(context,requestedTimer.id))throw new RangeError("This timer operation ID has already ended.");
          if(remainingMs(activeTimer)<=0)throw new RangeError("The active timer has already reached zero.");
        }

        const sessionContinues=!!activeSessionId&&(previousState.blurEnabled||previousState.blackoutEnabled);
        if(!sessionContinues){activeSessionId=newSessionId();lastTimerState=null;}
        const sessionId=activeSessionId;
        state=visual;
        mount();render();

        if(!requestedTimer){
          cancelActiveTimer("timer-disabled");
          writeControlPayload(context,schemaPayload());
          return resultState();
        }
        if(isTimerAdjustment){
          // Adjust the remaining time without removing blindness. The Puppet
          // is authoritative: it adds the validated delta to its own live
          // remaining time, clamps it to the safe range, and starts a new
          // timer operation with the same session association.
          const currentRemaining=remainingMs(activeTimer);
          const adjustedRemaining=Math.max(TIMER_MODEL.LIMITS.MIN_DURATION_MS,
            Math.min(TIMER_MODEL.LIMITS.MAX_DURATION_MS,Math.round(currentRemaining+requestedTimer.adjustMs)));
          const freshConfig={enabled:true,id:requestedTimer.id,durationMs:adjustedRemaining,preset:requestedTimer.preset,...(requestedTimer.style?{style:clone(requestedTimer.style)}:{})};
          rememberTimerId(freshConfig.id);
          const adjustedTimer=createTimer(freshConfig,sessionId,adjustedRemaining,adjustedRemaining,Date.now(),context&&context.controlRevision,context&&context.puppeteerId);
          activeTimer=adjustedTimer;lastTimerState=null;
          scheduleTimer(adjustedTimer);mountTimerOverlay(adjustedTimer);
          writeControlPayload(context,schemaPayload());
          return resultState();
        }
        if(activeTimer&&activeTimer.id===requestedTimer.id){
          // Same timer operation (for example a Black/Blur switch): preserve
          // its deadline, timer ID and session association without restarting.
          activeTimer.controlRevision=context&&context.controlRevision!==undefined?context.controlRevision:activeTimer.controlRevision;
          activeTimer.puppeteerId=(context&&context.puppeteerId)||activeTimer.puppeteerId;
          mountTimerOverlay(activeTimer);
        }else if(isEndedTimerId(context,requestedTimer.id)){
          // A stale resend of an expired/cancelled timer ID must never start a
          // second countdown; apply the visual change and keep the timer ended.
          writeControlPayload(context,schemaPayload());
          return resultState();
        }else{
          startTimer(requestedTimer,sessionId,context);
        }
        writeControlPayload(context,schemaPayload());
        return resultState();
      }, {
        controlId: "blindness",
        action: "set",
        defaultPayload: {
          blurEnabled: false, blackoutEnabled: false,
          blurCoverage: "room", blackoutCoverage: "room",
          blurStrength: 50, blackoutOpacity: 100
        }
      });
      const unregisterGet=Puppet.registerCommand("blindness.get",(payload,context)=>{
        const store=ROOT.PuppetClientAccountStore,Controls=ROOT.PuppetClientControls;
        if(!store||!Controls||typeof Controls.imposedRelationshipFor!=="function"||!context||!context.puppeteerId){
          throw new Error("The verified tether store is unavailable; timer status was not read.");
        }
        const relation=Controls.imposedRelationshipFor(store,context.puppeteerId,String(Puppet.id));
        if(!relation.ok)throw new Error("Only the verified Puppeteer of an active tether can read timer status.");
        // Authoritative catch-up: if the live timeout was throttled or missed,
        // a status request still expires an overdue timer before replying.
        if(activeTimer&&remainingMs(activeTimer)<=0){expireActiveTimer(activeTimer,"elapsed");}
        return resultState();
      },{controlId:"blindness",action:"get"});
      try{
        if(typeof Puppet.registerPresenceProvider==="function"){
          stopPresence=Puppet.registerPresenceProvider(()=>({blindnessTimer:publicTimerState()}));
        }
      }catch(error){console.warn("[Puppet Client Blindness] Timer presence provider could not be registered.",error);}
      return()=>{
        closed=true;
        clearTimerSchedules();
        removeTimerLayer();
        unregister?.();
        unregisterGet?.();
        stopPresence?.();
        unmount();
        try{Puppet.setControlApplied?.("blindness",false);}catch{}
      };
    }
  });
  console.info("[Puppet Client Blindness] Puppet executor registered.");
})();
